import mongoose from 'mongoose';
import { DMBLoyaltyTransaction } from './loyalty.model.js';
import { FoodUser } from '../../../core/users/user.model.js';
import { getControl } from '../platform/platformConfig.service.js';
import { logger } from '../../../utils/logger.js';

/**
 * Reward points (ACM-190 "loyaltyPoints"). Customers earn points when a meal box is delivered and spend them as a
 * discount on an online checkout (new subscription or a single meal). Points spent at checkout are taken from the
 * balance when the payment starts ("held"), kept when it is paid ("applied") and given back when it fails or expires
 * ("released"); a payment that succeeds after being given up takes them again ("recharge").
 */

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** The smallest amount left to pay online after points (payment providers refuse tiny charges, e.g. Stripe 2.00 PLN). */
export const MIN_PAYABLE = 2;

export class LoyaltyError extends Error {
    constructor(message, code = 'LOYALTY_ERROR', statusCode = 400) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
    }
}

export const loyaltySettings = async () => {
    const c = await getControl('loyaltyPoints');
    return {
        enabled: Boolean(c.enabled),
        pointsPerDelivery: Math.max(0, Math.floor(Number(c.pointsPerDelivery) || 0)),
        pointValue: Number(c.pointValue) > 0 ? Number(c.pointValue) : 0.01,
        minRedeemPoints: Math.max(1, Math.floor(Number(c.minRedeemPoints) || 1)),
        maxRedeemPct: Math.max(1, Math.min(90, Number(c.maxRedeemPct) || 50)),
        milestones: {
            welcome: Math.max(0, Math.floor(Number(c.welcomeBonusPoints) || 0)),
            profile_complete: Math.max(0, Math.floor(Number(c.profileCompletePoints) || 0)),
            first_subscription: Math.max(0, Math.floor(Number(c.firstSubscriptionPoints) || 0))
        },
        minPayable: MIN_PAYABLE
    };
};

const balanceOf = async (userId) => Number((await FoodUser.findById(userId).select('loyaltyPoints').lean())?.loyaltyPoints) || 0;

const credit = async (userId, points) => {
    const u = await FoodUser.findByIdAndUpdate(userId, { $inc: { loyaltyPoints: points } }, { new: true, projection: { loyaltyPoints: 1 } }).lean();
    return Number(u?.loyaltyPoints) || 0;
};

/** Takes points only if the balance covers them; null when it does not. */
const debit = async (userId, points) => {
    const u = await FoodUser.findOneAndUpdate(
        { _id: userId, loyaltyPoints: { $gte: points } },
        { $inc: { loyaltyPoints: -points } },
        { new: true, projection: { loyaltyPoints: 1 } }
    ).lean();
    return u ? Number(u.loyaltyPoints) || 0 : null;
};

const isDuplicate = (err) => err?.code === 11000;

/** The most points this customer could spend on an order of `total`, and what they would be worth. */
export const redeemOffer = ({ settings, balance, total }) => {
    const t = Number(total) || 0;
    if (!settings.enabled || t <= MIN_PAYABLE) return { available: false, balance, maxPoints: 0, maxAmount: 0 };
    const byPct = Math.floor((t * settings.maxRedeemPct / 100) / settings.pointValue + 1e-9);
    const byMinPay = Math.floor((t - MIN_PAYABLE) / settings.pointValue + 1e-9);
    const maxPoints = Math.max(0, Math.min(balance, byPct, byMinPay));
    const available = maxPoints >= settings.minRedeemPoints;
    return { available, balance, maxPoints: available ? maxPoints : 0, maxAmount: available ? r2(maxPoints * settings.pointValue) : 0 };
};

/** Checkout helper for the customer: their balance, the rules and what they could spend on `total`. */
export const offerForUser = async (userId, total) => {
    const settings = await loyaltySettings();
    const balance = await balanceOf(userId);
    return { ...redeemOffer({ settings, balance, total }), pointValue: settings.pointValue, minRedeemPoints: settings.minRedeemPoints, maxRedeemPct: settings.maxRedeemPct, enabled: settings.enabled };
};

/**
 * Works out how many of the requested points apply to an order of `total` (never more than the offer allows) and
 * what is left to pay. Returns null when no points are used.
 */
