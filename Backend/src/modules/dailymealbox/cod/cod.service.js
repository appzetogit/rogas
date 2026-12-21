import { DMBSubscription } from '../subscription/subscription.model.js';
import { DMBDailyOrder } from '../subscription/dmb.dailyOrder.model.js';
import { FoodUser } from '../../../core/users/user.model.js';
import { getControl, raiseAdminAlert } from '../platform/platformConfig.service.js';
import { notify } from '../notifications/notify.js';
import { msg } from '../../i18n/i18n.service.js';
import { addDays, localToday, storageDateStr } from '../../../utils/platformTime.js';
import { logger } from '../../../utils/logger.js';
import { platformCurrencySync } from '../../payments/payments.settings.js';

/**
 * Cash on delivery for subscriptions — "Pay per delivery" (PRD §8.6).
 *
 * One setting family (ACM-189 `cashOnDelivery`, per city) drives checkout, the driver's cash collection and finance:
 *   - checkout: nothing is charged; the subscription is active at once and every delivery carries `cod.amountDue`, its own
 *     price (pricing.priceDailyOrder — the same function the quote used) plus, on the first delivery only, the one-time
 *     platform fee. The amount is fixed when the order is created; the driver must collect exactly it.
 *   - skip / pause / holidays need no compensation (nothing was paid); cancel ends after the last locked delivery.
 *   - a customer-side failure is a strike; `strikesToBlock` strikes in `strikeWindowDays` block COD and put the
 *     customer's COD subscriptions on hold until they pay online (switchToOnline). Switching the city off gives 7 days of
 *     grace, then the same hold.
 * Driver cash (collection, deposits, netting) lives in codCash.service.js.
 */

export class CodError extends Error {
    constructor(message, code = 'COD_INVALID', statusCode = 400, details = undefined) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
        this.details = details;
    }
}

export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Orders that may still be handed over (and so still carry cash to collect). */
export const COD_LIVE = ['scheduled', 'preparing', 'ready', 'hub_transit', 'out_for_delivery'];
/** Failure reasons that are the customer's fault — each one is a COD strike. */
export const STRIKE_REASONS = ['no_one_home', 'wrong_address', 'customer_refused', 'could_not_pay'];
export const GRACE_DAYS = 7;

export const codSettings = (ctx = {}) => getControl('cashOnDelivery', ctx);

/** Cash on delivery is switched on for subscriptions in this zone's city. */
export const codOpenFor = async (zoneId) => {
    const s = await codSettings({ zoneId });
    return Boolean(s.enabled && s.subscriptions);
};

/**
 * Whether this customer may pay this quote per delivery in cash, and what each delivery would cost.
 * visible=false hides the option (switched off, a plan COD never covers, a COD-blocked customer — PRD: "COD is hidden");
 * visible=true + available=false shows it disabled with the reason the customer can act on.
 * `deliveries[i].amount` is what the driver collects for that delivery; the first one includes the platform fee.
 */
export const codOffer = async ({ userId, quote }) => {
    const hidden = (code, message) => ({ visible: false, available: false, code, message });
    const s = await codSettings({ zoneId: quote.zoneId });
    if (!s.enabled || !s.subscriptions) return hidden('COD_DISABLED', 'Cash on delivery is not available in your area');
    if (quote.cycle === 'annual' || !Array.isArray(quote.deliveryAmounts) || !quote.deliveryAmounts.length) {
        return hidden('COD_NOT_FOR_PLAN', 'This plan is paid upfront');
    }
    const user = userId ? await FoodUser.findById(userId).select('phone isVerified badDebt').lean() : null;
    if (!user) return hidden('COD_UNAVAILABLE', 'Log in to pay in cash');
    if (user.badDebt?.codBlocked) return hidden('COD_BLOCKED', 'Cash on delivery is not available on your account. Please pay online.');

    const platformFee = r2(quote.totals?.platformFee || 0);
    const deliveries = quote.deliveryAmounts.map((d, i) => ({ date: d.date, slot: d.slot, amount: r2(d.amount + (i === 0 ? platformFee : 0)) }));
    const highestAmount = Math.max(...deliveries.map((d) => d.amount));
    const offer = {
        visible: true,
        currency: quote.currency,
        maxAmountPerDelivery: Number(s.maxAmountPerDelivery) || 0,
        platformFee,
        deliveries,
        deliveryCount: deliveries.length,
        firstAmount: deliveries[0].amount,
        // The usual per-delivery amount (most deliveries cost the same; trial weeks and fees make the exceptions).
        typicalAmount: r2(deliveries[deliveries.length - 1].amount),
        highestAmount,
        total: r2(deliveries.reduce((sum, d) => sum + d.amount, 0))
    };
    if (!user.isVerified || !user.phone) {
        return { ...offer, available: false, code: 'PHONE_NOT_VERIFIED', message: 'Verify your phone number to pay in cash at the door' };
    }
    if ((user.badDebt?.codDebt || 0) > 0) {
        return { ...offer, available: false, code: 'UNPAID_DEBT', message: 'You have an unpaid cash delivery. Please contact Customer Service.', debt: r2(user.badDebt.codDebt) };
    }
    if (offer.maxAmountPerDelivery > 0 && highestAmount > offer.maxAmountPerDelivery + 0.004) {
        return { ...offer, available: false, code: 'COD_OVER_MAX', message: `Cash payment is limited to ${offer.maxAmountPerDelivery.toFixed(2)} per delivery` };
    }
    return { ...offer, available: true, code: null, message: '' };
};

