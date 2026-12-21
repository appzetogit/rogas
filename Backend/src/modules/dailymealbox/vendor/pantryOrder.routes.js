import express from 'express';
import { authMiddleware } from '../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../core/roles/role.middleware.js';
import { PantryOrder } from '../../food/restaurant/models/pantryOrder.model.js';
import { FoodItem } from '../../food/admin/models/food.model.js';
import { FoodUser } from '../../../core/users/user.model.js';
import { startPayment, PaymentsError } from '../../payments/payments.service.js';
import { resolvePaymentContext, resolveProviders } from '../../payments/payments.settings.js';
import { listSlots, slotServesDay } from '../deliverySlot/deliverySlot.service.js';
import { localToday, localDateStr, addDays, storageDateStr, zonedInstant, dateOnlyFromStr } from '../../../utils/platformTime.js';
import { newDeliveryPin } from '../delivery/pantryPickup.service.js';
import { coveredDeliveryKeys, coveredCrossZoneKeys, deliveryKey } from '../subscription/deliveryBundling.js';
import { assertAddressInZone, ZoneError } from '../zones/zoneGeo.service.js';
import { crossZoneFeasibility } from '../delivery/hub.service.js';

const router = express.Router();

// ─── USER ROUTES ────────────────────────────────────────────────────────────

const round2 = (n) => Math.round(Number(n) * 100) / 100;

const normalizeAddress = (raw) => {
    if (typeof raw === 'string') {
        return { street: raw, city: 'Unknown', state: 'Unknown', pincode: '000000', label: 'Home', location: { type: 'Point', coordinates: [0, 0] } };
    }
    return {
        street: raw.street || 'Unknown',
        city: raw.city || 'Unknown',
        state: raw.state || 'Unknown',
        pincode: raw.pincode || '000000',
        label: raw.label || 'Home',
        location: raw.location || { type: 'Point', coordinates: [0, 0] }
    };
};

/** Pantry charges from Fee Management: delivery fee per bag, platform fee once per order, and the pantry-item and delivery VAT of the shop's city. */
export const loadCartPricingConfig = async (vendorId) => {
    const { getFeeSettings, pantryVatRatesForZone } = await import('../platform/fees.service.js');
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const shop = await FoodRestaurant.findById(vendorId).select('zoneId city location.city').lean();
    const [settings, vat] = await Promise.all([
        getFeeSettings({ zoneId: shop?.zoneId || null }), // the shop's city amounts, in its currency
        pantryVatRatesForZone({ zoneId: shop?.zoneId, cityName: shop?.city || shop?.location?.city })
    ]);
    return {
        feePerOrder: Number(settings.pantryDeliveryFee) || 0,
        platformFee: Number(settings.platformFee) || 0,
        foodVatPercent: Number(vat.foodVat) || 0,
        deliveryVatPercent: vat.deliveryVat == null ? null : Number(vat.deliveryVat)
    };
};

const MAX_DAYS_AHEAD = 90;

/**
 * When booking a bag for a date + slot closes: the same rule as single meals — the slot's order cutoff before it starts,
 * at least 1 hour. After that the slot's drivers are planned (and the slot may have started), so a new bag would have nobody
 * to carry it.
 */
const bookingClosesAt = (dateStr, slotDef) => new Date(zonedInstant(dateStr, slotDef.startTime).getTime() - Math.max(1, Number(slotDef.orderCutoffHours) || 0) * 3_600_000);

/** Slots that can no longer be booked, per date, from today until the last date any cutoff can reach. */
export const closedPantrySlots = async (now = new Date()) => {
    const slotDefs = await listSlots();
    const maxCutoff = Math.max(1, ...slotDefs.map((s) => Number(s.orderCutoffHours) || 0));
    const today = localToday(now);
    const closed = {};
    for (let i = 0; i <= Math.ceil(maxCutoff / 24); i += 1) {
        const dateStr = storageDateStr(addDays(today, i));
        const keys = slotDefs.filter((s) => s.startTime && bookingClosesAt(dateStr, s) <= now).map((s) => s.key);
        if (keys.length) closed[dateStr] = keys;
    }
    return closed;
};