export const planRedemption = async ({ userId, total, requestedPoints }) => {
    const wanted = Math.floor(Number(requestedPoints) || 0);
    if (wanted <= 0) return null;
    const settings = await loyaltySettings();
    if (!settings.enabled) throw new LoyaltyError('Reward points cannot be used right now', 'LOYALTY_DISABLED', 403);
    const balance = await balanceOf(userId);
    if (wanted > balance) throw new LoyaltyError(`You have only ${balance} points`, 'LOYALTY_INSUFFICIENT', 409);
    const offer = redeemOffer({ settings, balance, total });
    if (!offer.available) throw new LoyaltyError(`You need at least ${settings.minRedeemPoints} points to pay with points on this order`, 'LOYALTY_BELOW_MINIMUM', 409);
    const points = Math.min(wanted, offer.maxPoints);
    if (points < settings.minRedeemPoints) throw new LoyaltyError(`Use at least ${settings.minRedeemPoints} points`, 'LOYALTY_BELOW_MINIMUM', 409);
    const amount = r2(points * settings.pointValue);
    return { points, amount, payable: r2(Number(total) - amount) };
};

const keyOf = (kind, refId) => `redeem:${kind}:${refId}`;

/** Takes the points for a checkout from the balance while its payment is open. */
export const holdRedemption = async ({ userId, points, amount, currency, kind, refId, label = '' }) => {
    const after = await debit(userId, points);
    if (after === null) throw new LoyaltyError('Your points balance changed. Please review your order again.', 'LOYALTY_INSUFFICIENT', 409);
    try {
        return await DMBLoyaltyTransaction.create({
            userId, type: 'redeem', points: -points, balanceAfter: after, status: 'held',
            source: { kind, refId: String(refId), label }, amount, currency: currency || '', uniqueKey: keyOf(kind, refId)
        });
    } catch (err) {
        await credit(userId, points);
        if (isDuplicate(err)) throw new LoyaltyError('Points were already used for this order', 'LOYALTY_DUPLICATE', 409);
        throw err;
    }
};

/** Gives back the points of a checkout whose payment failed, expired or never started. Safe to call repeatedly. */
export const releaseRedemption = async ({ kind, refId, note = 'Payment not completed' }) => {
    const tx = await DMBLoyaltyTransaction.findOneAndUpdate({ uniqueKey: keyOf(kind, refId), status: 'held' }, { $set: { status: 'released' } }, { new: true });
    if (!tx) return null;
    const points = Math.abs(tx.points);
    const after = await credit(tx.userId, points);
    await DMBLoyaltyTransaction.create({ userId: tx.userId, type: 'release', points, balanceAfter: after, source: tx.source, amount: tx.amount, currency: tx.currency, note });
    return tx;
};

/**
 * The checkout was paid: its points stay spent. If they had been given back meanwhile (a payment reported failed that
 * then succeeded), takes them again — as many as the balance still has. Returns { attention } when it could not.
 */
export const confirmRedemption = async ({ kind, refId }) => {
    const held = await DMBLoyaltyTransaction.findOneAndUpdate({ uniqueKey: keyOf(kind, refId), status: 'held' }, { $set: { status: 'applied' } }, { new: true });
    if (held) return undefined;
    const released = await DMBLoyaltyTransaction.findOneAndUpdate({ uniqueKey: keyOf(kind, refId), status: 'released' }, { $set: { status: 'applied' } }, { new: true });
    if (!released) return undefined;
    const points = Math.abs(released.points);
    const balance = await balanceOf(released.userId);
    const take = Math.min(points, balance);
    let after = balance;
    if (take > 0) after = (await debit(released.userId, take)) ?? balance;
    await DMBLoyaltyTransaction.create({
        userId: released.userId, type: 'recharge', points: -take, balanceAfter: after, source: released.source,
        amount: released.amount, currency: released.currency, note: 'Payment succeeded after it had been reported as failed'
    });
    if (take < points) {
        const msg = `${released.source.label || refId}: paid with ${points} reward points that were given back when the payment first failed; only ${take} could be taken again (${points - take} short)`;
        logger.warn(`Loyalty: ${msg}`);
        return { attention: msg };
    }
    return undefined;
};

const MILESTONE_TEXT = {
    welcome: { label: 'Welcome bonus', body: 'Welcome to DailyMealBox! You got {{points}} reward points.' },
    profile_complete: { label: 'Profile completed', body: 'Thanks for completing your profile! You got {{points}} reward points.' },
    first_subscription: { label: 'First subscription', body: 'Your first subscription earned you {{points}} reward points.' }
};

/** A profile counts as complete once name, email and date of birth are filled in. */
export const isProfileComplete = (user) => Boolean(String(user?.name || '').trim() && String(user?.email || '').trim() && user?.dateOfBirth);

/**
 * One-time reward points (welcome bonus, profile completed, first subscription). Exactly once per customer and milestone,
 * customers only (office employees do not earn). The amounts are ACM-190 settings; 0 switches a milestone off.
 */
