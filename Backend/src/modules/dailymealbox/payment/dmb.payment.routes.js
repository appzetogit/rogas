import express from 'express';
import { cleanInstructions } from '../mealplan/specialInstructions.js';
import { authMiddleware } from '../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../core/roles/role.middleware.js';
import { FoodUser } from '../../../core/users/user.model.js';
import { DMBSubscription } from '../subscription/subscription.model.js';
import { VendorSubscriptionPlan } from '../subscription/vendorSubscriptionPlan.model.js';
import { daysCountFor } from '../subscription/vendorPlans.service.js';
import { platformFee as currentPlatformFee } from '../platform/fees.service.js';
import { DMBMealPlan } from '../mealplan/mealPlan.model.js';
import { logger } from '../../../utils/logger.js';
import { startPayment, PaymentsError } from '../../payments/payments.service.js';
import { resolvePaymentContext, resolveProviders } from '../../payments/payments.settings.js';

const router = express.Router();

const round2 = (n) => Math.round(Number(n) * 100) / 100;

/**
 * The total is calculated in the customer's browser, so the server refuses anything below what the order itself
 * costs (VAT can only add to it). Without this a customer could edit the request and pay a fraction of the price.
 * The food price is the vendor's own DMBMealPlan.pricePerDay (Menu Management) — never admin-set; the platform fee
 * comes from Fee Management. Delivery is left out: a zone fee can be lower and a slot already paid for costs nothing.
 */
export const assertPriceFloor = async ({ subscriptionPlanId, slots, pricing, meals }) => {
    if (!subscriptionPlanId) {
        logger.warn('Subscription checkout without subscriptionPlanId: price floor not verified');
        return;
    }
    const plan = await VendorSubscriptionPlan.findById(subscriptionPlanId).lean();
    if (!plan || plan.status !== 'active') throw new Error('This subscription plan is no longer available');
    const days = daysCountFor(plan.duration, plan.deliveryDays, plan.deliveryDaysList);
    const mealDocs = await DMBMealPlan.find({ _id: { $in: (meals || []).map((m) => m.mealPlanId) } }).select('pricePerDay').lean();
    const priceById = Object.fromEntries(mealDocs.map((d) => [String(d._id), d.pricePerDay]));
    const foodPerDay = (meals || []).reduce((sum, m) => sum + (priceById[String(m.mealPlanId)] || 0) * (Number(m.quantity) || 1), 0);
    // The vendor's own plan discount lowers the food part, so the floor must allow for it.
    const planFactor = 1 - Math.max(0, Math.min(50, Number(plan.discountPercent) || 0)) / 100;
    const floor = round2(foodPerDay * days * slots * planFactor + (await currentPlatformFee()));
    const total = Number(pricing.totalPrice !== undefined ? pricing.totalPrice : pricing.totalPerWeek);
    if (!Number.isFinite(total) || total + 0.01 < floor) {
        throw new Error('The price has changed. Please reload the plan and try again.');
    }
};

/** Starts the provider payment for a pending subscription and shapes the response the checkout screen reads. */
export const startSubscriptionPayment = async ({ userId, subscription, amount, zoneId, provider, returnPath, cancelPath, language, description }) => {
    const user = await FoodUser.findById(userId).select('name email phone countryCode').lean();
    // A shop order is charged in the currency of its zone's city — the same rule its price screen uses, never the phone's country.
    const ctx = await resolvePaymentContext({ zoneId });
    const available = await resolveProviders({ country: ctx.country, currency: ctx.currency });
    if (!available.length) throw new PaymentsError('No payment method is available for your region right now. Please contact support.', 503, 'NO_PROVIDER');
    if (provider && !available.includes(provider)) throw new PaymentsError('That payment method is not available', 400, 'PROVIDER_NOT_AVAILABLE');
    const chosen = provider || available[0];
    const { payment } = await startPayment({
        purpose: 'subscription',
        ownerType: 'user',
        ownerId: userId,
        amount,
        currency: ctx.currency,
        country: ctx.country,
        provider: chosen,
        description: description || `DailyMealBox subscription ${subscription.subscriptionId}`,
        customer: { name: subscription.companyName || user?.name, email: subscription.billingEmail || user?.email, phone: user?.phone },
        language,
        returnPath: returnPath || '/user/orders',
        cancelPath: cancelPath || '/user/plans',
        refs: { subscriptionId: subscription.subscriptionId },
        metadata: { vendorId: String(subscription.vendorId), zoneId: zoneId ? String(zoneId) : '' }
    });
    const body = {
        success: true,
        payment,
        subscription: { subscriptionId: subscription.subscriptionId, _id: subscription._id, status: subscription.status }
    };
    return { body, provider: chosen };
};