/** Delivery days must be real dates from today (platform time) to ~3 months ahead, in slots the platform runs that weekday, still open for booking. */
const validateSchedule = async (dates, slots) => {
    const today = localToday();
    const earliest = storageDateStr(today);
    const latest = storageDateStr(addDays(today, MAX_DAYS_AHEAD));
    const slotDefs = await listSlots();
    const now = new Date();
    for (const d of dates) {
        const valid = /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && !Number.isNaN(new Date(d).getTime()) && new Date(d).toISOString().slice(0, 10) === d;
        if (!valid) throw new PaymentsError(`Invalid delivery date: ${d}`, 400, 'BAD_REQUEST');
        if (d < earliest) throw new PaymentsError('A delivery date cannot be in the past', 400, 'BAD_REQUEST');
        if (d > latest) throw new PaymentsError(`Deliveries can be booked up to ${MAX_DAYS_AHEAD} days ahead`, 400, 'BAD_REQUEST');
        for (const slot of slots) {
            if (!slotServesDay(slotDefs, slot, new Date(d).getUTCDay())) throw new PaymentsError(`The ${slot} slot is not available on ${d}`, 400, 'BAD_REQUEST');
            const def = slotDefs.find((x) => x.key === String(slot));
            if (def?.startTime && bookingClosesAt(d, def) <= now) {
                throw new PaymentsError(`Orders for ${def.name || slot} on ${d} are closed. Please choose a later slot or day.`, 400, 'SLOT_CLOSED');
            }
        }
    }
};

/** Monday of the current week in the platform's calendar (UTC midnight, like every other stored date). */
const startOfWeek = () => {
    const today = localToday();
    const dow = today.getUTCDay();
    return addDays(today, dow === 0 ? -6 : 1 - dow);
};

/**
 * Prices the whole cart from the database (never from the browser) and creates one pending order per date/slot group.
 * Total = items total x (distinct delivery days x distinct slots) + food VAT + platform fee, the same formula the
 * checkout screen shows. Returns the pending orders and the amount to collect.
 */