/**
 * Whether this customer may pay a single meal (Select order) of `total` in cash at the door (PRD §8.6:
 * cod.allowed_for.select). Same rules as for subscriptions: city switch, verified phone, not blocked, no unpaid cash debt,
 * within the per-delivery cash limit.
 */
export const codSelectOffer = async ({ userId, zoneId, total }) => {
    const no = (code, message) => ({ available: false, code, message });
    const s = await codSettings({ zoneId });
    if (!s.enabled || s.select === false) return no('COD_DISABLED', 'Cash on delivery is not available for single meals in your area');
    const user = userId ? await FoodUser.findById(userId).select('phone isVerified badDebt').lean() : null;
    if (!user) return no('COD_UNAVAILABLE', 'Log in to pay in cash');
    if (user.badDebt?.codBlocked) return no('COD_BLOCKED', 'Cash on delivery is not available on your account. Please pay online.');
    if (!user.isVerified || !user.phone) return no('PHONE_NOT_VERIFIED', 'Verify your phone number to pay in cash at the door');
    if ((user.badDebt?.codDebt || 0) > 0) return no('UNPAID_DEBT', 'You have an unpaid cash delivery. Please contact Customer Service.');
    const max = Number(s.maxAmountPerDelivery) || 0;
    if (max > 0 && Number(total) > max + 0.004) return no('COD_OVER_MAX', `Cash payment is limited to ${max.toFixed(2)} per delivery`);
    return { available: true, code: null, message: '', amount: r2(total) };
};

// ─── Orders ─────────────────────────────────────────────────────────────────────────────────────────────

/** Payment fields of a newly generated daily order of `sub` priced at `pricing`. */
export const paymentFieldsForNewOrder = (sub, pricing) => (sub?.paymentMode === 'cod'
    ? { paymentMode: 'cod', cod: { amountDue: r2(pricing.totalPrice), platformFee: 0 } }
    : { paymentMode: 'prepaid' });

/** What the driver must collect for this order now (0 when nothing is due). */
export const cashDueFor = (order) => (order?.paymentMode === 'cod' && !order.cod?.collected ? r2(order.cod?.amountDue || 0) : 0);

/** Throws unless the driver confirmed collecting exactly the amount due. Returns that amount. */
export const assertCashCollected = (order, cashCollected) => {
    const due = cashDueFor(order);
    if (due <= 0) return 0;
    const given = Number(cashCollected);
    if (cashCollected === undefined || cashCollected === null || !Number.isFinite(given) || Math.abs(given - due) > 0.004) {
        throw new CodError(`Collect ${due.toFixed(2)} in cash and tap "Cash collected" before confirming this delivery`, 'CASH_NOT_COLLECTED', 409, { amountDue: due });
    }
    return due;
};

/**
 * Puts the subscription's one-time platform fee on its earliest open cash delivery. Runs once per subscription; when that
 * delivery is skipped or fails the fee is released and moves on to the next one (releaseCodPlatformFee).
 */
export const ensureCodPlatformFee = async (subscriptionId) => {
    const sub = await DMBSubscription.findById(subscriptionId).select('paymentMode codPlatformFee').lean();
    const fee = r2(sub?.codPlatformFee?.amount || 0);
    if (!sub || sub.paymentMode !== 'cod' || fee <= 0 || sub.codPlatformFee.collected) return null;
    if (sub.codPlatformFee.orderId) {
        // Self-healing: the delivery carrying the fee may have been skipped, failed, paused away or removed since.
        const cur = await DMBDailyOrder.findById(sub.codPlatformFee.orderId).select('status cod').lean();
        if (cur && (cur.cod?.collected || COD_LIVE.includes(cur.status))) return null;
        if (cur && (cur.cod?.platformFee || 0) > 0) {
            await DMBDailyOrder.updateOne(
                { _id: cur._id, 'cod.collected': { $ne: true }, 'cod.platformFee': cur.cod.platformFee },
                { $set: { 'cod.platformFee': 0, 'cod.amountDue': r2(Math.max(0, (cur.cod.amountDue || 0) - cur.cod.platformFee)) } }
            );
        }
        await DMBSubscription.updateOne({ _id: subscriptionId, 'codPlatformFee.orderId': sub.codPlatformFee.orderId }, { $set: { 'codPlatformFee.orderId': null } });
    }
    const target = await DMBDailyOrder.findOne({ subscriptionId, paymentMode: 'cod', status: { $in: COD_LIVE }, 'cod.collected': { $ne: true } })
        .sort({ deliveryDate: 1, createdAt: 1 }).select('cod').lean();
    if (!target) return null;
    const claimed = await DMBSubscription.updateOne(
        { _id: subscriptionId, 'codPlatformFee.orderId': null, 'codPlatformFee.collected': { $ne: true } },
        { $set: { 'codPlatformFee.orderId': target._id } }
    );
    if (!claimed.modifiedCount) return null;
    const placed = await DMBDailyOrder.updateOne(
        { _id: target._id, 'cod.platformFee': 0, 'cod.collected': { $ne: true }, 'cod.amountDue': target.cod.amountDue },
        { $set: { 'cod.platformFee': fee, 'cod.amountDue': r2(target.cod.amountDue + fee) } }
    );
    if (!placed.modifiedCount) {
        await DMBSubscription.updateOne({ _id: subscriptionId, 'codPlatformFee.orderId': target._id }, { $set: { 'codPlatformFee.orderId': null } });
        return null;
    }
    return target._id;
};

