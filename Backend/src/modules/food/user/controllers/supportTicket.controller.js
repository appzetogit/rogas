import mongoose from 'mongoose';
import { AdminComplaint } from '../../admin/models/complaint.model.js';
import { sendResponse, sendError } from '../../../../utils/response.js';

const categoryMap = {
    'Delivery Delay': 'late_delivery',
    'Missing / Wrong Items': 'missing_item',
    'Food Quality Issue': 'quality',
    'Payment / Billing Issue': 'payment',
    'App Bug / Tech Support': 'other',
    'Other': 'other'
};

/**
 * Finds one of the customer's own orders for a complaint: subscription meals, single meals / pre-orders, pantry orders
 * and older food orders, by database id or by the order number shown in the app. Returns null when it is not theirs.
 */
async function findCustomerOrder(userId, rawRef) {
    const ref = String(rawRef || '').trim().replace(/^#/, '');
    if (!ref) return null;
    const uid = new mongoose.Types.ObjectId(userId);
    const byId = mongoose.Types.ObjectId.isValid(ref) && String(new mongoose.Types.ObjectId(ref)) === ref.toLowerCase();
    const match = (numberField) => (byId ? { _id: new mongoose.Types.ObjectId(ref), userId: uid } : { [numberField]: ref, userId: uid });
    const [{ DMBDailyOrder }, { DMBOneTimeOrder }, { PantryOrder }, { FoodOrder }] = await Promise.all([
        import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js'),
        import('../../../dailymealbox/orders/orders.models.js'),
        import('../../restaurant/models/pantryOrder.model.js'),
        import('../../orders/models/order.model.js')
    ]);
    const daily = await DMBDailyOrder.findOne(match('orderId')).select('orderId vendorId dispatch deliveryAddress').lean();
    if (daily) return { id: daily._id, number: daily.orderId || '', vendorId: daily.vendorId, driverId: daily.dispatch?.deliveryPartnerId || null, city: daily.deliveryAddress?.city || '' };
    const single = await DMBOneTimeOrder.findOne(match('ref')).select('ref vendorId deliveryAddress dailyOrderId').lean();
    if (single) {
        const placed = single.dailyOrderId ? await DMBDailyOrder.findById(single.dailyOrderId).select('dispatch').lean() : null;
        return { id: single._id, number: single.ref || '', vendorId: single.vendorId, driverId: placed?.dispatch?.deliveryPartnerId || null, city: single.deliveryAddress?.city || '' };
    }
    const pantry = await PantryOrder.findOne(match('orderId')).select('orderId vendorId dailyDeliveries deliveryAddress').lean();
    if (pantry) {
        const driverId = (pantry.dailyDeliveries || []).map((d) => d.driverId).find(Boolean) || null;
        return { id: pantry._id, number: pantry.orderId || '', vendorId: pantry.vendorId, driverId, city: pantry.deliveryAddress?.city || '' };
    }
    const food = await FoodOrder.findOne(match('orderId')).select('orderId restaurantId dispatch deliveryAddress').lean();
    if (food) return { id: food._id, number: food.orderId || '', vendorId: food.restaurantId, driverId: food.dispatch?.deliveryPartnerId || null, city: food.deliveryAddress?.city || '' };
    return null;
}

export async function createSupportTicketController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const body = req.body || {};
        const type = String(body.type || '').trim();
        const issueType = String(body.issueType || '').trim();
        const description = String(body.description || '').trim();
        const image = String(body.image || '').trim();

        if (!['order', 'restaurant', 'other'].includes(type)) {
            return sendError(res, 400, 'Invalid ticket type');
        }
        if (!issueType) return sendError(res, 400, 'issueType required');
        if (!description) return sendError(res, 400, 'description required');

        const autoEscalateAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
        const doc = {
            customerId: new mongoose.Types.ObjectId(userId),
            subject: issueType,
            message: description,
            proofPhotos: image ? [image] : [],
            category: categoryMap[issueType] || 'other',
            autoEscalateAt,
            status: 'open',
            statusTrail: [{
                status: 'open',
                changedByName: 'Customer',
                note: 'Complaint created via Customer Panel',
                at: new Date()
            }]
        };

        if (type === 'order') {
            if (!String(body.orderId || '').trim()) return sendError(res, 400, 'Please choose the order this complaint is about');
            const order = await findCustomerOrder(userId, body.orderId);
            if (!order) return sendError(res, 404, 'We could not find this order in your account. Please check the order number.');
            doc.orderId = order.id;
            doc.orderNumber = order.number;
            doc.vendorId = order.vendorId || null;
            doc.driverId = order.driverId || null;
            doc.city = order.city || '';
        }

        if (type === 'restaurant') {
            if (!body.restaurantId || !mongoose.Types.ObjectId.isValid(body.restaurantId)) {
                return sendError(res, 400, 'restaurantId required');
            }
            doc.vendorId = new mongoose.Types.ObjectId(body.restaurantId);
        }

        const created = await AdminComplaint.create(doc);

        let populated = null;
        try {
            populated = await AdminComplaint.findById(created._id)
                .populate('customerId', 'name phone email')
                .populate('vendorId', 'restaurantName')
                .populate('driverId', 'name phone')
                .lean();
        } catch (popErr) {
            console.error('Failed to populate complaint details:', popErr);
        }

        // Emit Socket event to admin room for real-time update
        try {
            const { getIO } = await import('../../../../config/socket.js');
            const io = getIO();
            if (io && populated) {
                io.to('admin').emit('new_complaint', populated);
                io.to('admin').emit('play_notification_sound', { type: 'complaint' });
            }
        } catch (socketErr) {
            console.error('Failed to emit complaint socket event:', socketErr);
        }

        const formattedTicket = {
            _id: created._id,
            ref: created.complaintRef || '',
            orderNumber: created.orderNumber || '',
            issueType: created.subject || 'Other',
            description: created.message || '',
            orderId: created.orderId || null,
            image: created.proofPhotos && created.proofPhotos.length > 0 ? created.proofPhotos[0] : '',
            adminResponse: created.customerResponseMessage || '',
            status: created.status,
            createdAt: created.createdAt,
            updatedAt: created.updatedAt
        };

        return sendResponse(res, 201, 'Ticket created', { ticket: formattedTicket });
    } catch (e) {
        next(e);
    }
}

export async function listMySupportTicketsController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const limit = Math.min(Math.max(parseInt(req.query?.limit, 10) || 20, 1), 50);
        const page = Math.max(parseInt(req.query?.page, 10) || 1, 1);
        const skip = (page - 1) * limit;

        const [complaints, total] = await Promise.all([
            AdminComplaint.find({ customerId: new mongoose.Types.ObjectId(userId) })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            AdminComplaint.countDocuments({ customerId: new mongoose.Types.ObjectId(userId) })
        ]);

        const tickets = complaints.map(c => ({
            _id: c._id,
            ref: c.complaintRef || '',
            orderNumber: c.orderNumber || '',
            issueType: c.subject || 'Other',
            description: c.message || '',
            orderId: c.orderId || null,
            image: c.proofPhotos && c.proofPhotos.length > 0 ? c.proofPhotos[0] : '',
            adminResponse: c.customerResponseMessage || '',
            status: c.status,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt
        }));

        return sendResponse(res, 200, 'Tickets fetched', { tickets, total, page, limit });
    } catch (e) {
        next(e);
    }
}
