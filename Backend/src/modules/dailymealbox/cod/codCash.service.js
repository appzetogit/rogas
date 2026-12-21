import mongoose from 'mongoose';
import { DMBCashLedger } from './cashLedger.model.js';
import { r2, CodError } from './cod.service.js';
import { DMBSubscription } from '../subscription/subscription.model.js';
import { raiseAdminAlert } from '../platform/platformConfig.service.js';
import { notify } from '../notifications/notify.js';
import { msg } from '../../i18n/i18n.service.js';
import { storageDateStr } from '../../../utils/platformTime.js';
import { logger } from '../../../utils/logger.js';
import { platformCurrencySync } from '../../payments/payments.settings.js';

/**
 * The cash drivers hold from cash-on-delivery subscriptions (PRD §8.6, driver side and settlement):
 *   - collection: one ledger row per delivered COD order (exactly once), then the cash-limit check (80% warning; at 100%
 *     the dispatch planner stops giving the driver cash stops, see cashHeadroom / enforceCashHeadroom);
 *   - settlement: netting against earnings at payout (payout = earnings − cash held) and deposits (hub / bank transfer
 *     recorded by the Accountant, or paid online by the driver);
 *   - corrections: Super Admin adjustments with a note.
 * The limit is the admin's Delivery Cash Limit (0 = no limit).
 */

const oid = (v) => new mongoose.Types.ObjectId(String(v));

export const driverCashBalance = async (driverId) => {
    const [row] = await DMBCashLedger.aggregate([{ $match: { driverId: oid(driverId) } }, { $group: { _id: null, total: { $sum: '$amount' } } }]);
    return r2(row?.total || 0);
};

export const driverCashBalances = async (driverIds) => {
    const rows = await DMBCashLedger.aggregate([
        { $match: { driverId: { $in: driverIds.map(oid) } } },
        { $group: { _id: '$driverId', total: { $sum: '$amount' } } }
    ]);
    return new Map(rows.map((r) => [String(r._id), r2(r.total)]));
};

export const cashLimitSetting = async () => {
    const { FoodDeliveryCashLimit } = await import('../../food/admin/models/deliveryCashLimit.model.js');
    const doc = await FoodDeliveryCashLimit.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    return Number(doc?.deliveryCashLimit) || 0;
};

/** 80% → warning to the driver; 100% → the driver and the city's admins are told to deposit (no new cash stops). */
export const checkCashLimit = async (driverId) => {
    const limit = await cashLimitSetting();
    if (!limit) return { limit: 0 };
    const balance = await driverCashBalance(driverId);
    const pct = balance / limit;
    const vars = { balance: balance.toFixed(2), limit: limit.toFixed(2) };
    if (pct >= 1) {
        await notify({
            to: 'driver', id: driverId, event: 'cash_limit_reached',
            title: msg('Cash limit reached'),
            body: msg('You hold {{balance}} in cash (limit {{limit}}). Deposit cash to continue receiving cash orders.', vars),
            link: '/food/delivery/pocket'
        }).catch(() => {});
        const { FoodDeliveryPartner } = await import('../../food/delivery/models/deliveryPartner.model.js');
        const d = await FoodDeliveryPartner.findById(driverId).select('name').lean();
        await raiseAdminAlert({
            type: 'driver_cash_limit', severity: 'warning',
            title: `Driver at cash limit: ${d?.name || 'driver'}`,
            message: `Holds ${vars.balance} in cash (limit ${vars.limit}). No new cash deliveries are assigned until they deposit.`,
            entityType: 'FoodDeliveryPartner', entityId: driverId, link: '/admin/food/dmb/cod', dedupeKey: `cash_limit:${driverId}:${storageDateStr(new Date())}`
        }).catch(() => {});
    } else if (pct >= 0.8) {
        await notify({
            to: 'driver', id: driverId, event: 'cash_limit_warning',
            title: msg('Cash almost at your limit'),
            body: msg('You hold {{balance}} in cash (limit {{limit}}). Deposit cash soon to keep receiving cash orders.', vars),
            link: '/food/delivery/pocket'
        }).catch(() => {});
    }
    return { limit, balance, pct };
};