const quoteInputFrom = (b) => ({
    subscriptionPlanId: b.subscriptionPlanId,
    vendorId: b.vendorId,
    zoneId: b.zoneId,
    startDate: b.startDate,
    subscriptionType: b.subscriptionType,
    meals: b.meals || (b.mealPlanId ? [{ mealPlanId: b.mealPlanId, quantity: 1 }] : []),
    deliverySlots: b.deliverySlots?.length ? b.deliverySlots : (b.deliverySlot ? [b.deliverySlot] : []),
    deliveryDays: b.deliveryDays,
    deliveryDaysList: b.deliveryDaysList,
    daySlots: b.daySlots,
    familyBox: b.familyBox,
    rotation: b.rotation,
    couponCode: b.couponCode ? String(b.couponCode).slice(0, 40) : undefined
});

/** A cash-on-delivery subscription needs no payment: activate it now (vendor told, today's/tomorrow's orders created). */
const activateCod = async (subscription) => {
    const { activateSubscription } = await import('../subscription/subscription.service.js');
    try {
        return await activateSubscription(subscription.subscriptionId);
    } catch (err) {
        // Activation itself is the status change; a failure after it (a notification, say) must not undo the subscription.
        const fresh = await DMBSubscription.findById(subscription._id).lean();
        if (fresh?.status === 'active') {
            logger.warn(`Cash-on-delivery activation of ${fresh.subscriptionId} finished with an error: ${err.message}`);
            return fresh;
        }
        throw err;
    }
};

const sendQuoteError = (res, err) => {
    const status = err.statusCode || 400;
    return res.status(status).json({ success: false, code: err.code, message: err.message, details: err.details, quote: err.quote });
};

/**
 * POST /api/v1/dmb/payments/quote — the authoritative price of a subscription before checkout (no side effects).
 * Body: same as create-order (subscriptionPlanId, vendorId, zoneId, meals, deliverySlots, deliveryDays, deliveryDaysList,
 *       daySlots, startDate, familyBox, rotation, subscriptionType).
 */
router.post('/quote', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const { quoteSubscription } = await import('../subscription/pricing.service.js');
        const userId = req.user?.userId || req.user?._id;
        const quote = await quoteSubscription(quoteInputFrom(req.body || {}), { userId });
        // "Pay per delivery" (cash on delivery): whether this customer may choose it, and what each delivery costs.
        const { codOffer } = await import('../cod/cod.service.js');
        quote.cashOnDelivery = await codOffer({ userId, quote });
        // Reward points the customer could spend on this total (online payment only).
        const { offerForUser } = await import('../loyalty/loyalty.service.js');
        quote.loyalty = await offerForUser(userId, quote.totals.total).catch(() => null);
        res.json({ success: true, quote });
    } catch (err) {
        sendQuoteError(res, err);
    }
});

/**
 * POST /api/v1/dmb/payments/create-order
 * Step 1: create the pending subscription at the server's quoted price and start a payment with the provider chosen for
 * the customer's country. Body: quote fields + { deliveryAddress | addressId, dayAddresses?, expectedTotal (the total the
 * customer saw), invoiceType, companyNip, companyName, billingEmail, provider?, returnPath?, cancelPath?, language?,
 * redeemPoints? (reward points to spend; online payment only — the provider is charged the total minus their value) }.
 * The subscription is activated by the payment webhook.
 */