const createPendingPantryOrders = async ({ userId, vendorId, groups, deliveryAddress, minimumTotal = 0, customerNote = '', dryRun = false, couponCode = '' }) => {
    const cfg = await loadCartPricingConfig(vendorId);
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const shop = await FoodRestaurant.findById(vendorId).select('zoneId location restaurantName pantryOrderMode').lean();
    const shopZoneId = shop?.zoneId || null;
    // Without a zone a shop has no city: no currency, no VAT rate and no drivers can be planned for it.
    if (!shop) throw new PaymentsError('This shop was not found', 404, 'SHOP_NOT_FOUND');
    if (!shopZoneId) throw new PaymentsError(`${shop.restaurantName || 'This shop'} is not set up for delivery yet. Please choose another shop.`, 400, 'SHOP_NO_ZONE');
    // Where the customer is: their pinned address must lie inside a delivery zone. A different sub-zone than the shop's is fine
    // inside the same city (the bag then goes through the hub); another city is refused.
    const pin = deliveryAddress?.location?.coordinates;
    const pinned = Array.isArray(pin) && pin.length === 2 && (Number(pin[0]) !== 0 || Number(pin[1]) !== 0);
    let customerZoneId = shopZoneId;
    if (pinned) {
        try {
            customerZoneId = (await assertAddressInZone(deliveryAddress, { source: 'pantry_checkout', userId })).zoneId;
        } catch (err) {
            if (err instanceof ZoneError) throw new PaymentsError(err.message, 400, 'OUTSIDE_ZONES');
            throw err;
        }
    }
    const crossZone = !!shopZoneId && !!customerZoneId && String(shopZoneId) !== String(customerZoneId);
    // Every amount of these orders is in the shop's city currency (the same one checkout charges in).
    const { resolvePaymentContext } = await import('../../payments/payments.settings.js');
    const { currency: orderCurrency } = await resolvePaymentContext({ zoneId: shopZoneId });
    let crossSurchargePln = 0;
    const priced = [];
    let itemsTotalAll = 0;
    let totalDeliveries = 0;
    const visits = new Set();

    for (const group of groups) {
        if (!group.items?.length || !group.deliveryDates?.length || !group.deliverySlots?.length) {
            throw new PaymentsError('Missing required fields', 400, 'BAD_REQUEST');
        }
        group.deliveryDates = [...new Set(group.deliveryDates.map(String))].sort();
        group.deliverySlots = [...new Set(group.deliverySlots.map(String))];
        await validateSchedule(group.deliveryDates, group.deliverySlots);
        if (crossZone) {
            for (const key of group.deliverySlots) {
                const f = await crossZoneFeasibility({ vendor: shop, customerZoneId, slotKey: key });
                // No switch, no hub, or another city: for the customer the shop simply does not deliver to them.
                const plain = ['CROSS_ZONE_DISABLED', 'NO_HUB', 'DIFFERENT_CITY'].includes(f.code);
                if (!f.ok) throw new PaymentsError(plain ? `${shop.restaurantName} does not deliver to your zone` : `${shop.restaurantName}: ${f.reason}`, 400, plain ? 'ZONE_MISMATCH' : `CROSS_ZONE_${f.code}`);
                crossSurchargePln = f.surchargePln;
            }
        }
        let groupItemsTotal = 0;
        const processedItems = [];
        const cartRefs = []; // the id the app sent for each item ("<itemId>" or "<itemId>-<variant>"), for the quote lines
        for (const item of group.items) {
            // The app sends a plain item id, or "<itemId>-<variant name>" for a size/variant (e.g. "…a922-500gm").
            const idMatch = String(item.pantryItemId || '').match(/^([0-9a-fA-F]{24})(?:-(.+))?$/);
            if (!idMatch) throw new PaymentsError(`Invalid pantry item: ${item.title || item.pantryItemId}`, 400, 'BAD_REQUEST');
            const variantName = idMatch[2] || '';
            const pItem = await FoodItem.findById(idMatch[1]);
            if (!pItem || pItem.restaurantId.toString() !== String(vendorId)) {
                throw new PaymentsError(`Invalid pantry item: ${item.title || item.pantryItemId}`, 400, 'BAD_REQUEST');
            }
            if (!pItem.isAvailable) throw new PaymentsError(`Item out of stock: ${item.title || pItem.name}`, 400, 'BAD_REQUEST');
            const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
            let itemPrice = pItem.price || (pItem.variants && pItem.variants.length > 0 ? pItem.variants[0].price : 0);
            let title = pItem.name;
            if (variantName) {
                // Charged at the variant's own price, read from the database.
                const variant = (pItem.variants || []).find((v) => v.name === variantName);
                if (!variant) throw new PaymentsError(`This option is no longer available: ${pItem.name} - ${variantName}`, 400, 'BAD_REQUEST');
                itemPrice = variant.price;
                title = `${pItem.name} - ${variant.name}`;
            }
            groupItemsTotal += itemPrice * quantity;
            processedItems.push({ pantryItemId: pItem._id, title, price: itemPrice, quantity });
            cartRefs.push(String(item.pantryItemId));
        }
        // The bag is delivered once per day and slot of THIS group, so that is what is charged.
        const deliveries = group.deliveryDates.length * group.deliverySlots.length;
        const charged = round2(groupItemsTotal * deliveries);
        itemsTotalAll = round2(itemsTotalAll + charged);
        // One driver visit per distinct day + slot of the whole cart: a visit two groups share is charged once.
        // A visit the customer already has coming (a subscription, a single meal or an earlier bag in that slot) costs no second fee.
        const covered = await coveredDeliveryKeys({ userId, zoneId: customerZoneId, dates: group.deliveryDates });
        let feeDeliveries = 0;
        for (const d of group.deliveryDates) for (const sl of group.deliverySlots) {
            if (!visits.has(`${d}|${sl}`)) { visits.add(`${d}|${sl}`); if (!covered.has(deliveryKey(d, sl))) feeDeliveries += 1; }
        }
        totalDeliveries += feeDeliveries;
        priced.push({ group, processedItems, cartRefs, itemsTotal: groupItemsTotal, charged, deliveries: feeDeliveries });
    }
    // ACM-126: an on-demand shop takes one delivery (one day, one slot) per order; repeat days need a subscription shop.
    if (shop?.pantryOrderMode === 'ondemand' && visits.size > 1) {
        throw new PaymentsError(`${shop.restaurantName} takes on-demand orders only: choose one delivery day and one slot`, 400, 'ONDEMAND_SINGLE_DELIVERY');
    }

    // Flat cross-zone surcharge: once per slot visit of the whole cart, nothing again for a slot the customer already pays it for.
    let crossZoneSurcharge = 0;
    if (crossZone) {
        const dates = [...new Set(priced.flatMap((p) => p.group.deliveryDates))];
        const already = await coveredCrossZoneKeys({ userId, dates });
        crossZoneSurcharge = round2([...visits].filter((k) => { const [d, sl] = k.split('|'); return !already.has(deliveryKey(d, sl)); }).length * crossSurchargePln);
    }
    // Coupon (ACM-19): reduces the items only, before VAT; never the delivery fee, platform fee or surcharge. A code that
    // cannot be used stops checkout with the reason, so the customer never pays a price they did not see.
    let coupon = null;
    if (String(couponCode || '').trim()) {
        const { priceCoupon, CouponError } = await import('../coupons/coupon.service.js');
        const { cityIdForZone } = await import('../platform/platformConfig.service.js');
        try {
            coupon = await priceCoupon({ code: couponCode, kind: 'customer', ownerId: userId, cityId: await cityIdForZone(shopZoneId), currency: orderCurrency, base: itemsTotalAll });
        } catch (err) {
            if (err instanceof CouponError) throw new PaymentsError(err.message, 409, err.code || 'COUPON_INVALID');
            throw err;
        }
    }
    const couponDiscountAll = coupon ? round2(coupon.discount) : 0;
    const itemsNetAll = round2(itemsTotalAll - couponDiscountAll);
    const foodVatAmountAll = round2(itemsNetAll * (cfg.foodVatPercent / 100));
    const deliveryFeeAll = round2(cfg.feePerOrder * totalDeliveries);
    // Delivery VAT on the delivery fee and cross-zone surcharge, as for single meals and subscriptions (city "delivery" rate).
    const taxedDelivery = round2(deliveryFeeAll + crossZoneSurcharge);
    if (taxedDelivery > 0 && cfg.deliveryVatPercent == null) {
        throw new PaymentsError('The delivery VAT rate is not set for this city yet. Please try again later.', 400, 'VAT_NOT_SET');
    }
    const deliveryVatPercent = Number(cfg.deliveryVatPercent) || 0;
    const deliveryVatAmountAll = round2(taxedDelivery * deliveryVatPercent / 100);
    const serverTotal = round2(itemsNetAll + foodVatAmountAll + deliveryFeeAll + crossZoneSurcharge + deliveryVatAmountAll + cfg.platformFee);
    // Older single-group clients pass the whole-cart total they computed; honour it only when it is HIGHER than ours.
    const grandTotal = Math.max(serverTotal, round2(minimumTotal));
    if (!(grandTotal > 0)) throw new PaymentsError('Invalid order total', 400, 'BAD_REQUEST');

    // Split the grand total across the orders in proportion to their items so the parts add up exactly.
    let allocated = 0;
    const orders = [];
    const weekStartDate = startOfWeek();
    for (let i = 0; i < priced.length; i++) {
        const { group, processedItems, itemsTotal, charged, deliveries } = priced[i];
        const share = i === priced.length - 1 ? round2(grandTotal - allocated) : round2(itemsTotalAll > 0 ? grandTotal * (charged / itemsTotalAll) : grandTotal / priced.length);
        allocated = round2(allocated + share);

        const dailyDeliveries = [];
        for (const dateStr of group.deliveryDates) {
            const dayDate = new Date(dateStr);
            const dayOfWeek = dayDate.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
            // Each bag has its own 4-digit PIN: the customer reads it out at the door and the driver enters it.
            for (const slot of group.deliverySlots) dailyDeliveries.push({ date: dayDate, dayOfWeek, slot, status: 'scheduled', deliveryPin: newDeliveryPin() });
        }
        orders.push({
            orderId: `PO-${Math.random().toString(36).substr(2, 6).toUpperCase()}`,
            userId,
            vendorId,
            items: processedItems,
            deliveryDates: group.deliveryDates,
            deliverySlots: group.deliverySlots,
            deliveryAddress,
            customerNote: String(customerNote || '').trim().slice(0, 300),
            pricing: {
                itemsTotal,
                deliveryFee: round2(cfg.feePerOrder * deliveries),
                foodVatPercent: cfg.foodVatPercent,
                foodVatAmount: round2(foodVatAmountAll * (itemsTotalAll > 0 ? charged / itemsTotalAll : 1)),
                couponCode: coupon?.code || '',
                couponDiscount: round2(couponDiscountAll * (itemsTotalAll > 0 ? charged / itemsTotalAll : 1)),
                platformFee: i === 0 ? cfg.platformFee : 0,
                crossZoneSurcharge: i === 0 ? crossZoneSurcharge : 0,
                deliveryVatPercent,
                deliveryVatAmount: round2((cfg.feePerOrder * deliveries + (i === 0 ? crossZoneSurcharge : 0)) * deliveryVatPercent / 100),
                total: share,
                currency: orderCurrency
            },
            zoneId: customerZoneId || null,
            crossZone,
            status: 'pending_payment',
            dailyDeliveries,
            paymentOrderId: '',
            weekStartDate
        });
    }
    const breakdown = {
        itemsTotal: itemsTotalAll,
        foodVatPercent: cfg.foodVatPercent,
        foodVatAmount: foodVatAmountAll,
        deliveries: totalDeliveries,
        deliveryFeePerDelivery: cfg.feePerOrder,
        deliveryFee: deliveryFeeAll,
        platformFee: cfg.platformFee,
        crossZoneSurcharge,
        deliveryVatPercent,
        deliveryVatAmount: deliveryVatAmountAll,
        coupon: coupon ? { code: coupon.code, discount: couponDiscountAll, description: coupon.description || '' } : null,
        total: grandTotal,
        currency: orderCurrency,
        // What each item costs for all of its own days and slots (what the checkout lists per item).
        lines: priced.flatMap((p) => p.processedItems.map((it, idx) => ({
            ref: p.cartRefs[idx],
            pantryItemId: String(it.pantryItemId),
            title: it.title,
            unitPrice: it.price,
            quantity: it.quantity,
            deliveries: p.group.deliveryDates.length * p.group.deliverySlots.length,
            total: round2(it.price * it.quantity * p.group.deliveryDates.length * p.group.deliverySlots.length)
        })))
    };
    if (dryRun) return { orders: [], grandTotal, breakdown };
    const saved = await PantryOrder.insertMany(orders);
    // The coupon's use is held under the cart's first order while the payment is open; kept when paid, released if not.
    if (coupon) {
        const { reserveCoupon } = await import('../coupons/coupon.service.js');
        await reserveCoupon({ coupon: { couponId: coupon.couponId, code: coupon.code, discount: couponDiscountAll }, kind: 'customer', ownerId: userId, refType: 'pantry_order', refId: saved[0].orderId, currency: orderCurrency });
    }
    return { orders: saved, grandTotal, breakdown };
};