/**
 * The delivery carrying the platform fee will not be paid (call AFTER it was skipped / failed): take the fee off it and
 * move it on to the next open delivery.
 */
export const releaseCodPlatformFee = async (orderId) => {
    const o = await DMBDailyOrder.findById(orderId).select('subscriptionId cod').lean();
    if (!o?.subscriptionId || !((o.cod?.platformFee || 0) > 0) || o.cod.collected) return false;
    await ensureCodPlatformFee(o.subscriptionId);
    return true;
};

const lockContext = async () => {
    const { listSlots } = await import('../deliverySlot/deliverySlot.service.js');
    const { VendorTimingSettings } = await import('../../food/admin/models/vendorTimingSettings.model.js');
    const cutoff = (await VendorTimingSettings.findOne({ isActive: true }).lean())?.mealChangeCutoffTime || '20:00';
    return { slots: await listSlots(), mealChangeCutoff: cutoff };
};

/** Removes the subscription's deliveries that are not locked yet (their meals are not being prepared). Returns how many. */
const removeUnlockedOrders = async (sub, ctx) => {
    const { orderLockReason } = await import('../subscription/subscriptionManage.service.js');
    const lc = ctx || await lockContext();
    const candidates = await DMBDailyOrder.find({ subscriptionId: sub._id, status: 'scheduled', deliveryDate: { $gt: localToday() } }).select('deliveryDate deliverySlot vendorId cod').lean();
    const ids = [];
    for (const o of candidates) if (!(await orderLockReason(o, lc))) ids.push(o._id);
    if (!ids.length) return 0;
    const feeOrder = String(sub.codPlatformFee?.orderId || '');
    if (feeOrder && ids.some((id) => String(id) === feeOrder)) {
        await DMBSubscription.updateOne({ _id: sub._id, 'codPlatformFee.orderId': sub.codPlatformFee.orderId }, { $set: { 'codPlatformFee.orderId': null } });
    }
    await DMBDailyOrder.deleteMany({ _id: { $in: ids }, status: 'scheduled' });
    await ensureCodPlatformFee(sub._id);
    return ids.length;
};

/**
 * Cancelling a COD subscription: it ends after the last delivery that is already locked (there is no paid period to run
 * out). Unlocked deliveries are removed. Returns the new end date (exclusive), which is today when nothing is locked.
 */
export const codCancelEnd = async (sub) => {
    const { orderLockReason } = await import('../subscription/subscriptionManage.service.js');
    const lc = await lockContext();
    await removeUnlockedOrders(sub, lc);
    const today = localToday();
    const open = await DMBDailyOrder.find({ subscriptionId: sub._id, status: { $in: COD_LIVE }, deliveryDate: { $gte: today } }).select('deliveryDate deliverySlot vendorId status').lean();
    let last = null;
    for (const o of open) {
        if (o.status !== 'scheduled' || await orderLockReason(o, lc)) {
            if (!last || new Date(o.deliveryDate) > last) last = new Date(o.deliveryDate);
        }
    }
    // Orders are only created a day ahead, but a vendor type that locks earlier (catering: 2 days before) has already
    // committed to the deliveries after that — they still go out.
    const { deliveriesOn } = await import('../subscription/schedule.js');
    for (let d = addDays(today, 2); d <= addDays(today, 7); d = addDays(d, 1)) {
        for (const dv of deliveriesOn(sub, d, { slotDefs: lc.slots })) {
            if (await orderLockReason({ deliveryDate: d, deliverySlot: dv.slot, vendorId: dv.vendorId }, lc) && (!last || d > last)) last = new Date(d);
        }
    }
    return last ? addDays(last, 1) : today;
};

// ─── Holds (blocked customer, city switched off) ───────────────────────────────────────────────────────

/**
 * Stops a COD subscription until the customer pays online. Locked deliveries (already being prepared) still go out as cash
 * deliveries; the rest are removed. reason: cod_blocked | cod_disabled.
 */
export const holdSubscription = async (subscriptionId, reason) => {
    const sub = await DMBSubscription.findOneAndUpdate(
        { _id: subscriptionId, paymentMode: 'cod', status: { $in: ['active', 'paused'] } },
        { $set: { status: 'payment_hold', 'paymentHold.reason': reason, 'paymentHold.at': new Date(), 'paymentHold.graceUntil': null } },
        { new: true }
    );
    if (!sub) return null;
    const removed = await removeUnlockedOrders(sub);
    await notify({
        to: 'customer', id: sub.userId, event: 'cod_payment_hold',
        title: msg('Your meals are on hold'),
        body: reason === 'cod_blocked'
            ? msg('Cash on delivery is no longer available on your account. Pay online to keep receiving your meals.')
            : msg('Cash on delivery has ended in your area. Pay online to keep receiving your meals.'),
        link: '/user/profile', data: { subscriptionId: sub.subscriptionId }
    }).catch(() => {});
    logger.info(`[cod] ${sub.subscriptionId} on payment hold (${reason}), ${removed} unlocked deliveries removed`);
    return sub;
};

export const holdCustomerCodSubscriptions = async (userId, reason) => {
    const subs = await DMBSubscription.find({ userId, paymentMode: 'cod', status: { $in: ['active', 'paused'] } }).select('_id').lean();
    let held = 0;
    for (const s of subs) if (await holdSubscription(s._id, reason)) held++;
    return held;
};