/** The driver confirmed a COD delivery with "Cash collected": record the cash once, mark the platform fee paid, check the limit. */
export const recordCashCollected = async ({ order, driverId, amount }) => {
    try {
        await DMBCashLedger.create({
            driverId, type: 'collected', amount: r2(amount), currency: order.pricing?.currency || platformCurrencySync(), orderId: order._id,
            key: `collect:${order._id}`, method: 'cash', recordedBy: { role: 'DELIVERY_PARTNER', id: driverId }
        });
    } catch (err) {
        if (err?.code !== 11000) {
            logger.error(`[cod] cash ledger write failed for order ${order._id}: ${err.message}`);
            await raiseAdminAlert({
                type: 'cod_ledger_error', severity: 'critical',
                title: `Cash collection not recorded (${order.orderId || order._id})`,
                message: `The driver confirmed ${r2(amount).toFixed(2)} in cash but the cash ledger could not be written: ${err.message}. Record it as an adjustment.`,
                entityType: 'DMBDailyOrder', entityId: order._id, link: '/admin/food/dmb/cod'
            }).catch(() => {});
            return;
        }
    }
    if ((order.cod?.platformFee || 0) > 0 && order.subscriptionId) {
        await DMBSubscription.updateOne({ _id: order.subscriptionId, 'codPlatformFee.orderId': order._id }, { $set: { 'codPlatformFee.collected': true } });
    }
    await checkCashLimit(driverId).catch((err) => logger.warn(`[cod] cash limit check failed: ${err.message}`));
};

// ─── Dispatch: cash headroom ──────────────────────────────────────────────────────────────────────────

/** How much more cash each driver may take on today: limit − held − cash still to collect on their assigned stops. */
export const cashHeadroom = async (driverIds, assignedCash = {}) => {
    const limit = await cashLimitSetting();
    if (!limit) return null; // no limit configured
    const held = await driverCashBalances(driverIds);
    return Object.fromEntries(driverIds.map((d) => [d, r2(limit - (held.get(String(d)) || 0) - (assignedCash[d] || 0))]));
};

/**
 * Pure: keeps every driver's cash stops within their headroom. Over-limit drivers hand their largest cash stops to the
 * driver with the most headroom left; a cash stop nobody can take stays unplaced (admin is alerted, never a hidden
 * fallback). Stops are { cash, ... }; placements is Map(driverId → stops[]). Returns { placements, unplaced }.
 */
export const enforceCashHeadroom = (placements, headroom) => {
    if (!headroom) return { placements, unplaced: [] };
    const out = new Map([...placements].map(([d, stops]) => [d, [...stops]]));
    const left = { ...headroom };
    for (const [d, stops] of out) left[d] = r2((left[d] ?? 0) - stops.reduce((s, x) => s + (x.cash || 0), 0));
    const unplaced = [];
    for (const [d, stops] of out) {
        while (left[d] < -0.004) {
            const cashStops = stops.filter((s) => (s.cash || 0) > 0).sort((a, b) => b.cash - a.cash);
            if (!cashStops.length) break;
            // Move the largest cash stop another driver has room for; only if none fits anywhere is the largest left unplaced.
            const roomFor = (stop) => [...out.keys()].filter((x) => x !== d && left[x] + 0.004 >= stop.cash).sort((a, b) => left[b] - left[a])[0];
            const movable = cashStops.find((s) => roomFor(s));
            const stop = movable || cashStops[0];
            stops.splice(stops.indexOf(stop), 1);
            left[d] = r2(left[d] + stop.cash);
            const target = movable ? roomFor(stop) : null;
            if (target) {
                out.get(target).push(stop);
                left[target] = r2(left[target] - stop.cash);
            } else {
                unplaced.push(stop);
            }
        }
    }
    return { placements: out, unplaced };
};

// ─── Settlement ───────────────────────────────────────────────────────────────────────────────────────