/**
 * The delivery address of a pantry order: a saved address (addressId, preferred) or an inline object from older apps.
 * Saved addresses carry the zipCode and door details the shop and driver need.
 */
const resolvePantryAddress = async (user, { addressId, deliveryAddress }) => {
    if (addressId) {
        const saved = (user?.addresses || []).find((a) => String(a._id) === String(addressId));
        if (!saved) throw new PaymentsError('This saved address was not found. Please choose another address.', 400, 'ADDRESS_NOT_FOUND');
        const coords = saved.location?.coordinates;
        if (!Array.isArray(coords) || coords.length !== 2) throw new PaymentsError('This address has no map pin. Please edit it and place the pin on your door.', 400, 'ADDRESS_NO_PIN');
        return {
            street: saved.street || '',
            additionalDetails: saved.additionalDetails || '',
            city: saved.city || '',
            state: saved.state || saved.city || '',
            pincode: saved.zipCode || '',
            label: saved.label === 'Other' && saved.customLabel ? saved.customLabel : (saved.label || 'Home'),
            location: { type: 'Point', coordinates: coords }
        };
    }
    const raw = deliveryAddress || user?.deliveryAddress || null;
    return raw ? normalizeAddress(raw) : null;
};

/** Creates the pending orders and starts one payment that settles all of them. */
const checkoutPantry = async (req, res, { groups, minimumTotal, expectedTotal }) => {
    const userId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized: User ID missing from token' });
    const { vendorId, deliveryAddress: customDeliveryAddress, addressId, customerNote, provider, zoneId, returnPath, cancelPath, language, couponCode } = req.body;
    if (!vendorId || !groups?.length) return res.status(400).json({ success: false, message: 'Missing required fields' });

    const user = await FoodUser.findById(userId);
    let finalDeliveryAddress;
    try {
        finalDeliveryAddress = await resolvePantryAddress(user, { addressId, deliveryAddress: customDeliveryAddress });
    } catch (err) {
        if (err instanceof PaymentsError) return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
        throw err;
    }
    if (!finalDeliveryAddress) return res.status(400).json({ success: false, code: 'ADDRESS_REQUIRED', message: 'Please choose a delivery address.' });

    // Provider and currency come from the SHOP's zone (its city's currency) — exactly what the checkout screen showed
    // (it asks /payments/methods with the shop's id). Never the customer's phone country.
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const vendorZone = (await FoodRestaurant.findById(vendorId).select('zoneId').lean())?.zoneId || zoneId;
    const ctx = await resolvePaymentContext({ zoneId: vendorZone });
    const available = await resolveProviders({ country: ctx.country, currency: ctx.currency });
    if (!available.length) {
        return res.status(503).json({ success: false, code: 'NO_PROVIDER', message: 'No payment method is available for your region right now. Please contact support.' });
    }

    let orders = [];
    try {
        const built = await createPendingPantryOrders({ userId, vendorId, groups, deliveryAddress: finalDeliveryAddress, minimumTotal, customerNote, couponCode });
        orders = built.orders;
        if (expectedTotal != null && Math.abs(round2(expectedTotal) - built.grandTotal) > 0.01) {
            throw new PaymentsError('Prices have changed. Please review your cart and try again.', 409, 'PRICE_CHANGED');
        }
        const { payment } = await startPayment({
            purpose: 'pantry',
            ownerType: 'user',
            ownerId: userId,
            amount: built.grandTotal,
            currency: ctx.currency,
            country: ctx.country,
            provider,
            description: `Pantry order (${orders.length} ${orders.length === 1 ? 'group' : 'groups'})`,
            customer: { name: user?.name, email: user?.email, phone: user?.phone },
            language,
            returnPath: returnPath || '/user/orders',
            cancelPath: cancelPath || '/user/pantry-checkout',
            refs: { orderIds: orders.map((o) => o.orderId) }
        });
        await PantryOrder.updateMany({ _id: { $in: orders.map((o) => o._id) } }, { $set: { paymentOrderId: payment.transactionId } });
        return res.status(200).json({ success: true, payment, order: orders[0], orders });
    } catch (error) {
        if (orders.length) {
            const { releaseCoupon } = await import('../coupons/coupon.service.js');
            await releaseCoupon({ refType: 'pantry_order', refId: orders[0].orderId, note: 'Payment could not be started' }).catch(() => {});
            await PantryOrder.deleteMany({ _id: { $in: orders.map((o) => o._id) }, status: 'pending_payment' }).catch(() => {});
        }
        if (error instanceof PaymentsError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
        console.error('Error creating pantry order:', error);
        return res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
};

// 0a. Which date + slot combinations can no longer be booked (checkout greys them out; the server refuses them anyway).
router.get('/closed-slots', async (req, res) => {
    try {
        res.json({ success: true, closed: await closedPantrySlots() });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Could not load delivery slots' });
    }
});

// 0. Quote: the exact price checkout will charge (same function, nothing saved). The checkout screen shows this, so
// fees the customer does not pay (a delivery they already have coming) and cross-zone surcharges always match.
router.post('/quote', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const userId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;
        const { vendorId, groups, addressId, deliveryAddress, couponCode } = req.body || {};
        if (!vendorId || !groups?.length) return res.status(400).json({ success: false, message: 'Missing required fields' });
        const user = await FoodUser.findById(userId).select('addresses deliveryAddress').lean();
        const address = await resolvePantryAddress(user, { addressId, deliveryAddress });
        const { breakdown } = await createPendingPantryOrders({ userId, vendorId, groups, deliveryAddress: address, dryRun: true, couponCode });
        return res.json({ success: true, quote: breakdown });
    } catch (error) {
        if (error instanceof PaymentsError) return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
        console.error('Error pricing pantry cart:', error);
        return res.status(500).json({ success: false, message: 'Could not price your cart. Please try again.' });
    }
});

