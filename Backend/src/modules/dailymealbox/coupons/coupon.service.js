import mongoose from 'mongoose';
import { DMBCoupon, DMBCouponRedemption } from './coupon.model.js';
import { getControl } from '../platform/platformConfig.service.js';
import { logger } from '../../../utils/logger.js';

/**
 * Coupon / promo codes (ACM-19) for subscriptions — customers and offices. How a coupon prices an order:
 *   base      = the order's meals after the plan / family / trial / annual discounts, before VAT (whole order: for an
 *               office order, all employees together)
 *   discount  = percent: base × value%, capped at maxDiscountAmount · fixed: value (never more than the base)
 *   pct       = discount / base, never above the city's ACM-19 ceiling (default 50 %)
 * The pct is applied to the meals of every delivery, so the quote, the payment, each daily order's price (cash on delivery,
 * skip and unused-day credits) all agree, and VAT is charged on the discounted meals (Admin Controls Matrix: "VAT on
 * actual price"). Delivery, surcharges and the platform fee are never discounted by a coupon.
 */

export class CouponError extends Error {
    constructor(message, code = 'COUPON_INVALID') {
        super(message);
        this.name = 'CouponError';
        this.code = code;
        this.statusCode = 400;
    }
}

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const normalizeCode = (code) => String(code || '').trim().toUpperCase().replace(/\s+/g, '');
/** A reservation whose payment never finished stops holding a use after this long. */
const RESERVATION_TTL_MS = 3 * 60 * 60 * 1000;
const liveUseFilter = () => ({ $or: [{ status: 'redeemed' }, { status: 'reserved', createdAt: { $gte: new Date(Date.now() - RESERVATION_TTL_MS) } }] });

/** ACM-19 for a city: { enabled, maxDiscountPct }. */
export const couponSettings = async (cityId = null) => {
    const v = await getControl('couponCodes', cityId ? { cityId } : {}).catch(() => ({}));
    return { enabled: v?.enabled !== false, maxDiscountPct: Math.max(0, Math.min(100, Number(v?.maxDiscountPct ?? 50))) };
};

/** Whether this customer / company has never paid an order before (first-order coupons). */
const isFirstOrder = async (kind, ownerId) => {
    if (kind === 'office') {
        const { OfficePayment } = await import('../office/models/officePayment.model.js');
        return !(await OfficePayment.exists({ accountId: ownerId, $or: [{ fulfilledAt: { $ne: null } }, { status: { $in: ['paid', 'refunded'] } }] }));
    }
    const { isTrialEligible } = await import('../subscription/pricing.service.js');
    return isTrialEligible(ownerId);
};

/** Everything about a coupon that does not depend on the order amount. Throws CouponError with the reason. */
const assertUsable = async (coupon, { kind, ownerId, cityId, currency, excludeRef = null }) => {
    const now = new Date();
    if (!coupon || !coupon.isActive) throw new CouponError('This coupon code is not valid');
    if (coupon.audience !== 'both' && coupon.audience !== kind) {
        throw new CouponError(kind === 'office' ? 'This coupon is for customers, not company orders' : 'This coupon is for company orders only');
    }
    if (coupon.validFrom && now < new Date(coupon.validFrom)) throw new CouponError('This coupon is not active yet');
    if (coupon.validUntil && now > new Date(coupon.validUntil)) throw new CouponError('This coupon has expired', 'COUPON_EXPIRED');
    if (coupon.cityIds?.length && (!cityId || !coupon.cityIds.some((c) => String(c) === String(cityId)))) {
        throw new CouponError('This coupon is not valid in your city');
    }
    if (coupon.type === 'fixed' && coupon.currency && currency && coupon.currency !== currency) {
        throw new CouponError(`This coupon is for orders in ${coupon.currency}`);
    }
    const others = excludeRef ? { $nor: [{ refType: excludeRef.refType, refId: excludeRef.refId }] } : {};
    if (coupon.usageLimit) {
        const used = await DMBCouponRedemption.countDocuments({ couponId: coupon._id, ...liveUseFilter(), ...others });
        if (used >= coupon.usageLimit) throw new CouponError('This coupon has been fully used', 'COUPON_USED_UP');
    }
    if (ownerId) {
        const mine = await DMBCouponRedemption.countDocuments({ couponId: coupon._id, ownerId, ...liveUseFilter(), ...others });
        if (mine >= (coupon.perUserLimit || 1)) {
            throw new CouponError(kind === 'office' ? 'Your company has already used this coupon' : 'You have already used this coupon', 'COUPON_ALREADY_USED');
        }
        if (coupon.firstOrderOnly && !(await isFirstOrder(kind, ownerId))) throw new CouponError('This coupon is only for a first order');
    }
};

/**
 * Prices a coupon for an order. `base` is the whole order's discountable meals (see top). Returns
 * { couponId, code, type, value, pct, discount } — pct is what each delivery's meals are reduced by.
 */