/** A hold can be lifted (COD unblocked / switched on again): the subscription continues as a cash subscription. */
export const releaseHold = async (subscriptionId) => {
    const today = localToday();
    const sub = await DMBSubscription.findOneAndUpdate(
        { _id: subscriptionId, paymentMode: 'cod', status: 'payment_hold', $or: [{ endDate: null }, { endDate: { $gt: today } }] },
        { $set: { status: 'active', 'paymentHold.reason': null, 'paymentHold.at': null, 'paymentHold.graceUntil': null } },
        { new: true }
    );
    if (!sub) return null;
    try {
        const { generateForSubscription } = await import('../subscription/orderGeneration.js');
        await generateForSubscription(sub.toObject());
    } catch (err) {
        logger.warn(`[cod] order generation after hold release failed for ${sub.subscriptionId}: ${err.message}`);
    }
    await notify({
        to: 'customer', id: sub.userId, event: 'cod_hold_released',
        title: msg('Your meals are back on'),
        body: msg('You can pay in cash at the door again. Your deliveries continue as planned.'),
        link: '/user/calendar', data: { subscriptionId: sub.subscriptionId }
    }).catch(() => {});
    return sub;
};

/** Customer Service unblocked COD: subscriptions held because of the block continue (if COD is still on in their city). */
export const releaseCustomerCodHolds = async (userId) => {
    const user = await FoodUser.findById(userId).select('badDebt').lean();
    if (user?.badDebt?.codBlocked) return 0;
    const subs = await DMBSubscription.find({ userId, paymentMode: 'cod', status: 'payment_hold', 'paymentHold.reason': 'cod_blocked' }).select('_id zoneId').lean();
    let released = 0;
    for (const s of subs) {
        if (!(await codOpenFor(s.zoneId))) continue;
        if (await releaseHold(s._id)) released++;
    }
    return released;
};

// ─── Strikes ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A COD delivery failed. The platform fee moves to the next delivery. A customer-side reason is a strike (once per
 * order); with the no-show fee on, the delivery's value becomes the customer's COD debt; enough strikes block COD.
 */
export const handleCodFailure = async (order, reason) => {
    if (order?.paymentMode !== 'cod' || order.cod?.collected) return { strike: false };
    await releaseCodPlatformFee(order._id);
    if (!STRIKE_REASONS.includes(reason)) return { strike: false };
    const marked = await DMBDailyOrder.findOneAndUpdate({ _id: order._id, 'cod.strikeAt': null }, { $set: { 'cod.strikeAt': new Date() } }, { new: true }).lean();
    if (!marked) return { strike: false };
    const s = await codSettings({ zoneId: order.zoneId });
    const amount = r2(marked.cod?.amountDue || 0);
    const debt = Boolean(s.noShowFee) && amount > 0 ? amount : 0;
    await FoodUser.updateOne(
        { _id: order.userId },
        { $push: { 'badDebt.codStrikes': { at: new Date(), orderId: order._id, reason, amount } }, ...(debt ? { $inc: { 'badDebt.codDebt': debt } } : {}) }
    );
    const user = await FoodUser.findById(order.userId).select('name badDebt').lean();
    // Strikes inside the window count — but not those from before Customer Service last lifted a block.
    let since = new Date(Date.now() - (Number(s.strikeWindowDays) || 60) * 86_400_000);
    if (user?.badDebt?.codStrikesClearedAt && new Date(user.badDebt.codStrikesClearedAt) > since) since = new Date(user.badDebt.codStrikesClearedAt);
    const strikes = (user?.badDebt?.codStrikes || []).filter((x) => new Date(x.at) >= since).length;
    let blocked = false;
    if (strikes >= (Number(s.strikesToBlock) || 2) && !user?.badDebt?.codBlocked) {
        const res = await FoodUser.updateOne(
            { _id: order.userId, 'badDebt.codBlocked': { $ne: true } },
            { $set: { 'badDebt.codBlocked': true }, $push: { 'badDebt.notes': { text: `Cash on delivery blocked automatically after ${strikes} failed cash deliveries`, by: 'system', at: new Date() } } }
        );
        blocked = res.modifiedCount > 0;
        if (blocked) {
            await holdCustomerCodSubscriptions(order.userId, 'cod_blocked');
            await raiseAdminAlert({
                type: 'cod_blocked', severity: 'warning',
                title: `Cash on delivery blocked: ${user?.name || 'customer'}`,
                message: `${strikes} failed cash deliveries in ${Number(s.strikeWindowDays) || 60} days. Their cash subscriptions are on hold until they pay online. Customer Service can lift the block.`,
                entityType: 'FoodUser', entityId: order.userId, link: '/admin/food/dmb/bad-debt', dedupeKey: `cod_blocked:${order.userId}:${storageDateStr(new Date())}`
            });
        }
    }
    if (!blocked) {
        await notify({
            to: 'customer', id: order.userId, event: 'cod_strike',
            title: msg('We missed you'),
            body: debt
                ? msg('Your cash delivery could not be handed over. Its value of {{amount}} is due. Repeated missed deliveries end cash payment for your account.', { amount: amount.toFixed(2) })
                : msg('Your cash delivery could not be handed over. Repeated missed deliveries end cash payment for your account.'),
            link: '/user/orders', data: { orderId: String(order._id) }
        }).catch(() => {});
    }
    return { strike: true, strikes, blocked, debt };
};