// 1. Checkout: one payment for the whole cart, all date/slot groups created together
router.post('/checkout', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const { groups, expectedTotal } = req.body;
        return await checkoutPantry(req, res, { groups, expectedTotal });
    } catch (error) {
        console.error('Error in pantry checkout:', error);
        return res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
});

// 1b. Create Order (single group, kept for older clients)
router.post('/create-order', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const { items, deliveryDates, deliverySlots, totalOverride } = req.body;
        if (!items || !items.length || !deliveryDates || !deliveryDates.length || !deliverySlots || !deliverySlots.length) {
            return res.status(400).json({ success: false, message: 'Missing required fields' });
        }
        return await checkoutPantry(req, res, { groups: [{ items, deliveryDates, deliverySlots }], minimumTotal: totalOverride != null ? Number(totalOverride) : 0 });
    } catch (error) {
        console.error('Error creating pantry order:', error);
        return res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
});

// 3. Get User Orders
router.get('/my-orders', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const userId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;
        const { type, date, page, limit } = req.query; // 'upcoming' or 'past' or 'date'

        let query = { userId };

        // The order itself is only pending_payment / paid / cancelled; each bag (dailyDeliveries) carries its own delivery
        // status. "Today" is the platform's day (PLATFORM_TIMEZONE), not a fixed country's.
        const today = localDateStr();
        const finished = ['delivered', 'failed'];
        if (date) {
            query.deliveryDates = date;
        } else if (type === 'upcoming') {
            // Paid orders with a bag still to come today.
            query.status = 'paid';
            query.deliveryDates = today;
            query.dailyDeliveries = { $elemMatch: { date: dateOnlyFromStr(today), status: { $nin: finished } } };
        } else if (type === 'past') {
            // Cancelled orders, and paid orders whose bags are all handed over (or failed) or whose days are all behind us.
            query.$or = [
                { status: 'cancelled' },
                { status: 'paid', dailyDeliveries: { $not: { $elemMatch: { status: { $nin: finished } } } } },
                { status: 'paid', deliveryDates: { $not: { $elemMatch: { $gte: today } } } }
            ];
        }

        let queryObj = PantryOrder.find(query)
            .populate('vendorId', 'restaurantName logo')
            .sort({ createdAt: -1 });
            
        let totalOrders = 0;
        let totalPages = 1;
        let currentPage = 1;

        if (!date && page && limit) {
            currentPage = parseInt(page, 10) || 1;
            const pageLimit = parseInt(limit, 10) || 9;
            const skip = (currentPage - 1) * pageLimit;
            
            totalOrders = await PantryOrder.countDocuments(query);
            totalPages = Math.ceil(totalOrders / pageLimit);

            queryObj = queryObj.skip(skip).limit(pageLimit);
        }

        const orders = await queryObj;

        if (!date && page && limit) {
            res.status(200).json({ success: true, orders, pagination: { currentPage, totalPages, totalOrders } });
        } else {
            res.status(200).json({ success: true, orders });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
});