const lockDriver = async (driverId) => {
    const { FoodDeliveryPartner } = await import('../../food/delivery/models/deliveryPartner.model.js');
    const now = new Date();
    const got = await FoodDeliveryPartner.findOneAndUpdate(
        { _id: driverId, $or: [{ codNettingLockAt: null }, { codNettingLockAt: { $lt: new Date(now.getTime() - 60_000) } }] },
        { $set: { codNettingLockAt: now } }
    ).select('_id').lean();
    if (!got) throw new CodError('A cash settlement for this driver is already running. Try again in a minute.', 'BUSY', 409);
    return () => FoodDeliveryPartner.updateOne({ _id: driverId }, { $set: { codNettingLockAt: null } });
};

/**
 * Payout = earnings − cash held: the cash the driver holds is settled from their withdrawable earnings (recorded as an
 * approved "cash_netting" withdrawal plus a ledger row of the same amount). Returns the netted amount (0 if nothing to net).
 */
export const netCashAgainstEarnings = async ({ driverId, by = { role: 'system' } }) => {
    const unlock = await lockDriver(driverId);
    try {
        const balance = await driverCashBalance(driverId);
        if (balance < 1) return { netted: 0, balance };
        const { getDeliveryPartnerWalletEnhanced } = await import('../../food/delivery/services/deliveryFinance.service.js');
        const wallet = await getDeliveryPartnerWalletEnhanced(String(driverId));
        const amount = r2(Math.min(balance, wallet.pocketBalance || 0));
        if (amount < 1) return { netted: 0, balance };
        const { FoodDeliveryWithdrawal } = await import('../../food/delivery/models/foodDeliveryWithdrawal.model.js');
        const w = await FoodDeliveryWithdrawal.create({
            deliveryPartnerId: driverId, amount, status: 'approved', paymentMethod: 'cash_netting', processedAt: new Date(),
            adminNote: 'Cash on delivery held by the driver, settled from earnings'
        });
        await DMBCashLedger.create({
            driverId, type: 'netted', amount: -amount, key: `net:${w._id}`, method: 'earnings',
            note: 'Settled from earnings', recordedBy: { role: by.role || 'system', id: by.id || null, email: by.email || '' }
        });
        return { netted: amount, balance: r2(balance - amount), withdrawalId: w._id };
    } finally {
        await unlock();
    }
};

/**
 * Cash handed to the platform. Recorded by the Accountant (hub / bank transfer) or by an online deposit payment (key =
 * that payment). Also listed in the driver's wallet history. Never more than the driver holds.
 */
export const recordDeposit = async ({ driverId, amount, method = 'cash', note = '', by = {} }) => {
    const value = r2(amount);
    if (!(value > 0)) throw new CodError('Enter the amount deposited');
    if (!['cash', 'bank_transfer'].includes(method)) throw new CodError('Choose how the cash was deposited');
    const unlock = await lockDriver(driverId);
    try {
        const balance = await driverCashBalance(driverId);
        if (value > balance + 0.004) throw new CodError(`The driver holds only ${balance.toFixed(2)} in cash`, 'OVER_BALANCE');
        const entry = await DMBCashLedger.create({
            driverId, type: 'deposited', amount: -value, key: `deposit:${new mongoose.Types.ObjectId()}`, method,
            note: String(note || '').slice(0, 500), recordedBy: { role: by.role || '', id: by.id || null, email: by.email || '' }
        });
        // Also in the driver's wallet history, like an online deposit.
        const { FoodDeliveryCashDeposit } = await import('../../food/delivery/models/foodDeliveryCashDeposit.model.js');
        await FoodDeliveryCashDeposit.create({
            deliveryPartnerId: driverId, amount: value, paymentMethod: method, status: 'Completed',
            adminNote: String(note || '').slice(0, 500) || (method === 'bank_transfer' ? 'Bank transfer recorded by the Accountant' : 'Cash handed in at the hub')
        });
        return { entry, balance: r2(balance - value) };
    } finally {
        await unlock();
    }
};

/** An online cash deposit was paid (driver_deposit purpose): the cash ledger goes down by what it covers. Idempotent. */
export const recordOnlineDeposit = async ({ driverId, amount, publicId }) => {
    const balance = await driverCashBalance(driverId);
    const value = r2(Math.min(Number(amount) || 0, balance));
    if (value <= 0) return null;
    try {
        return await DMBCashLedger.create({ driverId, type: 'deposited', amount: -value, key: `deposit:tx:${publicId}`, method: 'online', note: `Online deposit ${publicId}`, recordedBy: { role: 'DELIVERY_PARTNER', id: driverId } });
    } catch (err) {
        if (err?.code === 11000) return null;
        throw err;
    }
};