export const awardMilestonePoints = async (userId, kind) => {
    if (!userId || !MILESTONE_TEXT[kind]) return null;
    const settings = await loyaltySettings();
    const points = settings.milestones?.[kind] || 0;
    if (!settings.enabled || points <= 0) return null;
    const user = await FoodUser.findById(userId).select('role').lean();
    if (!user || user.role !== 'USER') return null;
    let tx;
    try {
        tx = await DMBLoyaltyTransaction.create({
            userId, type: 'earn', points,
            source: { kind, refId: String(userId), label: MILESTONE_TEXT[kind].label },
            uniqueKey: `earn:${kind}:${userId}`
        });
    } catch (err) {
        if (isDuplicate(err)) return null; // already awarded
        throw err;
    }
    const after = await credit(userId, points);
    await DMBLoyaltyTransaction.updateOne({ _id: tx._id }, { $set: { balanceAfter: after } });
    try {
        const { sendNotificationToUser } = await import('../../../core/notifications/notification.service.js');
        const { msg } = await import('../../i18n/i18n.service.js');
        await sendNotificationToUser({
            recipientId: userId,
            recipientType: 'customer',
            title: msg('+{{points}} reward points! ⭐', { points }),
            body: msg(MILESTONE_TEXT[kind].body, { points }),
            data: { screen: 'loyalty', event: 'loyalty_earned' }
        });
    } catch { /* a notification never blocks the points */ }
    return { points, balance: after };
};

/** Fire-and-forget wrapper for request handlers: points must never fail a signup, profile save or activation. */
export const awardMilestoneSafe = (userId, kind) => {
    awardMilestonePoints(userId, kind).catch((err) => {
        logger.warn(`Reward points (${kind}) for ${userId} failed: ${err.message}`);
    });
};

/** Points for a delivered meal box. Exactly once per daily order; office employees (company-paid) earn nothing. */
export const awardDeliveryPoints = async (order) => {
    if (!order?.userId || !order?._id) return null;
    const settings = await loyaltySettings();
    if (!settings.enabled || settings.pointsPerDelivery <= 0) return null;
    const user = await FoodUser.findById(order.userId).select('role').lean();
    if (!user || user.role !== 'USER') return null;
    let tx;
    try {
        tx = await DMBLoyaltyTransaction.create({
            userId: order.userId, type: 'earn', points: settings.pointsPerDelivery,
            source: { kind: 'delivery', refId: String(order._id), label: order.orderId || '' },
            uniqueKey: `earn:delivery:${order._id}`
        });
    } catch (err) {
        if (isDuplicate(err)) return null; // already awarded for this delivery
        throw err;
    }
    const after = await credit(order.userId, settings.pointsPerDelivery);
    await DMBLoyaltyTransaction.updateOne({ _id: tx._id }, { $set: { balanceAfter: after } });
    try {
        const { sendNotificationToUser } = await import('../../../core/notifications/notification.service.js');
        const { msg } = await import('../../i18n/i18n.service.js');
        await sendNotificationToUser({
            recipientId: order.userId,
            recipientType: 'customer',
            title: msg('+{{points}} reward points! ⭐', { points: settings.pointsPerDelivery }),
            body: msg('You earned points for your delivery. Balance: {{total}} points.', { total: after }),
            data: { screen: 'loyalty', event: 'loyalty_earned' }
        });
    } catch { /* a notification never blocks the points */ }
    return { points: settings.pointsPerDelivery, balance: after };
};

/** Admin correction (positive adds, negative removes — never below zero). */
export const adjustPoints = async ({ userId, points, note, admin }) => {
    const p = Math.trunc(Number(points) || 0);
    if (!p) throw new LoyaltyError('Enter the number of points to add or remove');
    if (!String(note || '').trim()) throw new LoyaltyError('A reason is required');
    if (!mongoose.Types.ObjectId.isValid(String(userId))) throw new LoyaltyError('Customer not found', 'NOT_FOUND', 404);
    const user = await FoodUser.findById(userId).select('_id loyaltyPoints').lean();
    if (!user) throw new LoyaltyError('Customer not found', 'NOT_FOUND', 404);
    let after;
    if (p > 0) after = await credit(userId, p);
    else {
        after = await debit(userId, -p);
        if (after === null) throw new LoyaltyError(`The customer has only ${Number(user.loyaltyPoints) || 0} points`, 'LOYALTY_INSUFFICIENT', 409);
    }
    return DMBLoyaltyTransaction.create({
        userId, type: 'adjust', points: p, balanceAfter: after, source: { kind: 'admin', refId: '' },
        note: String(note).trim().slice(0, 300), adminId: admin?.id || null, adminEmail: admin?.email || ''
    });
};

const shapeRow = (t) => ({
    _id: t._id, type: t.type, points: t.points, balanceAfter: t.balanceAfter, status: t.status,
    source: t.source, amount: t.amount, currency: t.currency, note: t.note, createdAt: t.createdAt
});

