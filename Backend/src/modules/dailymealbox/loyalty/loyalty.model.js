import mongoose from 'mongoose';

/**
 * Reward points ledger. FoodUser.loyaltyPoints is the balance; every change to it writes one row here.
 *   earn     +points  a meal box was delivered (source.kind 'delivery', refId = daily order id)
 *   redeem   -points  spent at checkout; status held (payment open) → applied (paid) | released (payment failed)
 *   release  +points  a held redemption given back because its payment failed or expired
 *   recharge -points  a released redemption taken again because its payment succeeded after all
 *   adjust   ±points  changed by an admin, with a note
 * `uniqueKey` makes earning and redeeming exactly-once per order / checkout.
 */
const loyaltyTransactionSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodUser', required: true, index: true },
        type: { type: String, enum: ['earn', 'redeem', 'release', 'recharge', 'adjust'], required: true },
        points: { type: Number, required: true },
        balanceAfter: { type: Number, default: null },
        status: { type: String, enum: ['held', 'applied', 'released', null], default: null },
        source: {
            kind: { type: String, enum: ['delivery', 'subscription', 'one_time_order', 'admin', 'welcome', 'profile_complete', 'first_subscription'], required: true },
            refId: { type: String, default: '' },
            label: { type: String, default: '' }
        },
        amount: { type: Number, default: 0 },
        currency: { type: String, default: '' },
        note: { type: String, default: '', maxlength: 300 },
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null },
        adminEmail: { type: String, default: '' },
        uniqueKey: { type: String, default: undefined }
    },
    { collection: 'dmb_loyalty_transactions', timestamps: true }
);
loyaltyTransactionSchema.index({ uniqueKey: 1 }, { unique: true, sparse: true });
loyaltyTransactionSchema.index({ userId: 1, createdAt: -1 });
loyaltyTransactionSchema.index({ type: 1, createdAt: -1 });

export const DMBLoyaltyTransaction = mongoose.model('DMBLoyaltyTransaction', loyaltyTransactionSchema);