export const recordAdjustment = async ({ driverId, amount, note, by = {} }) => {
    const value = r2(amount);
    if (!value) throw new CodError('Enter a non-zero amount');
    if (!String(note || '').trim()) throw new CodError('A note is required for an adjustment');
    const unlock = await lockDriver(driverId);
    try {
        const balance = await driverCashBalance(driverId);
        if (balance + value < -0.004) throw new CodError(`This would make the driver's cash negative (holds ${balance.toFixed(2)})`, 'NEGATIVE');
        return await DMBCashLedger.create({
            driverId, type: 'adjustment', amount: value, key: `adjust:${new mongoose.Types.ObjectId()}`, note: String(note).slice(0, 500),
            recordedBy: { role: by.role || 'SUPER_ADMIN', id: by.id || null, email: by.email || '' }
        });
    } finally {
        await unlock();
    }
};

// ─── Views ────────────────────────────────────────────────────────────────────────────────────────────

export const driverCashSummary = async (driverId, { limit = 50 } = {}) => {
    const [balance, cashLimit, entries] = await Promise.all([
        driverCashBalance(driverId),
        cashLimitSetting(),
        DMBCashLedger.find({ driverId: oid(driverId) }).sort({ createdAt: -1 }).limit(Math.min(Number(limit) || 50, 200)).lean()
    ]);
    const { DMBDailyOrder } = await import('../subscription/dmb.dailyOrder.model.js');
    const orderIds = entries.filter((e) => e.orderId).map((e) => e.orderId);
    const orders = new Map((await DMBDailyOrder.find({ _id: { $in: orderIds } }).select('orderId deliveryDate').lean()).map((o) => [String(o._id), o]));
    return {
        balance,
        limit: cashLimit,
        pct: cashLimit ? Math.round((balance / cashLimit) * 100) : null,
        atLimit: Boolean(cashLimit) && balance >= cashLimit,
        entries: entries.map((e) => ({
            _id: e._id, type: e.type, amount: e.amount, method: e.method, note: e.note, at: e.createdAt,
            orderNumber: e.orderId ? orders.get(String(e.orderId))?.orderId || '' : '',
            deliveryDate: e.orderId && orders.get(String(e.orderId)) ? storageDateStr(orders.get(String(e.orderId)).deliveryDate) : null,
            by: e.recordedBy?.email || e.recordedBy?.role || ''
        }))
    };
};

/** Admin: every driver who holds cash or ever collected any, with their balance against the limit. */
export const listDriverCash = async ({ zoneIds = null } = {}) => {
    const { FoodDeliveryPartner } = await import('../../food/delivery/models/deliveryPartner.model.js');
    const rows = await DMBCashLedger.aggregate([
        { $group: { _id: '$driverId', balance: { $sum: '$amount' }, collected: { $sum: { $cond: [{ $eq: ['$type', 'collected'] }, '$amount', 0] } }, lastAt: { $max: '$createdAt' } } }
    ]);
    const filter = { _id: { $in: rows.map((r) => r._id) } };
    if (zoneIds) filter.zoneIds = { $in: zoneIds.map(oid) };
    const drivers = new Map((await FoodDeliveryPartner.find(filter).select('name phone zoneIds').lean()).map((d) => [String(d._id), d]));
    const limit = await cashLimitSetting();
    return {
        limit,
        drivers: rows.filter((r) => drivers.has(String(r._id))).map((r) => {
            const d = drivers.get(String(r._id));
            const balance = r2(r.balance);
            return { driverId: r._id, name: d.name || '', phone: d.phone || '', balance, collectedTotal: r2(r.collected), lastAt: r.lastAt, pct: limit ? Math.round((balance / limit) * 100) : null, atLimit: Boolean(limit) && balance >= limit };
        }).sort((a, b) => b.balance - a.balance)
    };
};