router.post('/create-order', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    let subscription = null;
    let heldPointsRef = null;
    let heldCouponRef = null;
    const userId = req.user?.userId || req.user?._id;
    try {
        const b = req.body || {};
        if (!b.subscriptionPlanId) {
            return res.status(400).json({ success: false, code: 'PLAN_REQUIRED', message: 'Choose a subscription plan' });
        }
        const { createPendingSubscription } = await import('../subscription/subscriptionCheckout.service.js');
        const expected = b.expectedTotal ?? b.pricing?.totalPrice;
        const paymentMode = b.paymentMode === 'cod' ? 'cod' : 'prepaid';
        const created = await createPendingSubscription({
            userId,
            input: quoteInputFrom(b),
            deliveryAddress: b.addressId || b.deliveryAddress,
            dayAddresses: b.dayAddresses,
            expectedTotal: expected,
            paymentMethod: b.provider === 'mock' ? 'cash' : (b.provider || undefined),
            paymentMode,
            invoice: { invoiceType: b.invoiceType || 'receipt', companyNip: b.companyNip, companyName: b.companyName, billingEmail: b.billingEmail },
            extra: { specialInstructions: cleanInstructions(b.specialInstructions) }
        });
        subscription = created.subscription;

        // Coupon (ACM-19): one use is held for this order now, kept when it is paid, given back if the payment fails.
        const coupons = await import('../coupons/coupon.service.js');
        if (created.quote.coupon?.valid) {
            await coupons.reserveCoupon({ coupon: created.quote.coupon, kind: 'customer', ownerId: userId, refType: 'subscription', refId: subscription.subscriptionId, currency: created.quote.currency });
            heldCouponRef = subscription.subscriptionId;
        }

        // Pay per delivery: nothing to charge now — the subscription is active at once (PRD §8.6).
        if (paymentMode === 'cod') {
            const active = await activateCod(subscription);
            if (heldCouponRef) await coupons.confirmCoupon({ refType: 'subscription', refId: heldCouponRef }).catch(() => {});
            subscription = null; // activated: never delete it below
            logger.info(`DMB cash-on-delivery subscription ${active.subscriptionId} created, ${created.cod.deliveryCount} deliveries, ${created.cod.total} in cash`);
            return res.status(201).json({ success: true, cod: true, subscription: { subscriptionId: active.subscriptionId, _id: active._id, status: active.status }, quote: created.quote });
        }

        // Reward points: taken from the balance now, given back if this payment fails or expires.
        const { planRedemption, holdRedemption } = await import('../loyalty/loyalty.service.js');
        const redemption = await planRedemption({ userId, total: created.quote.totals.total, requestedPoints: b.redeemPoints });
        if (redemption) {
            await holdRedemption({
                userId, points: redemption.points, amount: redemption.amount, currency: created.quote.currency,
                kind: 'subscription', refId: subscription.subscriptionId, label: subscription.subscriptionId
            });
            heldPointsRef = subscription.subscriptionId;
            await subscription.updateOne({ loyaltyRedemption: { points: redemption.points, amount: redemption.amount } });
        }
        const payable = redemption ? redemption.payable : created.quote.totals.total;

        const { body, provider } = await startSubscriptionPayment({
            userId, subscription, amount: payable, zoneId: created.quote.zoneId,
            provider: b.provider, returnPath: b.returnPath, cancelPath: b.cancelPath, language: b.language
        });
        if (subscription.paymentMethod !== provider) await subscription.updateOne({ paymentMethod: provider === 'mock' ? 'cash' : provider });
        logger.info(`DMB payment started: ${body.payment.transactionId} (${provider}) for subscription ${subscription.subscriptionId}, total ${created.quote.totals.total}${redemption ? `, ${redemption.points} points (-${redemption.amount}), paying ${payable}` : ''}`);
        body.quote = created.quote;
        body.loyalty = redemption;
        return res.status(201).json(body);
    } catch (err) {
        // Nothing was paid, so do not leave a half-made subscription (or points / a coupon use taken for it) behind.
        if (heldCouponRef && subscription) {
            const { releaseCoupon } = await import('../coupons/coupon.service.js');
            await releaseCoupon({ refType: 'subscription', refId: heldCouponRef, note: 'Payment could not be started' }).catch(() => {});
        }
        if (heldPointsRef) {
            const { releaseRedemption } = await import('../loyalty/loyalty.service.js');
            await releaseRedemption({ kind: 'subscription', refId: heldPointsRef, note: 'Payment could not be started' }).catch(() => {});
        }
        if (subscription) {
            await DMBSubscription.deleteOne({ _id: subscription._id, status: 'pending_payment' }).catch(() => {});
        }
        logger.error(`DMB create-order error: ${err.message}`);
        if (err instanceof PaymentsError) return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
        return sendQuoteError(res, err);
    }
});