// ─── VENDOR ROUTES ──────────────────────────────────────────────────────────

// 4. Get Vendor Orders Grouped By Day
// 3b. Live tracking of a pantry order: the bag due next (one on its way first, then today's, then the next one), with its own
// status, door PIN and driver. The driver's name, photo and phone follow the same customer visibility controls as meals.
router.get('/:id/track', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const userId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;
        const order = await PantryOrder.findOne({ _id: req.params.id, userId })
            .populate('vendorId', 'restaurantName location zoneId')
            .populate('dailyDeliveries.driverId', 'name profilePhoto vehicleType phone')
            .lean();
        if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
        const today = localDateStr();
        const day = (d) => storageDateStr(d.date);
        const bags = (order.dailyDeliveries || []).slice().sort((a, b) => day(a).localeCompare(day(b)));
        const open = bags.filter((d) => !['delivered', 'failed'].includes(d.status));
        const bag = open.find((d) => d.status === 'out_for_delivery')
            || open.find((d) => day(d) === today)
            || open.find((d) => day(d) >= today)
            || bags.filter((d) => day(d) <= today).pop()
            || bags[0];
        if (!bag) return res.status(404).json({ success: false, message: 'This order has no deliveries' });
        const { visibilityFor, applyCustomerOrderVisibility } = await import('../platform/visibility.js');
        const vis = await visibilityFor('customer', { zoneId: order.zoneId || order.vendorId?.zoneId });
        const driver = bag.driverId && typeof bag.driverId === 'object' ? bag.driverId : null;
        const card = applyCustomerOrderVisibility({
            _id: order._id,
            isPantry: true,
            orderId: order.orderId,
            status: bag.status,
            deliveryPin: ['delivered', 'failed'].includes(bag.status) ? '' : (bag.deliveryPin || ''),
            deliveryDate: day(bag),
            slot: bag.slot,
            vendor: { name: order.vendorId?.restaurantName || '', location: order.vendorId?.location || null },
            deliveryAddress: order.deliveryAddress,
            meals: [{ name: (order.items || []).map((i) => `${i.quantity}x ${i.title}`).join(', ') }],
            dispatch: { deliveryPartner: driver ? { _id: driver._id, name: driver.name, profilePhoto: driver.profilePhoto, vehicleType: driver.vehicleType, phone: driver.phone } : null }
        }, vis);
        return res.json({ success: true, order: card });
    } catch (error) {
        console.error('Error tracking pantry order:', error);
        return res.status(500).json({ success: false, message: 'Could not load this order' });
    }
});