export const priceCoupon = async ({ code, kind, ownerId = null, cityId = null, currency = null, base, excludeRef = null }) => {
    const settings = await couponSettings(cityId);
    if (!settings.enabled) throw new CouponError('Coupons are not available in your area', 'COUPONS_DISABLED');
    const coupon = await DMBCoupon.findOne({ code: normalizeCode(code) }).lean();
    await assertUsable(coupon, { kind, ownerId, cityId, currency, excludeRef });
    const amount = Math.max(0, Number(base) || 0);
    if (amount <= 0) throw new CouponError('There is nothing in this order a coupon can discount');
    if (coupon.minOrderAmount > 0 && amount + 0.004 < coupon.minOrderAmount) {
        throw new CouponError(`This coupon needs meals worth at least ${r2(coupon.minOrderAmount)}${currency ? ` ${currency}` : ''}`, 'COUPON_MIN_ORDER');
    }
    let discount = coupon.type === 'percent' ? amount * coupon.value / 100 : Number(coupon.value) || 0;
    if (coupon.type === 'percent' && coupon.maxDiscountAmount) discount = Math.min(discount, coupon.maxDiscountAmount);
    discount = Math.min(discount, amount);
    let pct = (discount / amount) * 100;
    const capped = pct > settings.maxDiscountPct;
    pct = Math.min(pct, settings.maxDiscountPct);
    pct = Math.round(pct * 10000) / 10000;
    return {
        couponId: String(coupon._id), code: coupon.code, type: coupon.type, value: coupon.value, description: coupon.description,
        pct, discount: r2(amount * pct / 100), cappedByCeiling: capped
    };
};