// ─── Switching a COD subscription to online payment ───────────────────────────────────────────────────

/**
 * What switching to online payment would charge: every delivery from the first day whose deliveries are all still
 * unlocked ("boundary") to the end of the period, at the same per-delivery prices, plus the platform fee if it has not been
 * (and will not be) collected in cash. Locked deliveries before the boundary stay cash deliveries.
 */
export const codSwitchPlan = async (sub) => {
    if (sub.paymentMode !== 'cod') throw new CodError('This subscription is already paid online', 'NOT_COD');
    if (sub.source === 'office') throw new CodError('This subscription is managed by your company', 'OFFICE_MANAGED', 403);
    if (!['active', 'paused', 'payment_hold'].includes(sub.status)) throw new CodError('This subscription can no longer be changed');
    if (sub.cancelRequestedAt) throw new CodError('This subscription is ending. Start a new subscription to pay online.', 'ENDING');
    const today = localToday();
    const end = sub.endDate ? new Date(sub.endDate) : null;
    if (!end || end <= addDays(today, 1)) throw new CodError('This subscription has no deliveries left to pay for', 'NOTHING_TO_PAY');

    const [{ orderLockReason }, { deliveriesOn }, { priceDailyOrder }, { holidaySetForZone }] = await Promise.all([
        import('../subscription/subscriptionManage.service.js'), import('../subscription/schedule.js'),
        import('../subscription/pricing.service.js'), import('../platform/holiday.service.js')
    ]);
    const lc = await lockContext();
    const holidays = await holidaySetForZone(sub.zoneId);
    const existing = await DMBDailyOrder.find({ subscriptionId: sub._id, deliveryDate: { $gte: today, $lt: end } }).select('deliveryDate deliverySlot status pricing cod').lean();
    const byKey = new Map(existing.map((o) => [`${storageDateStr(o.deliveryDate)}|${o.deliverySlot}`, o]));
    const pausedUntil = sub.status === 'paused' && sub.pausedUntil ? new Date(sub.pausedUntil) : null;

    // The boundary: the day after the last locked delivery (never before tomorrow).
    let lastLocked = null;
    const days = [];
    for (let d = new Date(today); d < end; d = addDays(d, 1)) {
        const dvs = deliveriesOn(sub, d, { slotDefs: lc.slots, holidays });
        days.push({ date: d, dvs });
        for (const dv of dvs) {
            const o = byKey.get(`${storageDateStr(d)}|${dv.slot}`);
            if ((o && o.status !== 'scheduled') || await orderLockReason({ deliveryDate: d, deliverySlot: dv.slot, vendorId: dv.vendorId }, lc)) lastLocked = d;
        }
    }
    let boundary = addDays(today, 1);
    if (lastLocked && addDays(lastLocked, 1) > boundary) boundary = addDays(lastLocked, 1);
    if (boundary >= end) throw new CodError('All remaining deliveries are already being prepared and are paid in cash', 'NOTHING_TO_PAY');

    const lines = { food: 0, foodVat: 0, delivery: 0, deliveryVat: 0 };
    let amount = 0;
    let deliveries = 0;
    for (const { date, dvs } of days) {
        if (date < boundary) continue;
        if (pausedUntil && date < pausedUntil) continue;
        for (const dv of dvs) {
            const o = byKey.get(`${storageDateStr(date)}|${dv.slot}`);
            if (o && o.status === 'skipped') continue;
            const p = o?.pricing?.totalPrice !== undefined && o.pricing.totalPrice > 0 ? o.pricing : priceDailyOrder(sub, date, dv);
            amount += p.totalPrice;
            lines.food += p.foodCost || 0;
            lines.foodVat += p.foodVatAmount || 0;
            lines.delivery += p.deliveryFee || 0;
            lines.deliveryVat += p.deliveryVatAmount || 0;
            deliveries++;
        }
    }
    let platformFee = 0;
    const fee = r2(sub.codPlatformFee?.amount || 0);
    if (fee > 0 && !sub.codPlatformFee?.collected) {
        const feeOrder = sub.codPlatformFee?.orderId ? await DMBDailyOrder.findById(sub.codPlatformFee.orderId).select('deliveryDate').lean() : null;
        // A fee riding on a locked delivery is collected in cash with it; otherwise it is paid now.
        if (!feeOrder || new Date(feeOrder.deliveryDate) >= boundary) platformFee = fee;
    }
    if (deliveries === 0) throw new CodError('There are no deliveries left to pay for', 'NOTHING_TO_PAY');
    const cashStill = existing.filter((o) => new Date(o.deliveryDate) < boundary && COD_LIVE.includes(o.status) && !o.cod?.collected && (o.cod?.amountDue || 0) > 0)
        .map((o) => ({ date: storageDateStr(o.deliveryDate), slot: o.deliverySlot, amount: r2(o.cod.amountDue) }));
    return {
        boundary: storageDateStr(boundary),
        endDate: storageDateStr(end),
        lastDate: storageDateStr(addDays(end, -1)),
        deliveries,
        amount: r2(amount + platformFee),
        platformFee,
        lines: { food: r2(lines.food), foodVat: r2(lines.foodVat), delivery: r2(lines.delivery), deliveryVat: r2(lines.deliveryVat) },
        cashStill,
        currency: sub.pricing?.currency || platformCurrencySync()
    };
};