/** The customer's balance, the rules and their latest point movements. */
export const myLoyalty = async (userId, { page = 1, limit = 30 } = {}) => {
    const lim = Math.max(1, Math.min(100, Number(limit) || 30));
    const pg = Math.max(1, Number(page) || 1);
    const uid = new mongoose.Types.ObjectId(String(userId));
    const [settings, balance, rows, total, sums] = await Promise.all([
        loyaltySettings(),
        balanceOf(userId),
        DMBLoyaltyTransaction.find({ userId }).sort({ createdAt: -1 }).skip((pg - 1) * lim).limit(lim).lean(),
        DMBLoyaltyTransaction.countDocuments({ userId }),
        DMBLoyaltyTransaction.aggregate([{ $match: { userId: uid } }, { $group: { _id: '$type', points: { $sum: '$points' } } }])
    ]);
    const by = Object.fromEntries(sums.map((s) => [s._id, s.points]));
    const done = new Set((await DMBLoyaltyTransaction.find({ userId, 'source.kind': { $in: Object.keys(MILESTONE_TEXT) } }).select('source.kind').lean()).map((r) => r.source.kind));
    const milestones = Object.keys(MILESTONE_TEXT)
        .filter((kind) => settings.milestones[kind] > 0 || done.has(kind))
        .map((kind) => ({ kind, label: MILESTONE_TEXT[kind].label, points: settings.milestones[kind], done: done.has(kind) }));
    return {
        balance,
        settings,
        milestones,
        totals: {
            earned: (by.earn || 0) + Math.max(0, by.adjust || 0),
            spent: -((by.redeem || 0) + (by.release || 0) + (by.recharge || 0))
        },
        history: rows.map(shapeRow),
        page: pg, limit: lim, total
    };
};

/** Admin report: every movement with the customer, filterable, plus totals for the filter. */
export const listTransactions = async ({ type, search, from, to, page = 1, limit = 50 } = {}) => {
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    const pg = Math.max(1, Number(page) || 1);
    const filter = {};
    if (type && type !== 'all') filter.type = type;
    if (from || to) {
        filter.createdAt = {};
        if (from) filter.createdAt.$gte = new Date(from);
        if (to) { const end = new Date(to); end.setUTCHours(23, 59, 59, 999); filter.createdAt.$lte = end; }
    }
    if (search && String(search).trim()) {
        const s = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const users = await FoodUser.find({ $or: [{ name: new RegExp(s, 'i') }, { phone: new RegExp(s) }, { email: new RegExp(s, 'i') }] }).select('_id').limit(500).lean();
        filter.userId = { $in: users.map((u) => u._id) };
    }
    const [rows, total, sums] = await Promise.all([
        DMBLoyaltyTransaction.find(filter).sort({ createdAt: -1 }).skip((pg - 1) * lim).limit(lim).populate('userId', 'name phone email loyaltyPoints').lean(),
        DMBLoyaltyTransaction.countDocuments(filter),
        DMBLoyaltyTransaction.aggregate([{ $match: filter }, { $group: { _id: '$type', points: { $sum: '$points' }, amount: { $sum: '$amount' }, count: { $sum: 1 } } }])
    ]);
    const outstanding = await FoodUser.aggregate([{ $match: { loyaltyPoints: { $gt: 0 } } }, { $group: { _id: null, points: { $sum: '$loyaltyPoints' }, customers: { $sum: 1 } } }]);
    return {
        transactions: rows.map((t) => ({
            ...shapeRow(t),
            customer: t.userId ? { _id: t.userId._id, name: t.userId.name || '', phone: t.userId.phone || '', email: t.userId.email || '', balance: Number(t.userId.loyaltyPoints) || 0 } : null,
            adminEmail: t.adminEmail
        })),
        summary: {
            byType: Object.fromEntries(sums.map((s) => [s._id, { points: s.points, amount: r2(s.amount), count: s.count }])),
            outstandingPoints: outstanding[0]?.points || 0,
            customersWithPoints: outstanding[0]?.customers || 0
        },
        page: pg, limit: lim, total
    };
};

/** Finds a customer by phone / email / id for the admin adjust form. */
export const findCustomer = async (query) => {
    const q = String(query || '').trim();
    if (!q) return [];
    const digits = q.replace(/\D/g, '');
    const or = [{ email: q.toLowerCase() }, { name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }];
    if (digits.length >= 3) or.push({ phone: new RegExp(digits) });
    if (mongoose.Types.ObjectId.isValid(q)) or.push({ _id: q });
    const users = await FoodUser.find({ role: 'USER', $or: or }).select('name phone email loyaltyPoints').limit(10).lean();
    return users.map((u) => ({ _id: u._id, name: u.name || '', phone: u.phone || '', email: u.email || '', balance: Number(u.loyaltyPoints) || 0 }));
};
