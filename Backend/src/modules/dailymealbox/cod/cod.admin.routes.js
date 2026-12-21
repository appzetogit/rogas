import express from 'express';
import mongoose from 'mongoose';
import { requirePermission } from '../../../middleware/rbac.middleware.js';
import { requireAdminRoles, audit } from '../admin/amendment.admin.routes.js';
import { DMBSubscription } from '../subscription/subscription.model.js';
import { DMBDailyOrder } from '../subscription/dmb.dailyOrder.model.js';
import { listDriverCash, driverCashSummary, recordDeposit, netCashAgainstEarnings, recordAdjustment, driverCashBalance } from './codCash.service.js';
import { r2, COD_LIVE } from './cod.service.js';
import { localToday, addDays, storageDateStr } from '../../../utils/platformTime.js';
import { platformCurrencySync } from '../../payments/payments.settings.js';

/**
 * Cash on delivery — admin (mounted at /api/v1/food/admin/dmb, admin auth applied). The Accountant reconciles driver cash
 * (deposits at the hub / by bank transfer, netting against earnings); Super Admin may correct a ledger with a note.
 * The COD switches themselves are ACM-189 in Admin controls.
 */
const router = express.Router();

const send = (fn) => async (req, res) => {
    try {
        const data = await fn(req, res);
        if (!res.headersSent) res.json({ success: true, ...data });
    } catch (err) {
        res.status(err.statusCode || 400).json({ success: false, code: err.code, message: err.message, details: err.details });
    }
};

const validDriver = (id) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw Object.assign(new Error('Driver not found'), { statusCode: 404 });
    return String(id);
};
const by = (req) => ({ role: req.adminProfile?.adminRole || 'ADMIN', id: req.adminProfile?._id || req.user?.userId || null, email: req.adminProfile?.email || '' });

/** The day at a glance: cash due and collected today, cash held by drivers, subscriptions on cash / on hold. */
router.get('/cod/overview', requirePermission('financialManagement', 'view'), send(async () => {
    const today = localToday();
    const tomorrow = addDays(today, 1);
    const [dueToday, collectedToday, subs, drivers, recent] = await Promise.all([
        DMBDailyOrder.aggregate([
            { $match: { paymentMode: 'cod', deliveryDate: { $gte: today, $lt: tomorrow }, status: { $in: COD_LIVE }, 'cod.collected': { $ne: true } } },
            { $group: { _id: null, amount: { $sum: '$cod.amountDue' }, count: { $sum: 1 } } }
        ]),
        DMBDailyOrder.aggregate([
            { $match: { 'cod.collected': true, deliveryDate: { $gte: today, $lt: tomorrow } } },
            { $group: { _id: null, amount: { $sum: '$cod.amountDue' }, count: { $sum: 1 } } }
        ]),
        DMBSubscription.aggregate([
            { $match: { paymentMode: 'cod', status: { $in: ['active', 'paused', 'payment_hold'] } } },
            { $group: { _id: '$status', count: { $sum: 1 }, inGrace: { $sum: { $cond: [{ $ne: ['$paymentHold.graceUntil', null] }, 1, 0] } } } }
        ]),
        listDriverCash(),
        DMBDailyOrder.find({ 'cod.collected': true }).sort({ 'cod.collectedAt': -1 }).limit(30)
            .select('orderId deliveryDate deliverySlot cod pricing.currency dispatch.deliveryPartnerId')
            .populate('dispatch.deliveryPartnerId', 'name').lean()
    ]);
    const byStatus = Object.fromEntries(subs.map((s) => [s._id, s]));
    return {
        today: storageDateStr(today),
        dueToday: { amount: r2(dueToday[0]?.amount || 0), deliveries: dueToday[0]?.count || 0 },
        collectedToday: { amount: r2(collectedToday[0]?.amount || 0), deliveries: collectedToday[0]?.count || 0 },
        subscriptions: {
            active: (byStatus.active?.count || 0) + (byStatus.paused?.count || 0),
            onHold: byStatus.payment_hold?.count || 0,
            inGrace: (byStatus.active?.inGrace || 0) + (byStatus.paused?.inGrace || 0)
        },
        driverCash: { total: r2(drivers.drivers.reduce((s, d) => s + d.balance, 0)), atLimit: drivers.drivers.filter((d) => d.atLimit).length, limit: drivers.limit },
        recentCollections: recent.map((o) => ({
            _id: o._id, orderId: o.orderId, date: storageDateStr(o.deliveryDate), slot: o.deliverySlot, amount: r2(o.cod.amountDue),
            currency: o.pricing?.currency || platformCurrencySync(), collectedAt: o.cod.collectedAt, driver: o.dispatch?.deliveryPartnerId?.name || ''
        }))
    };
}));