const findOwnedSub = async (userId, id) => {
    const mongoose = (await import('mongoose')).default;
    const or = [{ subscriptionId: id }];
    if (mongoose.Types.ObjectId.isValid(String(id))) or.push({ _id: id });
    const sub = await DMBSubscription.findOne({ userId, $or: or });
    if (!sub) throw new CodError('Subscription not found', 'NOT_FOUND', 404);
    return sub;
};

export const previewSwitchToOnline = async ({ userId, subscriptionId }) => codSwitchPlan(await findOwnedSub(userId, subscriptionId));

/** Starts the online payment that turns a COD subscription into a prepaid one (completed by completeCodSwitch). */
export const startSwitchToOnline = async ({ userId, subscriptionId, expectedAmount, provider, returnPath, cancelPath, language }) => {
    const sub = await findOwnedSub(userId, subscriptionId);
    const plan = await codSwitchPlan(sub);
    if (expectedAmount !== undefined && expectedAmount !== null && Math.abs(Number(expectedAmount) - plan.amount) > 0.01) {
        throw new CodError('The amount has changed. Please review it and confirm again.', 'PRICE_CHANGED', 409, { plan });
    }
    const [{ startPayment }, { resolvePaymentContext, resolveProviders }, { PaymentsError }] = await Promise.all([
        import('../../payments/payments.service.js'), import('../../payments/payments.settings.js'), import('../../payments/payments.service.js')
    ]);
    const user = await FoodUser.findById(userId).select('name email phone countryCode').lean();
    // A shop order is charged in the currency of its zone's city — the same rule its price screen uses, never the phone's country.
    const ctx = await resolvePaymentContext({ zoneId: sub.zoneId });
    const available = await resolveProviders({ country: ctx.country, currency: ctx.currency });
    if (!available.length) throw new PaymentsError('No payment method is available for your region right now. Please contact support.', 503, 'NO_PROVIDER');
    if (provider && !available.includes(provider)) throw new PaymentsError('That payment method is not available', 400, 'PROVIDER_NOT_AVAILABLE');
    const { payment } = await startPayment({
        purpose: 'cod_switch',
        ownerType: 'user',
        ownerId: userId,
        amount: plan.amount,
        currency: ctx.currency,
        country: ctx.country,
        provider: provider || available[0],
        description: `DailyMealBox ${sub.subscriptionId}: deliveries ${plan.boundary} – ${plan.lastDate}`,
        customer: { name: sub.companyName || user?.name, email: sub.billingEmail || user?.email, phone: user?.phone },
        language,
        returnPath: returnPath || '/user/profile',
        cancelPath: cancelPath || '/user/profile',
        refs: { subscriptionId: sub.subscriptionId, boundary: plan.boundary },
        metadata: { plan: { ...plan, cashStill: undefined } }
    });
    return { payment, plan };
};

/**
 * The switch payment arrived (payments purpose `cod_switch`; idempotent). Deliveries from the boundary become prepaid —
 * including any that got locked while the payment was pending, because they are paid now. A delivery in that range that
 * was meanwhile paid in cash is credited back to the wallet.
 */
