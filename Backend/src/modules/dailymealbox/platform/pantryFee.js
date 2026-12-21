import mongoose from 'mongoose';

/**
 * Old home of the pantry delivery fee (what the customer pays per bag delivery). The fee now lives in Fee Management
 * (fees.service.js); this row is only read once to seed it.
 */
const pantryFeeSchema = new mongoose.Schema(
    {
        deliveryFeePerDelivery: { type: Number, default: 0, min: 0 },
        isActive: { type: Boolean, default: true },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_pantry_fee_settings', timestamps: true }
);

export const PantryFeeSettings = mongoose.models.PantryFeeSettings || mongoose.model('PantryFeeSettings', pantryFeeSchema);

/** Pantry delivery fee per bag delivery, from Fee Management (the old settings row above only seeds it). */
export const getPantryDeliveryFee = async ({ zoneId = null } = {}) => {
    const { getFeeSettings } = await import('./fees.service.js');
    return Math.round((Number((await getFeeSettings({ zoneId })).pantryDeliveryFee) || 0) * 100) / 100;
};

export const setPantryDeliveryFee = async (value, adminId = null) => {
    const { updateFeeSettings } = await import('./fees.service.js');
    return updateFeeSettings({ pantryDeliveryFee: value }, adminId);
};
