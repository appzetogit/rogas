import mongoose from 'mongoose';

/**
 * A delivery zone's own customer delivery fee (set in admin Fee Management). A zone without a row pays the platform
 * delivery fee. The fee rules themselves live in fees.service.js; this file keeps the model and the names older code
 * imports.
 */
const zoneDeliveryFeeSchema = new mongoose.Schema(
    {
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodZone', required: true, unique: true },
        feePerOrder: { type: Number, required: true, min: 0 },
        isActive: { type: Boolean, default: true },
        note: { type: String, default: '', trim: true },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_zone_delivery_fees', timestamps: true }
);

export const DMBZoneDeliveryFee = mongoose.model('DMBZoneDeliveryFee', zoneDeliveryFeeSchema);

/** Customer delivery fee per delivery in a zone: { fee, source: 'zone' | 'platform' }. */
export const deliveryFeeForZone = async (zoneId) => (await import('./fees.service.js')).deliveryFeeForZone(zoneId);

/** Customer delivery fee for one delivery (zone and slot). Slots no longer have their own fee. */
export const deliveryFeeFor = async ({ zoneId }) => deliveryFeeForZone(zoneId);