/** POST /api/v1/dmb/payments/change/preview — Gap S: what an upgrade / downgrade / vendor switch / extra slot would do. */
router.post('/change/preview', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    try {
        const { previewChange } = await import('../subscription/subscriptionCheckout.service.js');
        const userId = req.user?.userId || req.user?._id;
        const preview = await previewChange({ userId, subscriptionId: req.body?.subscriptionId, type: req.body?.type, input: req.body?.input || {} });
        delete preview.quoteInput;
        const { codOffer } = await import('../cod/cod.service.js');
        preview.quote.cashOnDelivery = await codOffer({ userId, quote: preview.quote });
        res.json({ success: true, preview });
    } catch (err) {
        sendQuoteError(res, err);
    }
});

/** POST /api/v1/dmb/payments/change — creates the replacement subscription and starts its payment. */
router.post('/change', authMiddleware, requireRoles('USER', 'EMPLOYEE'), async (req, res) => {
    let subscription = null;
    const userId = req.user?.userId || req.user?._id;
    try {
        const b = req.body || {};
        const { createChangeSubscription } = await import('../subscription/subscriptionCheckout.service.js');
        const paymentMode = b.paymentMode === 'cod' ? 'cod' : 'prepaid';
        const created = await createChangeSubscription({ userId, subscriptionId: b.subscriptionId, type: b.type, input: b.input || {}, expectedTotal: b.expectedTotal, paymentMode });
        subscription = created.subscription;
        if (paymentMode === 'cod') {
            // Paid per delivery in cash: the change applies right away (the old subscription is shortened on activation).
            const active = await activateCod(subscription);
            subscription = null;
            return res.status(201).json({
                success: true, cod: true,
                subscription: { subscriptionId: active.subscriptionId, _id: active._id, status: active.status },
                quote: created.quote,
                preview: { changeType: created.preview.changeType, effectiveDate: created.preview.effectiveDate, credit: created.preview.credit }
            });
        }
        const { body } = await startSubscriptionPayment({
            userId, subscription, amount: created.quote.totals.total, zoneId: created.quote.zoneId,
            provider: b.provider, returnPath: b.returnPath, cancelPath: b.cancelPath || '/user/profile', language: b.language,
            description: `DailyMealBox ${created.preview.changeType.replace('_', ' ')} ${subscription.subscriptionId}`
        });
        body.quote = created.quote;
        body.preview = { changeType: created.preview.changeType, effectiveDate: created.preview.effectiveDate, credit: created.preview.credit };
        return res.status(201).json(body);
    } catch (err) {
        if (subscription) await DMBSubscription.deleteOne({ _id: subscription._id, status: 'pending_payment' }).catch(() => {});
        logger.error(`DMB change error: ${err.message}`);
        if (err instanceof PaymentsError) return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
        return sendQuoteError(res, err);
    }
});

export default router;