router.get('/cod/drivers', requirePermission('financialManagement', 'view'), send(async () => listDriverCash()));

router.get('/cod/drivers/:id/ledger', requirePermission('financialManagement', 'view'), send(async (req) => driverCashSummary(validDriver(req.params.id), { limit: 200 })));

/** Cash handed in at the hub or paid by bank transfer, recorded by the Accountant. */
router.post('/cod/drivers/:id/deposit', requirePermission('financialManagement', 'edit'), requireAdminRoles('ACCOUNTANT'), send(async (req) => {
    const driverId = validDriver(req.params.id);
    const before = await driverCashBalance(driverId);
    const { balance } = await recordDeposit({ driverId, amount: req.body?.amount, method: req.body?.method, note: req.body?.note, by: by(req) });
    await audit(req, 'cod.cash.deposit', 'FoodDeliveryPartner', driverId, { balance: before }, { balance, amount: r2(req.body?.amount), method: req.body?.method }, req.body?.note || '');
    return { balance };
}));

/** Settle the cash a driver holds from their withdrawable earnings now (also happens automatically at each withdrawal). */
router.post('/cod/drivers/:id/net', requirePermission('financialManagement', 'edit'), requireAdminRoles('ACCOUNTANT'), send(async (req) => {
    const driverId = validDriver(req.params.id);
    const result = await netCashAgainstEarnings({ driverId, by: by(req) });
    if (result.netted > 0) await audit(req, 'cod.cash.net', 'FoodDeliveryPartner', driverId, null, result);
    return result;
}));

/** Super Admin correction (e.g. a collection that failed to record), always with a note. */
router.post('/cod/drivers/:id/adjust', requirePermission('financialManagement', 'edit'), requireAdminRoles(), send(async (req) => {
    const driverId = validDriver(req.params.id);
    const before = await driverCashBalance(driverId);
    await recordAdjustment({ driverId, amount: req.body?.amount, note: req.body?.note, by: by(req) });
    const balance = await driverCashBalance(driverId);
    await audit(req, 'cod.cash.adjust', 'FoodDeliveryPartner', driverId, { balance: before }, { balance, amount: r2(req.body?.amount) }, req.body?.note || '');
    return { balance };
}));

/** Cash subscriptions, optionally only those on hold or in the city switch-off grace period. */
router.get('/cod/subscriptions', requirePermission('financialManagement', 'view'), send(async (req) => {
    const filter = { paymentMode: 'cod', status: { $in: ['active', 'paused', 'payment_hold'] } };
    if (req.query.state === 'hold') filter.status = 'payment_hold';
    if (req.query.state === 'grace') filter['paymentHold.graceUntil'] = { $ne: null };
    const subs = await DMBSubscription.find(filter).sort({ updatedAt: -1 }).limit(200)
        .select('subscriptionId status startDate endDate paymentHold codPlatformFee userId vendorId')
        .populate('userId', 'name phone').populate('vendorId', 'restaurantName').lean();
    return {
        subscriptions: subs.map((s) => ({
            _id: s._id, subscriptionId: s.subscriptionId, status: s.status, startDate: s.startDate, endDate: s.endDate,
            holdReason: s.paymentHold?.reason || null, graceUntil: s.paymentHold?.graceUntil || null,
            customer: s.userId?.name || '', phoneTail: String(s.userId?.phone || '').slice(-3), vendor: s.vendorId?.restaurantName || '',
            platformFee: r2(s.codPlatformFee?.amount || 0), platformFeeCollected: Boolean(s.codPlatformFee?.collected)
        }))
    };
}));

export default router;