export const completeCodSwitch = async (tx) => {
    const sub = await DMBSubscription.findOne({ subscriptionId: tx.refs?.subscriptionId });
    if (!sub) return { attention: `Subscription ${tx.refs?.subscriptionId} not found for cash-to-online payment ${tx.publicId}; refund it` };
    if (sub.codSwitch?.txId === tx.publicId) return undefined;
    if (sub.paymentMode !== 'cod') return { attention: `Subscription ${sub.subscriptionId} was already switched to online payment; payment ${tx.publicId} is a duplicate — refund it` };
    if (!['active', 'paused', 'payment_hold'].includes(sub.status)) return { attention: `Subscription ${sub.subscriptionId} is "${sub.status}"; refund payment ${tx.publicId}` };
    const plan = tx.metadata?.plan || {};
    const boundary = new Date(`${tx.refs.boundary}T00:00:00.000Z`);
    const today = localToday();
    const wasHeld = sub.status === 'payment_hold';

    // Days before the boundary: an active subscription delivers them as cash deliveries (make sure their orders exist while
    // it is still a cash subscription); a held one was not preparing anything, so they are recorded as not delivered.
    if (!wasHeld && sub.status === 'active') {
        const { materializeDate } = await import('../subscription/orderGeneration.js');
        const lc = await lockContext();
        const { holidaySetForZone } = await import('../platform/holiday.service.js');
        const holidays = await holidaySetForZone(sub.zoneId);
        for (let d = new Date(today); d < boundary; d = addDays(d, 1)) await materializeDate(sub.toObject(), d, { slotDefs: lc.slots, holidays });
    } else if (wasHeld) {
        const { deliveriesOn } = await import('../subscription/schedule.js');
        const lc = await lockContext();
        const { holidaySetForZone } = await import('../platform/holiday.service.js');
        const holidays = await holidaySetForZone(sub.zoneId);
        for (let d = new Date(today); d < boundary; d = addDays(d, 1)) {
            for (const dv of deliveriesOn(sub.toObject(), d, { slotDefs: lc.slots, holidays })) {
                const exists = await DMBDailyOrder.exists({ subscriptionId: sub._id, deliveryDate: d, deliverySlot: dv.slot });
                if (exists) continue;
                try {
                    await DMBDailyOrder.create({
                        orderType: 'subscription', subscriptionId: sub._id, userId: sub.userId, vendorId: dv.vendorId, zoneId: sub.zoneId || null,
                        meals: [], deliveryDate: d, deliverySlot: dv.slot, status: 'skipped', paymentMode: 'cod', cod: { amountDue: 0 },
                        deliveryAddress: dv.address || sub.deliveryAddress, notes: 'Not delivered: payment on hold'
                    });
                } catch (err) {
                    if (err?.code !== 11000) logger.warn(`[cod-switch] placeholder for ${sub.subscriptionId} ${storageDateStr(d)}: ${err.message}`);
                }
            }
        }
    }

    // Deliveries from the boundary on are paid now.
    let credit = 0;
    const range = await DMBDailyOrder.find({ subscriptionId: sub._id, deliveryDate: { $gte: boundary }, paymentMode: 'cod' }).select('cod status').lean();
    for (const o of range) {
        if (o.cod?.collected) {
            credit += o.cod.amountDue || 0;
            continue;
        }
        await DMBDailyOrder.updateOne({ _id: o._id, 'cod.collected': { $ne: true } }, { $set: { paymentMode: 'prepaid', 'cod.amountDue': 0, 'cod.platformFee': 0 } });
    }
    credit = r2(credit);
    const feePaid = r2(plan.platformFee || 0) > 0;
    sub.paymentMode = 'prepaid';
    sub.paymentMethod = tx.provider === 'mock' ? 'cash' : tx.provider;
    const { fromMinor } = await import('../../payments/payments.locale.js');
    sub.codSwitch = {
        txId: tx.publicId, at: new Date(), boundary, amount: r2(fromMinor(tx.amountMinor, tx.currency)),
        deliveries: plan.deliveries || 0, lines: plan.lines || {}, platformFee: r2(plan.platformFee || 0)
    };
    if (feePaid) {
        sub.codPlatformFee.collected = true;
        if (sub.codPlatformFee.orderId) {
            const feeOrder = await DMBDailyOrder.findById(sub.codPlatformFee.orderId).select('deliveryDate').lean();
            if (feeOrder && new Date(feeOrder.deliveryDate) >= boundary) sub.codPlatformFee.orderId = null;
        }
    }
    if (wasHeld) sub.status = 'active';
    sub.paymentHold = { reason: null, at: null, graceUntil: null };
    await sub.save();
    if (credit > 0) {
        try {
            const { refundWalletBalance } = await import('../../food/user/services/userWallet.service.js');
            await refundWalletBalance(sub.userId, credit, `Paid twice (cash and online) for ${sub.subscriptionId}`, { subscriptionId: sub._id });
        } catch (err) {
            logger.error(`[cod-switch] wallet credit ${credit} for ${sub.subscriptionId} failed: ${err.message}`);
            return { attention: `Credit ${credit} to the wallet of the customer of ${sub.subscriptionId} (paid twice)` };
        }
    }
    if (sub.status === 'active') {
        try {
            const { generateForSubscription } = await import('../subscription/orderGeneration.js');
            await generateForSubscription(sub.toObject());
        } catch (err) {
            logger.warn(`[cod-switch] order generation for ${sub.subscriptionId} failed: ${err.message}`);
        }
    }
    await notify({
        to: 'customer', id: sub.userId, event: 'cod_switched',
        title: msg('You now pay online'),
        body: msg('Deliveries from {{date}} are paid. Nothing to pay at the door for them.', { date: storageDateStr(boundary) }),
        link: '/user/profile', data: { subscriptionId: sub.subscriptionId }
    }).catch(() => {});
    logger.info(`[cod-switch] ${sub.subscriptionId} prepaid from ${storageDateStr(boundary)} (${tx.publicId})`);
    return undefined;
};

// ─── Jobs ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Hourly: COD switched off for a city (or subscriptions excluded) → each COD subscription there gets 7 days of grace
 * (deliveries continue, the customer is asked to choose online payment), then goes on hold. Switched back on → grace
 * cleared, city holds lifted.
 */
export const runCodCityGuard = async (now = new Date()) => {
    const subs = await DMBSubscription.find({ paymentMode: 'cod', status: { $in: ['active', 'paused', 'payment_hold'] } })
        .select('_id userId zoneId status subscriptionId paymentHold').lean();
    const open = new Map();
    const isOpen = async (zoneId) => {
        const key = String(zoneId || '');
        if (!open.has(key)) open.set(key, await codOpenFor(zoneId));
        return open.get(key);
    };
    const out = { graceStarted: 0, held: 0, graceCleared: 0, released: 0 };
    for (const sub of subs) {
        const zoneOpen = await isOpen(sub.zoneId);
        if (sub.status === 'payment_hold') {
            if (zoneOpen && sub.paymentHold?.reason === 'cod_disabled') {
                const user = await FoodUser.findById(sub.userId).select('badDebt').lean();
                if (!user?.badDebt?.codBlocked && await releaseHold(sub._id)) out.released++;
            }
            continue;
        }
        if (zoneOpen) {
            if (sub.paymentHold?.graceUntil) {
                await DMBSubscription.updateOne({ _id: sub._id }, { $set: { 'paymentHold.graceUntil': null } });
                out.graceCleared++;
            }
            continue;
        }
        if (!sub.paymentHold?.graceUntil) {
            const graceUntil = new Date(now.getTime() + GRACE_DAYS * 86_400_000);
            const res = await DMBSubscription.updateOne({ _id: sub._id, 'paymentHold.graceUntil': null }, { $set: { 'paymentHold.graceUntil': graceUntil } });
            if (res.modifiedCount) {
                out.graceStarted++;
                await notify({
                    to: 'customer', id: sub.userId, event: 'cod_ending',
                    title: msg('Choose how to pay'),
                    body: msg('Cash on delivery is ending in your area. Switch to online payment by {{date}} to keep your meals coming.', { date: storageDateStr(graceUntil) }),
                    link: '/user/profile', data: { subscriptionId: sub.subscriptionId },
                    email: { subjectKey: 'Choose how to pay for your meals', bodyKey: 'Cash on delivery is ending in your area. Open your subscription in the app and switch to online payment by {{date}} to keep your meals coming.', vars: { date: storageDateStr(graceUntil) } }
                }).catch(() => {});
            }
        } else if (new Date(sub.paymentHold.graceUntil) <= now) {
            if (await holdSubscription(sub._id, 'cod_disabled')) out.held++;
        }
    }
    return out;
};

