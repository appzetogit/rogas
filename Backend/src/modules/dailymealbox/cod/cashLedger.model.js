import mongoose from 'mongoose';
import { platformCurrencySync } from '../../payments/payments.settings.js';

/**
 * Cash a driver holds from cash-on-delivery subscriptions (PRD §8.6). One row per movement; the balance is the sum of
 * `amount` for the driver, never a stored counter, so it cannot drift:
 *   collected  +amount  the driver took cash at the door (one row per delivery)
 *   deposited  -amount  the driver handed cash to the platform (hub / bank transfer recorded by the Accountant, or paid online)
 *   netted     -amount  the cash was settled against the driver's earnings at payout time
 *   adjustment ±amount  a correction by Super Admin (always with a note)
 * `key` makes every movement exactly-once (a double tap or a replayed request cannot count the same cash twice).
 */
const cashLedgerSchema = new mongoose.Schema(
    {
        driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner', required: true, index: true },
        type: { type: String, enum: ['collected', 'deposited', 'netted', 'adjustment'], required: true },
        amount: { type: Number, required: true },
        currency: { type: String, default: platformCurrencySync },
        orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'DMBDailyOrder', default: null, index: true },
        key: { type: String, required: true, unique: true },
        method: { type: String, default: '' },
        note: { type: String, default: '', maxlength: 500 },
        recordedBy: {
            role: { type: String, default: '' },
            id: { type: mongoose.Schema.Types.ObjectId, default: null },
            email: { type: String, default: '' }
        }
    },
    { collection: 'dmb_cash_ledger', timestamps: true }
);

cashLedgerSchema.index({ driverId: 1, createdAt: -1 });

export const DMBCashLedger = mongoose.model('DMBCashLedger', cashLedgerSchema);