/** Coupons shown under "Available coupons" at checkout: public, live, for this audience and city, still usable by this owner. */
export const availableCoupons = async ({ kind, ownerId = null, cityId = null, currency = null }) => {
    const settings = await couponSettings(cityId);
    if (!settings.enabled) return [];
    const now = new Date();
    const list = await DMBCoupon.find({
        isActive: true, isPublic: true, audience: { $in: ['both', kind] },
        $and: [
            { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
            { $or: [{ validUntil: null }, { validUntil: { $gte: now } }] }
        ]
    }).sort({ createdAt: -1 }).limit(50).lean();
    const out = [];
    for (const c of list) {
        try {
            await assertUsable(c, { kind, ownerId, cityId, currency });
            out.push({
                code: c.code, description: c.description, type: c.type, value: c.value, currency: c.currency,
                maxDiscountAmount: c.maxDiscountAmount, minOrderAmount: c.minOrderAmount, validUntil: c.validUntil, firstOrderOnly: c.firstOrderOnly
            });
        } catch { /* not usable by this customer / company */ }
    }
    return out;
};

// ─── One use of a coupon: held while the payment is open, kept when paid, given back when it fails ──────────────────

export const reserveCoupon = async ({ coupon, kind, ownerId, refType, refId, currency }) => {
    if (!coupon?.couponId) return null;
    return DMBCouponRedemption.findOneAndUpdate(
        { refType, refId: String(refId) },
        { $set: { couponId: coupon.couponId, code: coupon.code, kind, ownerId, discountAmount: coupon.discount, currency, status: 'reserved', releasedAt: null, note: '' } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
};

export const confirmCoupon = async ({ refType, refId }) => {
    const r = await DMBCouponRedemption.findOneAndUpdate(
        { refType, refId: String(refId), status: { $ne: 'redeemed' } },
        { $set: { status: 'redeemed', redeemedAt: new Date(), releasedAt: null } },
        { new: true }
    );
    if (r) {
        await DMBCoupon.updateOne({ _id: r.couponId }, { $inc: { usedCount: 1 } });
        logger.info(`[coupons] ${r.code} redeemed by ${r.kind} ${r.ownerId} (${refType} ${refId}), -${r.discountAmount} ${r.currency || ''}`);
    }
    return r;
};

export const releaseCoupon = async ({ refType, refId, note = '' }) => {
    return DMBCouponRedemption.updateOne({ refType, refId: String(refId), status: 'reserved' }, { $set: { status: 'released', releasedAt: new Date(), note } });
};

// ─── Admin ─────────────────────────────────────────────────────────────────────────────────────────────────────

const FIELDS = ['description', 'type', 'value', 'currency', 'maxDiscountAmount', 'minOrderAmount', 'audience', 'cityIds', 'validFrom', 'validUntil', 'usageLimit', 'perUserLimit', 'firstOrderOnly', 'isPublic', 'isActive'];

const cleanBody = async (body, existing = null) => {
    const out = {};
    if (body.code !== undefined) {
        const code = normalizeCode(body.code);
        if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new CouponError('The code must be 3–30 letters, digits, - or _');
        out.code = code;
    }
    for (const f of FIELDS) if (body[f] !== undefined) out[f] = body[f];
    const type = out.type ?? existing?.type;
    if (!['percent', 'fixed'].includes(type)) throw new CouponError('Choose percent or fixed amount');
    const value = Number(out.value ?? existing?.value);
    if (!Number.isFinite(value) || value <= 0) throw new CouponError('The discount must be more than 0');
    if (type === 'percent' && value > 100) throw new CouponError('A percent discount cannot be more than 100 %');
    if (out.value !== undefined) out.value = r2(value);
    if (type === 'fixed') {
        const { isValidCurrency } = await import('../../payments/payments.locale.js');
        const { platformCurrency } = await import('../../payments/payments.settings.js');
        const cur = String(out.currency ?? existing?.currency ?? '').trim().toUpperCase() || (await platformCurrency());
        if (!isValidCurrency(cur)) throw new CouponError('Choose a valid currency for the fixed amount');
        out.currency = cur;
        out.maxDiscountAmount = null;
    } else if (out.type === 'percent') {
        out.currency = null;
    }
    for (const f of ['maxDiscountAmount', 'usageLimit']) {
        if (out[f] === '' || out[f] === null) out[f] = null;
        else if (out[f] !== undefined) {
            const n = Number(out[f]);
            if (!Number.isFinite(n) || n <= 0) throw new CouponError(`${f === 'usageLimit' ? 'Total uses' : 'Maximum discount'} must be more than 0, or empty`);
            out[f] = f === 'usageLimit' ? Math.floor(n) : r2(n);
        }
    }
    if (out.minOrderAmount !== undefined) out.minOrderAmount = Math.max(0, r2(Number(out.minOrderAmount) || 0));
    if (out.perUserLimit !== undefined) out.perUserLimit = Math.max(1, Math.floor(Number(out.perUserLimit) || 1));
    for (const f of ['validFrom', 'validUntil']) {
        if (out[f] === '' || out[f] === null) out[f] = null;
        else if (out[f] !== undefined) {
            const d = new Date(out[f]);
            if (Number.isNaN(d.getTime())) throw new CouponError('Invalid date');
            out[f] = d;
        }
    }
    const from = out.validFrom !== undefined ? out.validFrom : existing?.validFrom;
    const until = out.validUntil !== undefined ? out.validUntil : existing?.validUntil;
    if (from && until && until < from) throw new CouponError('"Valid until" must be after "valid from"');
    if (out.cityIds !== undefined) out.cityIds = (Array.isArray(out.cityIds) ? out.cityIds : []).filter((c) => mongoose.Types.ObjectId.isValid(String(c)));
    for (const f of ['firstOrderOnly', 'isPublic', 'isActive']) if (out[f] !== undefined) out[f] = Boolean(out[f]);
    // ACM-19: a percent coupon cannot promise more than the platform ceiling (checkout caps it per city as well).
    if (type === 'percent') {
        const { maxDiscountPct } = await couponSettings(null);
        if (value > maxDiscountPct) throw new CouponError(`The discount cannot be more than ${maxDiscountPct} % (ACM-19 ceiling)`, 'COUPON_OVER_CEILING');
    }
    return out;
};

export const listCouponsAdmin = async () => {
    const coupons = await DMBCoupon.find({}).sort({ createdAt: -1 }).lean();
    const stats = await DMBCouponRedemption.aggregate([
        { $match: { status: 'redeemed' } },
        { $group: { _id: { couponId: '$couponId', currency: '$currency' }, uses: { $sum: 1 }, discount: { $sum: '$discountAmount' } } }
    ]);
    const byCoupon = new Map();
    for (const s of stats) {
        const k = String(s._id.couponId);
        const cur = byCoupon.get(k) || { uses: 0, discounts: [] };
        cur.uses += s.uses;
        cur.discounts.push({ currency: s._id.currency, amount: r2(s.discount) });
        byCoupon.set(k, cur);
    }
    const { maxDiscountPct } = await couponSettings(null);
    return { coupons: coupons.map((c) => ({ ...c, stats: byCoupon.get(String(c._id)) || { uses: 0, discounts: [] } })), maxDiscountPct };
};

export const createCoupon = async (body, adminId) => {
    if (!body.code) throw new CouponError('Enter the coupon code');
    const data = await cleanBody({ type: 'percent', audience: 'both', ...body });
    if (await DMBCoupon.exists({ code: data.code })) throw new CouponError('A coupon with this code already exists', 'COUPON_EXISTS');
    return (await DMBCoupon.create({ ...data, createdBy: adminId, updatedBy: adminId })).toObject();
};

export const updateCoupon = async (id, body, adminId) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new CouponError('Coupon not found', 'NOT_FOUND');
    const existing = await DMBCoupon.findById(id).lean();
    if (!existing) throw new CouponError('Coupon not found', 'NOT_FOUND');
    const { code, ...rest } = body; // the code identifies a coupon customers may already hold: it cannot be renamed
    const data = await cleanBody(rest, existing);
    return DMBCoupon.findByIdAndUpdate(id, { $set: { ...data, updatedBy: adminId } }, { new: true }).lean();
};

/** A used coupon is kept for the record and switched off; an unused one is deleted. */
export const deleteCoupon = async (id) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new CouponError('Coupon not found', 'NOT_FOUND');
    const used = await DMBCouponRedemption.exists({ couponId: id, status: { $in: ['redeemed', 'reserved'] } });
    if (used) {
        await DMBCoupon.updateOne({ _id: id }, { $set: { isActive: false } });
        return { deleted: false, deactivated: true };
    }
    await DMBCoupon.deleteOne({ _id: id });
    return { deleted: true };
};