const AUTO_RENEW_CYCLES = ['weekly', 'fortnightly', 'monthly'];

/**
 * Daily: a COD subscription repeats — two days before its period ends, the next period is created with the same plan and
 * starts right after it (nothing to pay upfront). If that is not possible (plan or maker gone, cash no longer allowed)
 * the customer is told once to renew from the app.
 */
export const renewCodSubscriptions = async (now = new Date()) => {
    const today = localToday(now);
    const subs = await DMBSubscription.find({
        paymentMode: 'cod', status: 'active', autoRenew: true, cancelRequestedAt: null,
        renewedBySubscriptionId: null, replacedBySubscriptionId: null, source: { $ne: 'office' },
        $or: [{ billingCycle: { $in: AUTO_RENEW_CYCLES } }, { billingCycle: null, duration: { $in: AUTO_RENEW_CYCLES } }],
        endDate: { $gt: today, $lte: addDays(today, 2) }
    }).select('_id userId subscriptionId endDate codRenewalNoticeAt').lean();
    const out = { renewed: 0, failed: 0 };
    for (const sub of subs) {
        try {
            const { createChangeSubscription } = await import('../subscription/subscriptionCheckout.service.js');
            const { activateSubscription } = await import('../subscription/subscription.service.js');
            const { subscription } = await createChangeSubscription({ userId: sub.userId, subscriptionId: sub.subscriptionId, type: 'renew', paymentMode: 'cod' });
            await activateSubscription(subscription.subscriptionId);
            out.renewed++;
            await notify({
                to: 'customer', id: sub.userId, event: 'cod_renewed',
                title: msg('Your meals continue'),
                body: msg('Your subscription renewed for the next period. You keep paying at the door for each delivery.'),
                link: '/user/calendar', data: { subscriptionId: subscription.subscriptionId }
            }).catch(() => {});
        } catch (err) {
            out.failed++;
            logger.warn(`[cod-renew] ${sub.subscriptionId}: ${err.message}`);
            if (!sub.codRenewalNoticeAt) {
                await DMBSubscription.updateOne({ _id: sub._id }, { $set: { codRenewalNoticeAt: now } });
                await notify({
                    to: 'customer', id: sub.userId, event: 'renewal_reminder',
                    title: msg('Your subscription ends on {{date}}', { date: storageDateStr(addDays(new Date(sub.endDate), -1)) }),
                    body: msg('We could not renew it automatically. Open the app to renew and keep your meals coming.'),
                    link: '/user/profile', data: { subscriptionId: sub.subscriptionId }
                }).catch(() => {});
            }
        }
    }
    return out;
};

/** Picked up and on the way: remind each cash customer of the amount to have ready (PRD: at "out for delivery"). */
export const remindCashOnTheWay = async (orderIds = []) => {
    if (!orderIds.length) return 0;
    const orders = await DMBDailyOrder.find({ _id: { $in: orderIds }, paymentMode: 'cod', 'cod.collected': { $ne: true }, 'cod.amountDue': { $gt: 0 }, status: 'out_for_delivery' })
        .select('userId orderId cod pricing.currency').lean();
    for (const o of orders) {
        await notify({
            to: 'customer', id: o.userId, event: 'cod_on_the_way',
            title: msg('Your meal is on the way'),
            body: msg('Please have {{amount}} {{currency}} ready in cash for the driver.', { amount: r2(o.cod.amountDue).toFixed(2), currency: o.pricing?.currency || platformCurrencySync() }),
            link: '/user/home', data: { orderId: String(o._id) }
        }).catch(() => {});
    }
    return orders.length;
};

// ─── Customer views ─────────────────────────────────────────────────────────────────────────────────────

/** Delivered cash deliveries of a subscription (each has its own receipt). */
export const codReceipts = async ({ userId, subscriptionId }) => {
    const sub = await findOwnedSub(userId, subscriptionId);
    const orders = await DMBDailyOrder.find({ subscriptionId: sub._id, 'cod.collected': true })
        .sort({ deliveryDate: -1 }).select('orderId deliveryDate deliverySlot cod pricing.currency').lean();
    return orders.map((o) => ({
        _id: o._id, orderId: o.orderId, receiptNumber: `RCPT-${o.orderId}`, date: storageDateStr(o.deliveryDate), slot: o.deliverySlot,
        amount: r2(o.cod.amountDue), currency: o.pricing?.currency || platformCurrencySync(), paidAt: o.cod.collectedAt
    }));
};
