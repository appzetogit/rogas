import mongoose from 'mongoose';

const pantryOrderItemSchema = new mongoose.Schema({
    pantryItemId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'PantryItem',
        required: true
    },
    title: {
        type: String,
        required: true
    },
    price: {
        type: Number,
        required: true
    },
    quantity: {
        type: Number,
        required: true,
        min: 1
    }
}, { _id: false });

const pantryOrderSchema = new mongoose.Schema(
    {
        orderId: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodUser',
            required: true,
            index: true
        },
        vendorId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'FoodRestaurant',
            required: true,
            index: true
        },
        items: [pantryOrderItemSchema],
        deliveryDates: [{
            type: String, // format YYYY-MM-DD
            required: true
        }],
        deliverySlots: [{
            type: String,
            required: true
        }],
        /** Note from the customer for the shop and the driver (allergies, gate code, where to leave the bag). */
        customerNote: { type: String, default: '', maxlength: 300 },
        deliveryAddress: {
            street: { type: String, required: true },
            city: { type: String, required: true },
            state: { type: String, required: true },
            pincode: { type: String },
            label: { type: String },
            /** Flat, floor, door code: what the driver reads at the door (older orders have it inside street). */
            additionalDetails: { type: String, default: '' },
            location: {
                type: { type: String, enum: ['Point'], default: 'Point' },
                coordinates: { type: [Number], required: true }
            }
        },
        pricing: {
            itemsTotal: { type: Number, required: true },
            deliveryFee: { type: Number, required: true },
            foodVatPercent: { type: Number, default: 0 },
            foodVatAmount: { type: Number, default: 0 },
            platformFee: { type: Number, default: 0 },
            /** Flat, once per slot: bags that come from another sub-zone of the city through its hub. */
            crossZoneSurcharge: { type: Number, default: 0 },
            /** VAT on this order's delivery fee (and cross-zone surcharge) at the city's delivery rate. */
            deliveryVatPercent: { type: Number, default: 0 },
            deliveryVatAmount: { type: Number, default: 0 },
            /** Coupon (ACM-19): taken off itemsTotal before VAT; this order's share of the cart's discount. */
            couponCode: { type: String, default: '' },
            couponDiscount: { type: Number, default: 0 },
            total: { type: Number, required: true },
            /** The currency every amount above is in: the shop's city currency, stored when the order is created. */
            currency: { type: String, default: null, uppercase: true, trim: true }
        },
        /** The customer's sub-zone (where the bags are delivered). Older orders have none: the shop's zone applies. */
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodZone', default: null, index: true },
        /** The shop is in another sub-zone than the customer: bags go through a hub. */
        crossZone: { type: Boolean, default: false },
        status: {
            type: String,
            enum: ['pending_payment', 'paid', 'cancelled'],
            default: 'pending_payment'
        },
        dailyDeliveries: [{
            date: { type: Date, required: true },
            dayOfWeek: { type: String, required: true },
            slot: { type: String, required: true },
            status: { type: String, enum: ['scheduled', 'preparing', 'ready', 'hub_transit', 'out_for_delivery', 'delivered', 'failed'], default: 'scheduled' },
            deliveryPin: { type: String },
            /** See DMBDailyOrder.bundleId: bags and meals of one stop share one PIN. */
            bundleId: { type: String, default: '' },
            deliveredAt: { type: Date },
            /** Driver pay for this bag, credited once when the driver confirms the drop. */
            paymentConfirmed: { type: Boolean, default: false },
            riderEarning: { type: Number, default: 0 },
            earningBreakdown: { type: mongoose.Schema.Types.Mixed, default: undefined },
            gpsMismatch: { type: Boolean, default: false },
            proofMethod: { type: String, default: '' },
            driverId: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodDeliveryPartner' },
            /** DA-07 failed delivery and what happened to the bag (Amendment v2 Gap P). */
            failure: {
                reason: { type: String, default: '' },
                disposition: { type: String, enum: ['held_by_driver', 'returned_to_vendor', 'left_with_neighbour', 'returned_to_shop', ''], default: '' },
                note: { type: String, default: '' },
                photoUrl: { type: String, default: '' },
                reportedAt: { type: Date, default: null }
            },
            /** returned_to_shop → the shop partner can restock the items (FP-03/VM-04). */
            returnStatus: { type: String, enum: ['none', 'returned_to_shop', 'restocked'], default: 'none' },
            restockedAt: { type: Date, default: null }
        }],
        paymentId: { type: String },
        paymentOrderId: { type: String },
        paymentStatus: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
        weekStartDate: { 
            type: Date,
            required: true,
            index: true
        }
    },
    {
        collection: 'food_pantry_orders',
        timestamps: true
    }
);

pantryOrderSchema.index({ 'deliveryAddress.location': '2dsphere' });
pantryOrderSchema.index({ vendorId: 1, weekStartDate: 1 });

export const PantryOrder = mongoose.model('PantryOrder', pantryOrderSchema);