router.get('/vendor', authMiddleware, requireRoles('RESTAURANT'), async (req, res) => {
    try {
        const { date } = req.query; // date in YYYY-MM-DD
        const vendorId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;

        let query = { vendorId, status: 'paid' };

        if (date) {
            const startOfDay = new Date(date);
            startOfDay.setUTCHours(0, 0, 0, 0);
            const endOfDay = new Date(startOfDay.getTime() + 86_400_000 - 1);

            query['dailyDeliveries.date'] = { $gte: startOfDay, $lte: endOfDay };
        }

        const orders = await PantryOrder.find(query)
            .populate('userId', 'firstName lastName name phone')
            .sort({ createdAt: -1 });

        const expandedOrders = [];
        // What the shop may see about each customer (ACM-136/137): by default a short name ("Anna K."), no phone.
        const { visibilityFor, vendorCustomerView } = await import('../platform/visibility.js');
        const { FoodRestaurant: ShopModel } = await import('../../food/restaurant/models/restaurant.model.js');
        const shop = await ShopModel.findById(vendorId).select('zoneId').lean();
        const vis = await visibilityFor('vendor', { zoneId: shop?.zoneId });
        const customerOf = (u) => (u ? { _id: u._id, ...vendorCustomerView({ name: u.name || [u.firstName, u.lastName].filter(Boolean).join(' '), phone: u.phone }, undefined, vis) } : null);
        orders.forEach(order => {
            order.dailyDeliveries.forEach(delivery => {
                // If date was specified, filter out the deliveries for other days
                if (date) {
                    const startOfDay = new Date(date);
                    startOfDay.setUTCHours(0, 0, 0, 0);
                    const endOfDay = new Date(startOfDay.getTime() + 86_400_000 - 1);
                    if (new Date(delivery.date).getTime() < startOfDay.getTime() || new Date(delivery.date).getTime() > endOfDay.getTime()) {
                        return;
                    }
                }

                expandedOrders.push({
                    id: order._id,
                    orderId: order.orderId,
                    deliveryId: delivery._id, // important for updates
                    day: delivery.dayOfWeek,
                    date: delivery.date,
                    status: delivery.status, // mapped from daily delivery
                    itemsName: order.items.map(i => `${i.quantity}x ${i.title}`).join(', '),
                    customerNote: order.customerNote || '',
                    deliverySlot: delivery.slot,
                    zone: order.deliveryAddress.city + ' - ' + (order.deliveryAddress.label || order.deliveryAddress.street),
                    customer: customerOf(order.userId),
                    createdAt: order.createdAt
                });
            });
        });

        // Where each bag's pickup stands, so the card can offer "Resend request" while no driver has accepted it.
        if (expandedOrders.length) {
            const { CollectionBatch } = await import('../delivery/collectionBatch.model.js');
            const openBatches = await CollectionBatch.find({
                vendorId, status: { $in: ['pending', 'driver_assigned'] }, deliveryDate: { $in: [...new Set(expandedOrders.map((o) => new Date(o.date).getTime()))].map((t) => new Date(t)) }
            }).select('deliveryDate deliverySlot status').lean();
            const pickupOf = new Map(openBatches.map((b) => [`${storageDateStr(b.deliveryDate)}|${b.deliverySlot}`, b.status]));
            for (const row of expandedOrders) {
                const status = pickupOf.get(`${storageDateStr(row.date)}|${row.deliverySlot}`) || null;
                row.pickup = { status, canResend: status === 'pending' && row.status === 'ready' };
            }
        }

        res.status(200).json({ success: true, orders: expandedOrders });
    } catch (error) {
        console.error('Error fetching vendor pantry orders:', error);
        res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
});

// 5. Update Daily Delivery Status (Vendor marking it ready)
router.patch('/:id/daily-status', authMiddleware, requireRoles('RESTAURANT'), async (req, res) => {
    try {
        const { deliveryId, status } = req.body;
        const vendorId = req.user?._id || req.user?.userId || req.user?.accountId || req.user?.id;
        // The shop only prepares the bag; pickup, delivery and failure are set by the driver steps (PINs).
        if (!['preparing', 'ready'].includes(status)) return res.status(400).json({ success: false, message: 'Status must be preparing or ready' });

        // Find the order that has this dailyDelivery
        const order = await PantryOrder.findOne({ _id: req.params.id, vendorId });
        if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
        if (order.status !== 'paid') return res.status(409).json({ success: false, message: 'This order is not paid' });

        const deliveryIndex = order.dailyDeliveries.findIndex(d => d._id.toString() === String(deliveryId));
        if (deliveryIndex === -1) return res.status(404).json({ success: false, message: 'Delivery day not found' });

        const delivery = order.dailyDeliveries[deliveryIndex];
        if (!['scheduled', 'preparing', 'ready'].includes(delivery.status)) {
            return res.status(409).json({ success: false, message: `This bag is already ${delivery.status.replace(/_/g, ' ')}` });
        }
        if (storageDateStr(delivery.date) > storageDateStr(localToday())) {
            return res.status(409).json({ success: false, message: 'This bag is for a later day. You can prepare it on its delivery day.' });
        }
        // Same slot timing rule as meals: a dinner bag cannot be marked ready (and sent to drivers) during the lunch window.
        const { checkAdminTimingWindow } = await import('../subscription/dmb.dailyOrder.service.js');
        const timing = await checkAdminTimingWindow(delivery.slot);
        if (!timing.allowed) return res.status(409).json({ success: false, code: 'OUTSIDE_SLOT_WINDOW', message: timing.message });

        delivery.status = status;
        await order.save();

        // All bags and meals of this shop for the slot are ready: ask the drivers to collect (collection PIN for the shop).
        if (status === 'ready') {
            const { triggerDriverNotificationIfAllReady } = await import('../subscription/dmb.dailyOrder.service.js');
            await triggerDriverNotificationIfAllReady(vendorId, delivery.date, delivery.slot);
        }

        res.status(200).json({ success: true, message: 'Status updated', order });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server error', error: error.message });
    }
});

export default router;
