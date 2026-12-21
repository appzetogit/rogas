import mongoose from 'mongoose';

/**
 * Coupon / promo codes for subscriptions (Admin Controls Matrix ACM-19): customers at subscription checkout and offices
 * when they buy meal plans for employees. A coupon discounts the MEALS of the order (never delivery, surcharges or the
 * platform fee), after the plan / family / trial / annual discounts, and VAT is charged on the discounted price.
 *
 *   type 'percent'  value % off the meals, optionally capped at maxDiscountAmount per order
 *   type 'fixed'    value off the meals of the whole order, in `currency` (only valid for orders in that currency)
 */
const couponSchema = new mongoose.Schema(
    {
        code: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 30 },
        description: { type: String, default: '', trim: true, maxlength: 200 },
        type: { type: String, enum: ['percent', 'fixed'], required: true },
        value: { type: Number, required: true, min: 0 },
        /** Fixed coupons only: the currency the amount is in. */
        currency: { type: String, default: null, uppercase: true, trim: true },
        /** Percent coupons: the most one order may save (in the order's currency); null = no cap. */
        maxDiscountAmount: { type: Number, default: null, min: 0 },
        /** The order's meals (after other discounts, before VAT) must reach this; 0 = no minimum. */
        minOrderAmount: { type: Number, default: 0, min: 0 },
        /** Who may use it. */
        audience: { type: String, enum: ['customer', 'office', 'both'], default: 'both' },
        /** Cities where it works; empty = everywhere. */
        cityIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'AdminCity' }],
        validFrom: { type: Date, default: null },
        validUntil: { type: Date, default: null },
        /** Uses allowed in total / per customer or company; null = unlimited. */
        usageLimit: { type: Number, default: null, min: 1 },
        perUserLimit: { type: Number, default: 1, min: 1 },
        /** Only for a customer's or company's first paid order. */
        firstOrderOnly: { type: Boolean, default: false },
        /** Listed under "Available coupons" at checkout; otherwise it works only when the code is typed. */
        isPublic: { type: Boolean, default: true },
        isActive: { type: Boolean, default: true },
        /** Confirmed uses (payments that went through). */
        usedCount: { type: Number, default: 0, min: 0 },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_coupons', timestamps: true }
);

/**
 * One use of a coupon. `reserved` while the payment is open (counts towards the limits so two checkouts cannot both take
 * the last use), `redeemed` once paid, `released` if the payment failed or was abandoned.
 */
const redemptionSchema = new mongoose.Schema(
    {
        couponId: { type: mongoose.Schema.Types.ObjectId, ref: 'DMBCoupon', required: true, index: true },
        code: { type: String, required: true },
        kind: { type: String, enum: ['customer', 'office'], required: true },
        /** The customer (FoodUser) or the office account. */
        ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
        refType: { type: String, enum: ['subscription', 'office_payment', 'one_time_order', 'pantry_order'], required: true },
        refId: { type: String, required: true },
        discountAmount: { type: Number, default: 0 },
        currency: { type: String, default: null },
        status: { type: String, enum: ['reserved', 'redeemed', 'released'], default: 'reserved', index: true },
        redeemedAt: { type: Date, default: null },
        releasedAt: { type: Date, default: null },
        note: { type: String, default: '' }
    },
    { collection: 'dmb_coupon_redemptions', timestamps: true }
);
redemptionSchema.index({ refType: 1, refId: 1 }, { unique: true });

export const DMBCoupon = mongoose.models.DMBCoupon || mongoose.model('DMBCoupon', couponSchema);
export const DMBCouponRedemption = mongoose.models.DMBCouponRedemption || mongoose.model('DMBCouponRedemption', redemptionSchema);
