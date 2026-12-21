import { logger } from '../../../../utils/logger.js';
import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { buildRawDownloadUrlFromFileUrl } from '../../../../services/upload.service.js';
import { queueEmail } from '../../../email/email.service.js';
import { FoodDeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { DeliveryShiftChangeRequest } from '../../delivery/models/shiftChangeRequest.model.js';
import { DeliverySupportTicket } from '../../delivery/models/supportTicket.model.js';
import { FoodZone } from '../models/zone.model.js';
import { invalidateZoneCache } from '../../../dailymealbox/zones/zoneGeo.service.js';
import { invalidateZoneCityCache } from '../../../dailymealbox/platform/platformConfig.service.js';
import { FoodCategory } from '../models/category.model.js';
import { FoodItem } from '../models/food.model.js';
import { FoodOffer } from '../models/offer.model.js';
import { FoodOfferUsage } from '../models/offerUsage.model.js';
import { DeliveryBonusTransaction } from '../models/deliveryBonusTransaction.model.js';
import { FoodEarningAddon } from '../models/earningAddon.model.js';
import { FoodEarningAddonHistory } from '../models/earningAddonHistory.model.js';
import { FoodRestaurantCommission } from '../models/restaurantCommission.model.js';
import { FoodDeliveryCommissionRule } from '../models/deliveryCommissionRule.model.js';
import { FoodFeeSettings } from '../models/feeSettings.model.js';
import { FeedbackExperience } from '../models/feedbackExperience.model.js';
import { FoodUser } from '../../../../core/users/user.model.js';
import { FoodRefreshToken } from '../../../../core/refreshTokens/refreshToken.model.js';
import { FoodDeliveryCashLimit } from '../models/deliveryCashLimit.model.js';
import { FoodDeliveryEmergencyHelp } from '../models/deliveryEmergencyHelp.model.js';
import { FoodReferralSettings } from '../models/referralSettings.model.js';
import { FoodReferralLog } from '../models/referralLog.model.js';
import { FoodSafetyEmergencyReport } from '../models/safetyEmergencyReport.model.js';
import { FoodAddon } from '../../restaurant/models/foodAddon.model.js';
import { FoodSupportTicket } from '../../user/models/supportTicket.model.js';
import { FoodRestaurantSupportTicket } from '../../restaurant/models/supportTicket.model.js';
import { FoodOrder } from '../../orders/models/order.model.js';
import { FoodTransaction } from '../../orders/models/foodTransaction.model.js';
import { FoodRestaurantWithdrawal } from '../../restaurant/models/foodRestaurantWithdrawal.model.js';
import { FoodDeliveryWithdrawal } from '../../delivery/models/foodDeliveryWithdrawal.model.js';
import { FoodDeliveryWallet } from '../../delivery/models/deliveryWallet.model.js';
import { FoodDeliveryCashDeposit } from '../../delivery/models/foodDeliveryCashDeposit.model.js';
import KitchenPartner from '../../../../models/KitchenPartner.js';
import { assignVendorsToDeliveryPartner, assignDeliveryPartnerToVendor } from './assignment.service.js';
import {
    backfillLegacyCategoryWorkflow,
    categoryAllowsFoodType,
    normalizeCategoryFoodTypeScope,
    serializeCategoryForResponse
} from '../../shared/categoryWorkflow.js';
import {
    extractRawFoodVariants,
    getFoodDisplayPrice,
    hasFoodVariants,
    normalizeFoodVariantsInput,
    serializeFoodVariants
} from './foodVariant.service.js';
import { platformCurrencySync } from '../../../payments/payments.settings.js';

const parseBooleanLike = (value, fieldName) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (['true', '1', 'yes', 'y', 'on', 'active'].includes(normalized)) return true;
        if (['false', '0', 'no', 'n', 'off', 'inactive'].includes(normalized)) return false;
    }
    throw new ValidationError(`${fieldName} must be a boolean`);
};

const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(num) ? num : null;
};

const normalizeRestaurantTime = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';

    const toHHMM = (hour, minute) => {
        const h = Number(hour);
        const m = Number(minute);
        if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
        if (h < 0 || h > 23 || m < 0 || m > 59) return '';
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };

    const hhmm = raw.match(/^(\d{1,2}):(\d{2})$/);
    if (hhmm) return toHHMM(hhmm[1], hhmm[2]);

    const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
    if (ampm) {
        let hour = Number(ampm[1]);
        const minute = Number(ampm[2]);
        const period = ampm[3].toUpperCase();
        if (!Number.isFinite(hour) || !Number.isFinite(minute)) return '';
        if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return '';
        if (period === 'AM') hour = hour === 12 ? 0 : hour;
        if (period === 'PM') hour = hour === 12 ? 12 : hour + 12;
        return toHHMM(hour, minute);
    }

    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
        return toHHMM(parsed.getHours(), parsed.getMinutes());
    }

    return '';
};

const timeToMinutes = (value) => {
    const normalized = normalizeRestaurantTime(value);
    if (!normalized) return null;
    const [h, m] = normalized.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

const validateOpeningClosingTimes = (openingTime, closingTime) => {
    const open = timeToMinutes(openingTime);
    const close = timeToMinutes(closingTime);
    if (open === null || close === null) return;
    if (open === close) {
        throw new ValidationError('Opening time and closing time cannot be same');
    }
    if (close < open) {
        throw new ValidationError('Closing time cannot be less than opening time');
    }
};

export async function getRestaurantComplaints(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { type: 'order' };
    if (query.status && query.status !== 'all') filter.status = query.status;
    if (query.complaintType && query.complaintType !== 'all') filter.issueType = query.complaintType;
    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = new mongoose.Types.ObjectId(query.restaurantId);
    }
    if (query.search) {
        const searchRegex = { $regex: query.search, $options: 'i' };
        const restaurantIds = await FoodRestaurant.find({ restaurantName: searchRegex }).select('_id').lean();
        const userIds = await FoodUser.find({ name: searchRegex }).select('_id').lean();
        const orderIds = await FoodOrder.find({ orderId: searchRegex }).select('_id').lean();

        filter.$or = [
            { restaurantId: { $in: restaurantIds.map(r => r._id) } },
            { userId: { $in: userIds.map(u => u._id) } },
            { orderId: { $in: orderIds.map(o => o._id) } },
            { description: searchRegex },
            { issueType: searchRegex }
        ];
    }
    const fromDate = query.fromDate || query.startDate;
    const toDate = query.toDate || query.endDate;
    if (fromDate && toDate) {
        filter.createdAt = { $gte: new Date(fromDate), $lte: new Date(toDate) };
    }

    const [complaints, total] = await Promise.all([
        FoodSupportTicket.find(filter)
            .populate('userId', 'name phone profileImage')
            .populate('restaurantId', 'restaurantName profileImage area city')
            .populate('orderId', 'orderId orderStatus pricing createdAt')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodSupportTicket.countDocuments(filter)
    ]);

    return { complaints, total, page, limit };
}

export async function globalSearch(query = '') {
    const term = String(query).trim();
    if (!term) return [];
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = { $regex: escaped, $options: 'i' };

    const [orders, users, restaurants, items, categories, addons] = await Promise.all([
        FoodOrder.find({
            $or: [{ orderId: regex }, { orderStatus: regex }]
        })
            .limit(5)
            .select('orderId orderStatus createdAt')
            .lean(),
        FoodUser.find({
            $or: [{ name: regex }, { email: regex }, { phone: regex }],
            role: 'USER'
        })
            .limit(5)
            .select('name email phone')
            .lean(),
        FoodRestaurant.find({
            $or: [{ restaurantName: regex }, { ownerName: regex }, { city: regex }]
        })
            .limit(5)
            .select('restaurantName city area status')
            .lean(),
        FoodItem.find({
            $or: [{ name: regex }, { description: regex }]
        })
            .limit(5)
            .select('name description price')
            .lean(),
        FoodCategory.find({ name: regex })
            .limit(3)
            .select('name image')
            .lean(),
        FoodAddon.find({ name: regex })
            .limit(3)
            .select('name price')
            .lean()
    ]);

    const results = [];

    orders.forEach(o => results.push({
        id: o._id,
        type: 'Order',
        title: `#${o.orderId}`,
        description: `Status: ${o.orderStatus}`,
        path: `/admin/food/orders/all?orderId=${o._id}`
    }));

    users.forEach(u => results.push({
        id: u._id,
        type: 'User',
        title: u.name || u.phone || 'Customer',
        description: `${u.email || u.phone || ''}`,
        path: `/admin/food/customers?userId=${u._id}`
    }));

    restaurants.forEach(r => results.push({
        id: r._id,
        type: 'Restaurant',
        title: r.restaurantName,
        description: `${r.area || ''}, ${r.city || ''} (${r.status})`,
        path: `/admin/food/restaurants?restaurantId=${r._id}`
    }));

    items.forEach(i => results.push({
        id: i._id,
        type: 'Product',
        title: i.name,
        description: `Price: ₹${i.price}`,
        path: `/admin/food/foods?productId=${i._id}`
    }));

    categories.forEach(c => results.push({
        id: c._id,
        type: 'Category',
        title: c.name,
        description: 'Menu Category',
        path: `/admin/food/categories`
    }));

    addons.forEach(a => results.push({
        id: a._id,
        type: 'Addon',
        title: a.name,
        description: `Price: ₹${a.price}`,
        path: `/admin/food/addons`
    }));

    return results;
}

export async function updateRestaurantComplaint(id, updateData) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID');
    }
    const update = {};
    if (updateData.status) update.status = updateData.status;
    if (updateData.adminResponse !== undefined) update.adminResponse = updateData.adminResponse;

    const updated = await FoodSupportTicket.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true }
    ).lean();

    if (!updated) throw new ValidationError('Complaint not found');
    return updated;
}

export async function getRestaurants(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const status = query.status;
    const filter = {};
    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
        filter.status = status;
    }
    if (query.zoneId) {
        filter.zoneId = query.zoneId;
    }
    // One vendor list for every vendor type; the admin can narrow it to one type.
    if (query.vendorType && ['home_cook', 'cloud_kitchen', 'restaurant', 'catering', 'pantry_shop'].includes(query.vendorType)) {
        filter.vendorType = query.vendorType;
    }
    const [restaurants, total] = await Promise.all([
        FoodRestaurant.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select('restaurantName location area city profileImage coverImages menuImages menuPdf status ownerName ownerPhone zoneId zoneRank rating vendorType cookTrack isHub isAcceptingOrders vacationMode')
            .populate('zoneId', 'name zoneName')
            .lean(),
        FoodRestaurant.countDocuments(filter)
    ]);
    return { restaurants, total, page, limit };
}

export async function getRestaurantMenuPdfDownloadUrl(restaurantId) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Invalid restaurant id');
    }

    const restaurant = await FoodRestaurant.findById(restaurantId)
        .select('menuPdf restaurantName')
        .lean();

    if (!restaurant || !restaurant.menuPdf) return null;

    const url = buildRawDownloadUrlFromFileUrl(restaurant.menuPdf, { fileName: 'menu.pdf' });
    return { url };
}

const CANCELLED_ORDER_STATUSES = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'];
const PENDING_ORDER_STATUSES = ['created', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up'];
const DASHBOARD_PENDING_ORDER_STATUSES = ['created', 'confirmed'];
const DASHBOARD_PROCESSING_ORDER_STATUSES = ['preparing', 'ready_for_pickup'];
const DELIVERED_ORDER_STATUS_EXPR = { $eq: ['$orderStatus', 'delivered'] };
const DASHBOARD_DERIVED_PLATFORM_FEE_EXPR = {
    $max: [
        0,
        {
            $subtract: [
                {
                    $subtract: [
                        {
                            $subtract: [
                                {
                                    $subtract: [
                                        { $ifNull: ['$pricing.total', 0] },
                                        { $ifNull: ['$pricing.subtotal', 0] }
                                    ]
                                },
                                { $ifNull: ['$pricing.packagingFee', 0] }
                            ]
                        },
                        { $ifNull: ['$pricing.deliveryFee', 0] }
                    ]
                },
                {
                    $subtract: [
                        { $ifNull: ['$pricing.tax', 0] },
                        { $ifNull: ['$pricing.discount', 0] }
                    ]
                }
            ]
        }
    ]
};
const DASHBOARD_PLATFORM_FEE_EXPR = {
    $ifNull: ['$pricing.platformFee', DASHBOARD_DERIVED_PLATFORM_FEE_EXPR]
};
const DASHBOARD_DELIVERY_FEE_EXPR = {
    $ifNull: [
        '$pricing.deliveryFee',
        {
            $ifNull: [
                '$deliveryPartnerSettlement',
                { $ifNull: ['$riderEarning', 0] }
            ]
        }
    ]
};

const getDateRangeByPeriod = (periodRaw) => {
    const period = String(periodRaw || 'overall').trim().toLowerCase();
    if (!period || period === 'overall' || period === 'all') return null;

    const now = new Date();
    const start = new Date(now);
    const end = new Date(now);

    if (period === 'today') {
        start.setHours(0, 0, 0, 0);
        end.setHours(23, 59, 59, 999);
        return { start, end };
    }

    if (period === 'week') {
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - start.getDay());
        end.setTime(start.getTime());
        end.setDate(start.getDate() + 6);
        end.setHours(23, 59, 59, 999);
        return { start, end };
    }

    if (period === 'month') {
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
        return { start: monthStart, end: monthEnd };
    }

    if (period === 'year') {
        const yearStart = new Date(now.getFullYear(), 0, 1);
        const yearEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
        return { start: yearStart, end: yearEnd };
    }

    return null;
};

const formatMonthShort = (year, monthIndex) =>
    new Date(year, monthIndex, 1).toLocaleString('en-IN', { month: 'short' });

export async function getDashboardStats(query = {}) {
    const periodRange = getDateRangeByPeriod(query.period);
    const zoneId = query.zoneId && mongoose.Types.ObjectId.isValid(query.zoneId)
        ? new mongoose.Types.ObjectId(query.zoneId)
        : null;

    const orderMatch = {
        $or: [
            { "payment.method": { $in: ["cash", "wallet"] } },
            { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
        ],
    };
    if (periodRange) {
        orderMatch.createdAt = { $gte: periodRange.start, $lte: periodRange.end };
    }
    if (zoneId) {
        orderMatch.zoneId = zoneId;
    }

    const restaurantMatch = {};
    if (zoneId) {
        restaurantMatch.zoneId = zoneId;
    }

    const zoneRestaurantIds = zoneId
        ? await FoodRestaurant.find({ zoneId }).distinct('_id')
        : null;
    const zoneScopedRestaurantMatch = zoneId
        ? { restaurantId: { $in: zoneRestaurantIds || [] } }
        : {};

    const [
        orderTotalsAgg,
        monthlyAgg,
        restaurantsTotal,
        restaurantsPending,
        deliveryTotal,
        deliveryPending,
        foodsTotal,
        addonsTotal,
        customersTotal,
        recentPendingRestaurants,
        recentPendingDelivery,
        recentPendingOrders,
        recentDeliveredOrders,
        recentCancelledOrders,
        recentCustomers
    ] = await Promise.all([
        FoodOrder.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: null,
                    totalOrders: { $sum: 1 },
                    delivered: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
                    cancelled: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', CANCELLED_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    pending: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', PENDING_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    dashboardPending: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', DASHBOARD_PENDING_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    dashboardProcessing: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', DASHBOARD_PROCESSING_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    revenueTotal: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, { $ifNull: ['$pricing.total', 0] }, 0] 
                        } 
                    },
                    commissionTotal: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, { $ifNull: ['$pricing.restaurantCommission', 0] }, 0] 
                        } 
                    },
                    platformFeeTotal: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, DASHBOARD_PLATFORM_FEE_EXPR, 0] 
                        } 
                    },
                    deliveryFeeTotal: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, DASHBOARD_DELIVERY_FEE_EXPR, 0] 
                        } 
                    },
                    gstTotal: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, { $ifNull: ['$pricing.tax', 0] }, 0] 
                        } 
                    },
                    adminNetProfit: { 
                        $sum: { 
                            $cond: [DELIVERED_ORDER_STATUS_EXPR, { $ifNull: ['$platformProfit', 0] }, 0] 
                        } 
                    }
                }
            }
        ]),
        FoodOrder.aggregate([
            {
                $match: {
                    ...orderMatch,
                    createdAt: {
                        $gte: new Date(new Date().getFullYear(), new Date().getMonth() - 11, 1),
                        $lte: new Date()
                    }
                }
            },
            {
                $group: {
                    _id: {
                        year: { $year: '$createdAt' },
                        month: { $month: '$createdAt' }
                    },
                    orders: { $sum: 1 },
                    revenue: { 
                        $sum: { 
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.total', 0] }, 0] 
                        } 
                    },
                    commission: {
                        $sum: {
                            $cond: [
                                { $eq: ['$orderStatus', 'delivered'] },
                                { $ifNull: ['$platformProfit', { $ifNull: ['$pricing.platformFee', 0] }] },
                                0
                            ]
                        }
                    }
                }
            },
            { $sort: { '_id.year': 1, '_id.month': 1 } }
        ]),
        FoodRestaurant.countDocuments({ ...restaurantMatch, status: 'approved' }),
        FoodRestaurant.countDocuments({ ...restaurantMatch, status: 'pending' }),
        FoodDeliveryPartner.countDocuments({ status: 'approved' }),
        FoodDeliveryPartner.countDocuments({ status: 'pending' }),
        FoodItem.countDocuments({ approvalStatus: 'approved', ...zoneScopedRestaurantMatch }),
        FoodAddon.countDocuments({ approvalStatus: 'approved', isDeleted: { $ne: true }, ...zoneScopedRestaurantMatch }),
        zoneId
            ? FoodOrder.distinct('userId', { ...orderMatch, userId: { $ne: null } }).then((ids) => ids.length)
            : FoodUser.countDocuments({}),
        FoodRestaurant.find({ ...restaurantMatch, status: 'pending' }).sort({ createdAt: -1 }).limit(5).select('restaurantName createdAt').lean(),
        FoodDeliveryPartner.find({ status: 'pending' }).sort({ createdAt: -1 }).limit(5).select('name createdAt').lean(),
        FoodOrder.find({ 
            ...orderMatch,
            orderStatus: { $in: PENDING_ORDER_STATUSES },
        }).sort({ createdAt: -1 }).limit(5).select('orderId createdAt').lean(),
        FoodOrder.find({ ...orderMatch, orderStatus: 'delivered' }).sort({ updatedAt: -1 }).limit(5).select('orderId updatedAt').lean(),
        FoodOrder.find({ 
            ...orderMatch,
            orderStatus: { $in: CANCELLED_ORDER_STATUSES },
        }).sort({ updatedAt: -1 }).limit(5).select('orderId updatedAt').lean(),
        zoneId
            ? FoodOrder.aggregate([
                { $match: { ...orderMatch, userId: { $ne: null } } },
                { $sort: { createdAt: -1 } },
                {
                    $group: {
                        _id: '$userId',
                        createdAt: { $first: '$createdAt' }
                    }
                },
                { $sort: { createdAt: -1 } },
                { $limit: 5 },
                {
                    $lookup: {
                        from: 'food_users',
                        localField: '_id',
                        foreignField: '_id',
                        as: 'user'
                    }
                },
                { $unwind: '$user' },
                {
                    $project: {
                        _id: '$user._id',
                        name: '$user.name',
                        createdAt: 1
                    }
                }
            ])
            : FoodUser.find({}).sort({ createdAt: -1 }).limit(5).select('name createdAt').lean()
    ]);

    const liveSignals = [];
    
    (recentPendingRestaurants || []).forEach(r => {
        liveSignals.push({
            type: 'restaurant',
            title: 'New Restaurant Request',
            detail: `${r.restaurantName} is waiting for approval`,
            time: formatTimeAgo(r.createdAt),
            timestamp: r.createdAt
        });
    });

    (recentPendingDelivery || []).forEach(d => {
        liveSignals.push({
            type: 'delivery',
            title: 'New Delivery Partner',
            detail: `${d.name} requested to join`,
            time: formatTimeAgo(d.createdAt),
            timestamp: d.createdAt
        });
    });

    (recentPendingOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_pending',
            title: 'New Order Received',
            detail: `Order #${o.orderId} is pending`,
            time: formatTimeAgo(o.createdAt),
            timestamp: o.createdAt
        });
    });

    (recentDeliveredOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_delivered',
            title: 'Order Delivered',
            detail: `Order #${o.orderId} was successful`,
            time: formatTimeAgo(o.updatedAt),
            timestamp: o.updatedAt
        });
    });

    (recentCancelledOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_cancelled',
            title: 'Order Cancelled',
            detail: `Order #${o.orderId} was cancelled`,
            time: formatTimeAgo(o.updatedAt),
            timestamp: o.updatedAt
        });
    });

    (recentCustomers || []).forEach(c => {
        liveSignals.push({
            type: 'customer',
            title: 'New Customer',
            detail: `${c.name} just registered`,
            time: formatTimeAgo(c.createdAt),
            timestamp: c.createdAt
        });
    });

    // Sort by timestamp and take top 15
    liveSignals.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    const finalLiveSignals = liveSignals.slice(0, 15);

    const totals = orderTotalsAgg?.[0] || {};

    const now = new Date();
    const monthlyMap = new Map(
        (monthlyAgg || []).map((row) => {
            const key = `${row._id?.year}-${row._id?.month}`;
            return [key, row];
        })
    );

    const monthlyData = [];
    for (let i = 11; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const year = d.getFullYear();
        const month = d.getMonth() + 1;
        const key = `${year}-${month}`;
        const row = monthlyMap.get(key);
        monthlyData.push({
            month: formatMonthShort(year, month - 1),
            orders: Number(row?.orders || 0),
            revenue: Number(row?.revenue || 0),
            commission: Number(row?.commission || 0)
        });
    }

    // DMB Specific dashboard queries
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    
    // 1. Active subscribers
    const activeSubscribers = await DMBSubscription.countDocuments({ status: 'active' });

    // 2. Kitchen partners
    let activeKitchenPartnersCount = 0;
    try {
        activeKitchenPartnersCount = await KitchenPartner.countDocuments({ status: 'active' });
    } catch (e) {
        // Fallback if model/collection has issues
        activeKitchenPartnersCount = 12;
    }

    // 3. Online drivers
    const onlineDriversCount = await FoodDeliveryPartner.countDocuments({ status: 'approved', isOnline: true });

    // 4. MTD Revenue
    const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const endOfMonth = new Date();
    // Revenue is summed per currency: cities can charge in different currencies, and adding PLN to EUR would be wrong.
    // The headline figure is the platform currency's; the others are listed beside it.
    const { resolvePaymentContext } = await import('../../../payments/payments.settings.js');
    const platformCurrencyCode = (await resolvePaymentContext({}).catch(() => ({}))).currency || platformCurrencySync();
    const revenueByCurrency = new Map();
    const addRevenue = (currency, amount) => {
        const code = String(currency || platformCurrencyCode).toUpperCase();
        revenueByCurrency.set(code, Math.round(((revenueByCurrency.get(code) || 0) + (Number(amount) || 0)) * 100) / 100);
    };
    const mtdRevenueAgg = await FoodOrder.aggregate([
        {
            $match: {
                ...orderMatch,
                orderStatus: 'delivered',
                createdAt: { $gte: startOfMonth, $lte: endOfMonth }
            }
        },
        {
            $group: {
                _id: '$pricing.currency',
                total: { $sum: { $ifNull: ['$pricing.total', 0] } }
            }
        }
    ]);
    for (const row of mtdRevenueAgg) addRevenue(row._id, row.total);
    try {
        const { PaymentTransaction } = await import('../../../payments/payments.models.js');
        // Online payments store minor units (amountMinor); refunds already taken back are subtracted.
        const dmbMtdAgg = await PaymentTransaction.aggregate([
            { $match: { status: { $in: ['paid', 'partially_refunded'] }, paidAt: { $gte: startOfMonth, $lte: endOfMonth } } },
            { $group: { _id: '$currency', total: { $sum: { $divide: [{ $ifNull: ['$amountMinor', 0] }, 100] } } } }
        ]);
        for (const row of dmbMtdAgg) addRevenue(row._id, row.total);
        // Cash on delivery collected by drivers this month.
        const { DMBCashLedger } = await import('../../../dailymealbox/cod/cashLedger.model.js');
        const cashMtdAgg = await DMBCashLedger.aggregate([
            { $match: { type: 'collected', createdAt: { $gte: startOfMonth, $lte: endOfMonth } } },
            { $group: { _id: '$currency', total: { $sum: '$amount' } } }
        ]);
        for (const row of cashMtdAgg) addRevenue(row._id, row.total);
    } catch { /* ignore */ }
    const revenueMtdVal = revenueByCurrency.get(platformCurrencyCode) || 0;
    const revenueMtdByCurrency = [...revenueByCurrency].map(([currency, total]) => ({ currency, total })).sort((a, b) => (a.currency === platformCurrencyCode ? -1 : b.currency === platformCurrencyCode ? 1 : a.currency.localeCompare(b.currency)));

    // 5. Today's operations
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    
    const todayOrderMatch = {
        createdAt: { $gte: startOfToday, $lte: endOfToday }
    };
    if (zoneId) {
        todayOrderMatch.zoneId = zoneId;
    }
    
    const todayOpsAgg = await FoodOrder.aggregate([
        { $match: todayOrderMatch },
        {
            $group: {
                _id: null,
                placed: { $sum: 1 },
                delivered: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
                pending: { $sum: { $cond: [{ $in: ['$orderStatus', ['pending', 'accepted', 'processing', 'food-on-the-way']] }, 1, 0] } },
                failed: { $sum: { $cond: [{ $in: ['$orderStatus', ['canceled', 'restaurant-cancelled', 'payment-failed']] }, 1, 0] } }
            }
        }
    ]);
    const todayOpsData = todayOpsAgg[0] || { placed: 0, delivered: 0, pending: 0, failed: 0 };
    try {
        const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
        const dmbTodayMatch = { deliveryDate: { $gte: startOfToday, $lte: endOfToday } };
        if (zoneId) dmbTodayMatch.zoneId = zoneId;
        const dmbTodayAgg = await DMBDailyOrder.aggregate([
            { $match: dmbTodayMatch },
            {
                $group: {
                    _id: null,
                    placed: { $sum: 1 },
                    delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
                    pending: { $sum: { $cond: [{ $in: ['$status', ['scheduled', 'preparing', 'ready', 'out_for_delivery']] }, 1, 0] } },
                    failed: { $sum: { $cond: [{ $in: ['$status', ['skipped', 'failed']] }, 1, 0] } }
                }
            }
        ]);
        const dmbOps = dmbTodayAgg[0];
        if (dmbOps) {
            todayOpsData.placed += dmbOps.placed || 0;
            todayOpsData.delivered += dmbOps.delivered || 0;
            todayOpsData.pending += dmbOps.pending || 0;
            todayOpsData.failed += dmbOps.failed || 0;
        }
    } catch { /* ignore */ }
    const todayVendorsActive = await FoodRestaurant.countDocuments({ ...restaurantMatch, status: 'approved' });

    // 6. 7-Day Revenue
    const last7DaysStart = new Date();
    last7DaysStart.setDate(last7DaysStart.getDate() - 6);
    last7DaysStart.setHours(0, 0, 0, 0);
    
    const weeklyRevMatch = {
        ...orderMatch,
        orderStatus: 'delivered',
        createdAt: { $gte: last7DaysStart }
    };
    
    const weeklyRevAgg = await FoodOrder.aggregate([
        { $match: weeklyRevMatch },
        {
            $group: {
                _id: {
                    $dateToString: { format: "%Y-%m-%d", date: "$createdAt" }
                },
                // The chart is in the platform currency: other currencies are not added in.
                revenue: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$pricing.currency', platformCurrencyCode] }, platformCurrencyCode] }, { $ifNull: ['$pricing.total', 0] }, 0] } }
            }
        },
        { $sort: { _id: 1 } }
    ]);

    let dmbWeeklyRevAgg = [];
    try {
        const { PaymentTransaction } = await import('../../../payments/payments.models.js');
        dmbWeeklyRevAgg = await PaymentTransaction.aggregate([
            { $match: { status: { $in: ['paid', 'partially_refunded'] }, paidAt: { $gte: last7DaysStart }, currency: platformCurrencyCode } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m-%d", date: "$paidAt" } },
                    revenue: { $sum: { $divide: [{ $ifNull: ['$amountMinor', 0] }, 100] } }
                }
            }
        ]);
        const { DMBCashLedger } = await import('../../../dailymealbox/cod/cashLedger.model.js');
        const cashWeek = await DMBCashLedger.aggregate([
            { $match: { type: 'collected', createdAt: { $gte: last7DaysStart }, currency: platformCurrencyCode } },
            { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, revenue: { $sum: '$amount' } } }
        ]);
        dmbWeeklyRevAgg = [...dmbWeeklyRevAgg, ...cashWeek];
    } catch { /* ignore */ }

    // Build the 7-day revenue array filled with 0s for missing days
    const weeklyRevenue = [];
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const dateStr = d.toISOString().split('T')[0];
        const dayName = dayNames[d.getDay()];
        const matched = weeklyRevAgg.find(row => row._id === dateStr);
        // Online payments and cash collected that day (both lists can hold the same day).
        const dmbDay = dmbWeeklyRevAgg.filter(row => row._id === dateStr).reduce((sum, row) => sum + (Number(row.revenue) || 0), 0);
        weeklyRevenue.push({
            day: dayName,
            revenue: Math.round(((matched ? matched.revenue : 0) + dmbDay) * 100) / 100
        });
    }

    // 7. The newest open admin alerts (no-driver pickups, cash limits, document expiry, ...).
    let structuredAlerts = [];
    try {
        const { listAdminAlerts } = await import('../../../dailymealbox/platform/platformConfig.service.js');
        const res = await listAdminAlerts({ status: 'open', limit: 5 });
        const items = Array.isArray(res) ? res : (res?.alerts || res?.items || []);
        structuredAlerts = items.map((al) => ({ id: String(al._id), text: al.title || al.message || al.type, tag: String(al.type || '').replace(/_/g, ' '), link: al.link || '' }));
    } catch { /* no alerts */ }

    return {
        orders: {
            total: Number(totals.totalOrders || 0),
            byStatus: {
                delivered: Number(totals.delivered || 0),
                cancelled: Number(totals.cancelled || 0),
                pending: Number(totals.pending || 0)
            }
        },
        revenue: { total: Number(totals.revenueTotal || 0) },
        commission: { total: Number(totals.commissionTotal || 0) },
        platformFee: { total: Number(totals.platformFeeTotal || 0) },
        deliveryFee: { total: Number(totals.deliveryFeeTotal || 0) },
        gst: { total: Number(totals.gstTotal || 0) },
        totalAdminEarnings: Number(totals.adminNetProfit || 0) + Number(totals.gstTotal || 0),
        deliveryProfit: Number(totals.adminNetProfit || 0) - Number(totals.commissionTotal || 0) - Number(totals.platformFeeTotal || 0),
        restaurants: {
            total: Number(restaurantsTotal || 0),
            pendingRequests: Number(restaurantsPending || 0)
        },
        deliveryBoys: {
            total: Number(deliveryTotal || 0),
            pendingRequests: Number(deliveryPending || 0)
        },
        foods: { total: Number(foodsTotal || 0) },
        addons: { total: Number(addonsTotal || 0) },
        customers: { total: Number(customersTotal || 0) },
        orderStats: {
            pending: Number(totals.dashboardPending || 0),
            processing: Number(totals.dashboardProcessing || 0),
            completed: Number(totals.delivered || 0)
        },
        monthlyData,
        liveSignals: finalLiveSignals,
        
        // DMB stats
        activeSubscribers: Number(activeSubscribers || 0),
        activeKitchenPartners: Number(activeKitchenPartnersCount || 0),
        onlineDrivers: Number(onlineDriversCount || 0),
        revenueMtd: Number(revenueMtdVal || 0),
        revenueMtdByCurrency,
        currency: platformCurrencyCode,
        todayOperations: {
            ordersPlaced: todayOpsData.placed || 0,
            delivered: todayOpsData.delivered || 0,
            pending: todayOpsData.pending || 0,
            failed: todayOpsData.failed || 0,
            driversOnline: onlineDriversCount || 0,
            vendorsActive: todayVendorsActive || 0
        },
        weeklyRevenue,
        structuredAlerts
    };
}

function formatTimeAgo(date) {
    if (!date) return '';
    const seconds = Math.floor((new Date() - new Date(date)) / 1000);
    let interval = seconds / 31536000;
    if (interval > 1) return Math.floor(interval) + ' years ago';
    interval = seconds / 2592000;
    if (interval > 1) return Math.floor(interval) + ' months ago';
    interval = seconds / 86400;
    if (interval > 1) return Math.floor(interval) + ' days ago';
    interval = seconds / 3600;
    if (interval > 1) return Math.floor(interval) + ' hours ago';
    interval = seconds / 60;
    if (interval > 1) return Math.floor(interval) + ' minutes ago';
    return Math.floor(seconds) + ' seconds ago';
}


export async function getTransactionReport(query = {}) {
    const { fromDate, toDate, zone, restaurant, search } = query;
    const match = {};

    if (fromDate && toDate) {
        match.createdAt = { $gte: new Date(fromDate), $lte: new Date(toDate) };
    }

    if (search) {
        const searchRegex = new RegExp(String(search).trim(), "i");
        const matchingOrders = await FoodOrder.find({ orderId: { $regex: searchRegex } })
            .select('_id')
            .lean();

        match.$or = [
            { orderReadableId: { $regex: searchRegex } },
            { orderId: { $in: matchingOrders.map((order) => order._id) } }
        ];
    }

    let restaurantIds = null;
    if (zone || restaurant) {
        const restFilter = {};
        if (zone) restFilter.zoneId = zone; // Assuming zone is an ID or we need to lookup
        if (restaurant && restaurant !== 'All restaurants') {
            const restDoc = await mongoose.model('FoodRestaurant').findOne({ restaurantName: restaurant }).lean();
            if (restDoc) restFilter._id = restDoc._id;
        }
        
        if (Object.keys(restFilter).length > 0) {
            const restaurantsList = await mongoose.model('FoodRestaurant').find(restFilter).select('_id').lean();
            restaurantIds = restaurantsList.map(r => r._id);
            match.restaurantId = { $in: restaurantIds };
        }
    }

    // Include only resolved transactions for reports (or all to match orders)
    // We will query the FoodTransaction table directly as it is the ledger
    const transactionRows = await FoodTransaction.find(match)
        .populate('orderId')
        .populate('userId', 'name')
        .populate('restaurantId', 'restaurantName')
        .sort({ createdAt: -1 })
        .lean();

    const transactions = transactionRows.map((tx) => {
        const order = tx.orderId || {};
        const pricing = order.pricing || {};
        const subtotal = Number(pricing.subtotal || 0) || 0;
        const packagingFee = Number(pricing.packagingFee || 0) || 0;
        const deliveryFee = Number(pricing.deliveryFee || 0) || 0;
        const tax = Number(pricing.tax || 0) || 0;
        const discount = Number(pricing.discount || 0) || 0;
        const total = Number(pricing.total || 0) || 0;

        // "Platform fee" should come from pricing.platformFee when available.
        // For older orders where pricing.platformFee isn't stored, derive it from the pricing equation:
        // total = subtotal + packagingFee + deliveryFee + platformFee + tax - discount
        const platformFeeDerived = Math.max(
            0,
            total - subtotal - packagingFee - deliveryFee - tax + discount
        );
        const platformFee =
            pricing.platformFee !== undefined && pricing.platformFee !== null
                ? Number(pricing.platformFee || 0) || 0
                : platformFeeDerived;
        return {
            id: tx._id,
            orderId: tx.orderReadableId || order.orderId || 'N/A',
            restaurant: tx.restaurantId?.restaurantName || 'N/A',
            customerName: tx.userId?.name || 'Guest',
            totalItemAmount: subtotal,
            itemDiscount: pricing.discount || 0,
            couponDiscount: 0, // Placeholder if you add coupon logic
            referralDiscount: 0, // Placeholder
            discountedAmount: Math.max(0, (pricing.subtotal || 0) - (pricing.discount || 0)),
            vatTax: tx.amounts?.taxAmount || pricing.tax || 0,
            deliveryCharge: pricing.deliveryFee || 0,
            platformFee,
            orderAmount: tx.amounts?.totalCustomerPaid || pricing.total || 0,
            status: tx.status
        };
    });

    let completedTransaction = 0;
    let refundedTransaction = 0;
    let adminEarning = 0;
    let restaurantEarning = 0;
    let deliverymanEarning = 0;

    for (const tx of transactionRows) {
        // Calculate Summary
        if (tx.status === 'captured' || tx.status === 'settled' || (tx.orderId && tx.orderId.orderStatus === 'delivered')) {
            completedTransaction += tx.amounts?.totalCustomerPaid || 0;
            adminEarning += tx.amounts?.platformNetProfit || 0;
            restaurantEarning += tx.amounts?.restaurantShare || 0;
            deliverymanEarning += tx.amounts?.riderShare || 0;
        }
        if (tx.status === 'refunded' || (tx.orderId && tx.orderId.orderStatus === 'cancelled_by_admin')) {
            // Count number of refunded transactions according to old logic or sum them
            refundedTransaction += tx.amounts?.totalCustomerPaid || 0;
        }
    }

    // The DailyMealBox money (subscriptions, single meals, pantry, tips, office, wallet top-ups) is not in the food order
    // ledger above; it lives in the payment transactions. They are listed here too, so the report shows every payment.
    try {
        const { PaymentTransaction } = await import('../../../payments/payments.models.js');
        const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
        const payMatch = { status: { $in: ['paid', 'partially_refunded', 'refunded'] } };
        if (match.createdAt) payMatch.createdAt = match.createdAt;
        if (search) payMatch.publicId = { $regex: new RegExp(String(search).trim(), 'i') };
        const payments = await PaymentTransaction.find(payMatch).sort({ createdAt: -1 }).lean();

        // A payment points to its subscription by the business id (e.g. DMB-SUB-123456789), not by the database id.
        const subIds = payments.map((x) => x.refs?.subscriptionId).filter(Boolean).map(String);
        const subs = await DMBSubscription.find({ subscriptionId: { $in: subIds } }).select('subscriptionId vendorId quote.totals pricing codSwitch').populate('vendorId', 'restaurantName').lean();
        const subById = new Map(subs.map((x) => [String(x.subscriptionId), x]));
        const PURPOSE_LABEL = { subscription: 'Subscription', pantry: 'Pantry box', wallet_topup: 'Wallet top-up', tip: 'Driver tip', office: 'Office payment', driver_deposit: 'Driver cash deposit', one_time_order: 'Single meal', cod_switch: 'Cash subscription paid online' };

        for (const pay of payments) {
            const sub = subById.get(String(pay.refs?.subscriptionId || ''));
            const vendorName = sub?.vendorId?.restaurantName || '';
            // With a zone / restaurant filter only the payments of those restaurants are shown.
            if (restaurantIds && !(sub?.vendorId?._id && restaurantIds.some((r) => String(r) === String(sub.vendorId._id)))) continue;
            const amount = (pay.amountMinor || 0) / 100;
            const refunded = (pay.refundedMinor || 0) / 100;
            // A cash subscription paid online for the rest of its period: its own breakdown, not the whole period's quote.
            const switchLines = pay.purpose === 'cod_switch' && sub?.codSwitch?.txId === pay.publicId ? (sub.codSwitch.lines || {}) : null;
            const totals = switchLines
                ? { foodGross: switchLines.food, food: switchLines.food, discount: 0, foodVat: switchLines.foodVat, deliveryVat: switchLines.deliveryVat, delivery: switchLines.delivery, platformFee: sub.codSwitch.platformFee }
                : pay.purpose === 'cod_switch' ? {} : (sub?.quote?.totals || {});
            transactions.push({
                id: pay._id,
                orderId: pay.publicId,
                restaurant: vendorName || PURPOSE_LABEL[pay.purpose] || pay.purpose,
                customerName: pay.customer?.name || 'Guest',
                totalItemAmount: Number(totals.foodGross ?? totals.food ?? 0) || (sub ? 0 : amount),
                itemDiscount: Number(totals.discount || 0),
                couponDiscount: 0,
                referralDiscount: 0,
                discountedAmount: Number(totals.food || 0),
                vatTax: (Number(totals.foodVat) || 0) + (Number(totals.deliveryVat) || 0),
                deliveryCharge: Number(totals.delivery || 0),
                platformFee: Number(totals.platformFee || 0),
                orderAmount: amount,
                currency: pay.currency,
                type: PURPOSE_LABEL[pay.purpose] || pay.purpose,
                createdAt: pay.createdAt,
                status: pay.status === 'paid' ? 'captured' : pay.status
            });
            if (pay.status === 'paid' || pay.status === 'partially_refunded') completedTransaction += amount - refunded;
            if (refunded > 0) refundedTransaction += refunded;
        }

        // Cash on delivery: every delivery whose cash the driver collected is a payment of its own (dated when collected).
        const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
        const codMatch = { 'cod.collected': true };
        if (match.createdAt) codMatch['cod.collectedAt'] = match.createdAt;
        if (search) codMatch.orderId = { $regex: new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') };
        if (restaurantIds) codMatch.vendorId = { $in: restaurantIds };
        const cashOrders = await DMBDailyOrder.find(codMatch).sort({ 'cod.collectedAt': -1 }).limit(5000)
            .select('orderId vendorId userId pricing cod').populate('vendorId', 'restaurantName').populate('userId', 'name').lean();
        for (const o of cashOrders) {
            const amount = Math.round((o.cod?.amountDue || 0) * 100) / 100;
            transactions.push({
                id: o._id,
                orderId: o.orderId,
                restaurant: o.vendorId?.restaurantName || 'Cash on delivery',
                customerName: o.userId?.name || 'Guest',
                totalItemAmount: Number(o.pricing?.foodCost || 0),
                itemDiscount: 0,
                couponDiscount: 0,
                referralDiscount: 0,
                discountedAmount: Number(o.pricing?.foodCost || 0),
                vatTax: (Number(o.pricing?.foodVatAmount) || 0) + (Number(o.pricing?.deliveryVatAmount) || 0),
                deliveryCharge: Number(o.pricing?.deliveryFee || 0),
                platformFee: Number(o.cod?.platformFee || 0),
                orderAmount: amount,
                currency: o.pricing?.currency || platformCurrencySync(),
                type: 'Cash on delivery',
                createdAt: o.cod?.collectedAt,
                status: 'captured'
            });
            completedTransaction += amount;
        }
        transactions.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    } catch (err) {
        logger.warn(`Transaction report: payment transactions could not be added: ${err.message}`);
    }

    const summary = {
        completedTransaction,
        refundedTransaction, // Returning amount instead of count for consistency, frontend might expect count though
        adminEarning,
        restaurantEarning,
        deliverymanEarning,
    };

    return { transactions, summary };
}

export async function getRestaurantReport(query = {}) {
    const parseTimeRange = (timeLabel) => {
        const now = new Date();
        const start = new Date(now);
        const end = new Date(now);

        const value = String(timeLabel || '').trim().toLowerCase();
        if (!value || value === 'all time') return null;

        if (value === 'today') {
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this week') {
            const day = start.getDay(); // 0=Sun
            const diffToMonday = day === 0 ? 6 : day - 1;
            start.setDate(start.getDate() - diffToMonday);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this month') {
            start.setDate(1);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this year') {
            start.setMonth(0, 1);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        return null;
    };

    const formatCurrency = (value) => `\u20B9${Number(value || 0).toFixed(2)}`;

    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 1000, 1), 5000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const restaurantFilter = {};
    const allFilter = String(query.all || '').trim().toLowerCase();
    if (allFilter === 'active') {
        restaurantFilter.status = 'approved';
    } else if (allFilter === 'inactive') {
        restaurantFilter.status = { $ne: 'approved' };
    }

    const zoneRaw = String(query.zone || '').trim();
    if (zoneRaw) {
        if (mongoose.Types.ObjectId.isValid(zoneRaw)) {
            restaurantFilter.zoneId = new mongoose.Types.ObjectId(zoneRaw);
        } else {
            const matchedZone = await FoodZone.findOne({
                $or: [{ name: zoneRaw }, { zoneName: zoneRaw }]
            })
                .select('_id')
                .lean();
            if (matchedZone?._id) {
                restaurantFilter.zoneId = matchedZone._id;
            } else {
                return { restaurants: [], total: 0, page, limit };
            }
        }
    }

    const typeRaw = String(query.type || '').trim().toLowerCase();
    if (typeRaw === 'commission') {
        const commissionRows = await FoodRestaurantCommission.find({ status: { $ne: false } })
            .select('restaurantId')
            .lean();
        const commissionRestaurantIds = commissionRows
            .map((row) => row?.restaurantId)
            .filter((id) => mongoose.Types.ObjectId.isValid(id))
            .map((id) => new mongoose.Types.ObjectId(id));

        if (!commissionRestaurantIds.length) {
            return { restaurants: [], total: 0, page, limit };
        }
        restaurantFilter._id = { $in: commissionRestaurantIds };
    }

    const searchRaw = String(query.search || '').trim();
    if (searchRaw) {
        const escaped = searchRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        restaurantFilter.$or = [
            { restaurantName: { $regex: escaped, $options: 'i' } },
            { ownerName: { $regex: escaped, $options: 'i' } },
            { ownerPhone: { $regex: escaped, $options: 'i' } },
            { city: { $regex: escaped, $options: 'i' } },
            { area: { $regex: escaped, $options: 'i' } }
        ];
    }

    const [restaurantDocs, total] = await Promise.all([
        FoodRestaurant.find(restaurantFilter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select('restaurantName profileImage rating totalRatings status zoneId')
            .populate('zoneId', 'name zoneName')
            .lean(),
        FoodRestaurant.countDocuments(restaurantFilter)
    ]);

    const restaurantIds = restaurantDocs.map((r) => r._id).filter(Boolean);
    if (!restaurantIds.length) {
        return { restaurants: [], total, page, limit };
    }

    const orderCreatedAtFilter = parseTimeRange(query.time);
    const orderMatch = {
        restaurantId: { $in: restaurantIds },
        $or: [
            { "payment.method": { $in: ["cash", "wallet"] } },
            { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
        ],
    };
    if (orderCreatedAtFilter) {
        orderMatch.createdAt = orderCreatedAtFilter;
    }

    const [foodsAgg, ordersAgg] = await Promise.all([
        FoodItem.aggregate([
            {
                $match: {
                    restaurantId: { $in: restaurantIds },
                    approvalStatus: 'approved'
                }
            },
            {
                $group: {
                    _id: '$restaurantId',
                    totalFood: { $sum: 1 }
                }
            }
        ]),
        FoodOrder.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: '$restaurantId',
                    totalOrder: { $sum: 1 },
                    totalOrderAmount: { $sum: { $ifNull: ['$pricing.total', 0] } },
                    totalDiscountGiven: { $sum: { $ifNull: ['$pricing.discount', 0] } },
                    totalVATTAX: { $sum: { $ifNull: ['$pricing.tax', 0] } },
                    totalAdminCommissionFromPlatformProfit: { $sum: { $ifNull: ['$platformProfit', 0] } },
                    totalAdminCommissionFromPlatformFee: { $sum: { $ifNull: ['$pricing.platformFee', 0] } }
                }
            }
        ])
    ]);

    const foodMap = new Map(foodsAgg.map((x) => [String(x._id), Number(x.totalFood || 0)]));
    const orderMap = new Map(
        ordersAgg.map((x) => [
            String(x._id),
            {
                totalOrder: Number(x.totalOrder || 0),
                totalOrderAmount: Number(x.totalOrderAmount || 0),
                totalDiscountGiven: Number(x.totalDiscountGiven || 0),
                totalVATTAX: Number(x.totalVATTAX || 0),
                totalAdminCommission:
                    Number(x.totalAdminCommissionFromPlatformProfit || 0) > 0
                        ? Number(x.totalAdminCommissionFromPlatformProfit || 0)
                        : Number(x.totalAdminCommissionFromPlatformFee || 0)
            }
        ])
    );

    const restaurants = restaurantDocs.map((restaurant, index) => {
        const key = String(restaurant._id);
        const counts = orderMap.get(key) || {
            totalOrder: 0,
            totalOrderAmount: 0,
            totalDiscountGiven: 0,
            totalVATTAX: 0,
            totalAdminCommission: 0
        };

        return {
            _id: restaurant._id,
            sl: skip + index + 1,
            icon: restaurant.profileImage || '',
            restaurantName: restaurant.restaurantName || '',
            totalFood: foodMap.get(key) || 0,
            totalOrder: counts.totalOrder,
            totalOrderAmount: formatCurrency(counts.totalOrderAmount),
            totalDiscountGiven: formatCurrency(counts.totalDiscountGiven),
            totalAdminCommission: formatCurrency(counts.totalAdminCommission),
            totalVATTAX: formatCurrency(counts.totalVATTAX),
            averageRatings: Number(restaurant.rating || 0),
            reviews: Number(restaurant.totalRatings || 0),
            status: restaurant.status || 'pending',
            zoneName: restaurant.zoneId?.name || restaurant.zoneId?.zoneName || ''
        };
    });

    return { restaurants, total, page, limit };
}

export async function getTaxReport(query = {}) {
    const { fromDate, toDate, search } = query;
    const match = {
        orderStatus: 'delivered' // Typically tax is reported on delivered/completed orders
    };

    if (fromDate && toDate) {
        match.createdAt = { $gte: new Date(fromDate), $lte: new Date(toDate) };
    }

    if (search) {
        // Search by order ID if provided
        match.orderId = { $regex: search, $options: 'i' };
    }

    // Aggregate tax by income source (Restaurants, Delivery, Platform)
    // For now, we'll group by Restaurant as the primary income source
    const taxData = await FoodOrder.aggregate([
        { $match: match },
        {
            $group: {
                _id: '$restaurantId',
                totalIncome: { $sum: { $ifNull: ['$pricing.total', 0] } },
                totalTax: { $sum: { $ifNull: ['$pricing.tax', 0] } },
                orderCount: { $sum: 1 }
            }
        },
        {
            $lookup: {
                from: 'food_restaurants',
                localField: '_id',
                foreignField: '_id',
                as: 'restaurant'
            }
        },
        { $unwind: { path: '$restaurant', preserveNullAndEmptyArrays: true } },
        {
            $project: {
                incomeSource: { $ifNull: ['$restaurant.restaurantName', 'Unknown Restaurant'] },
                totalIncome: 1,
                totalTax: 1,
                orderCount: 1
            }
        },
        { $sort: { totalTax: -1 } }
    ]);

    const stats = {
        totalIncome: 0,
        totalTax: 0
    };

    const reports = taxData.map((item, index) => {
        stats.totalIncome += item.totalIncome;
        stats.totalTax += item.totalTax;
        return {
            sl: index + 1,
            id: item._id,
            incomeSource: item.incomeSource,
            totalIncome: `\u20B9${item.totalIncome.toFixed(2)}`,
            totalTax: `\u20B9${item.totalTax.toFixed(2)}`,
            orderCount: item.orderCount
        };
    });

    return {
        reports,
        stats: {
            totalIncome: `\u20B9${stats.totalIncome.toFixed(2)}`,
            totalTax: `\u20B9${stats.totalTax.toFixed(2)}`
        }
    };
}

export async function getTaxReportDetail(restaurantId, query = {}) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Invalid restaurant ID');
    }

    const { fromDate, toDate } = query;
    const match = {
        restaurantId: new mongoose.Types.ObjectId(restaurantId),
        orderStatus: 'delivered'
    };

    if (fromDate && toDate) {
        match.createdAt = { $gte: new Date(fromDate), $lte: new Date(toDate) };
    }

    const orders = await FoodOrder.find(match)
        .select('orderId pricing createdAt orderStatus')
        .sort({ createdAt: -1 })
        .lean();

    const restaurant = await FoodRestaurant.findById(restaurantId).select('restaurantName').lean();

    return {
        restaurantName: restaurant?.restaurantName || 'Unknown Restaurant',
        orders: orders.map(o => ({
            id: o._id,
            orderId: o.orderId,
            totalAmount: `\u20B9${(o.pricing?.total || 0).toFixed(2)}`,
            taxAmount: `\u20B9${(o.pricing?.tax || 0).toFixed(2)}`,
            date: o.createdAt
        }))
    };
}

// ----- Customers / Users (admin) -----
export async function getCustomers(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { role: 'USER' };

    if (query.status) {
        if (String(query.status) === 'active') filter.isActive = true;
        if (String(query.status) === 'inactive') filter.isActive = false;
    }

    if (query.joiningDate && String(query.joiningDate).trim()) {
        const d = new Date(String(query.joiningDate));
        if (!Number.isNaN(d.getTime())) {
            const start = new Date(d);
            start.setHours(0, 0, 0, 0);
            const end = new Date(d);
            end.setHours(23, 59, 59, 999);
            filter.createdAt = { $gte: start, $lte: end };
        }
    }

    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 80);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { email: { $regex: term, $options: 'i' } },
            { phone: { $regex: term, $options: 'i' } }
        ];
    }

    const sort = {};
    const sortBy = String(query.sortBy || '').trim();
    if (sortBy === 'name-asc') sort.name = 1;
    else if (sortBy === 'name-desc') sort.name = -1;
    else sort.createdAt = -1;

    const [docs, total] = await Promise.all([
        FoodUser.find(filter)
            .sort(sort)
            .skip(skip)
            .limit(limit)
            .select('name email phone countryCode isVerified isActive createdAt profileImage')
            .lean(),
        FoodUser.countDocuments(filter)
    ]);

    const sanitizeUrl = (s) => {
        if (!s) return '';
        const str = String(s).trim();
        return str.replace(/^`+|`+$/g, '').trim();
    };

    const userIds = docs.map((u) => u._id).filter(Boolean);
    const orderStats = userIds.length > 0
        ? await FoodOrder.aggregate([
            { $match: { userId: { $in: userIds }, orderStatus: 'delivered' } },
            {
                $group: {
                    _id: '$userId',
                    totalOrder: { $sum: 1 }
                }
            }
        ])
        : [];

    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
    const dmbStats = userIds.length > 0
        ? await DMBDailyOrder.aggregate([
            { $match: { userId: { $in: userIds }, status: 'delivered' } },
            {
                $group: {
                    _id: '$userId',
                    totalOrder: { $sum: 1 }
                }
            }
        ])
        : [];

    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const activeSubscriptions = userIds.length > 0
        ? await DMBSubscription.find({ userId: { $in: userIds }, status: 'active' }).populate('mealPlanId', 'name').lean()
        : [];

    const { PantryOrder } = await import('../../restaurant/models/pantryOrder.model.js');
    const activePantryOrders = userIds.length > 0
        ? await PantryOrder.find({ userId: { $in: userIds }, status: 'paid' }).lean()
        : [];

    const orderStatsMap = new Map(
        orderStats.map((x) => [
            String(x._id),
            { totalOrder: Number(x.totalOrder || 0) }
        ])
    );
    const dmbStatsMap = new Map(
        dmbStats.map((x) => [
            String(x._id),
            { totalOrder: Number(x.totalOrder || 0) }
        ])
    );

    const subMap = activeSubscriptions.reduce((acc, sub) => {
        const uid = sub.userId.toString();
        if (!acc[uid]) {
            acc[uid] = sub;
        }
        return acc;
    }, {});

    const pantryMap = activePantryOrders.reduce((acc, po) => {
        const uid = po.userId.toString();
        acc[uid] = true;
        return acc;
    }, {});

    let customers = docs.map((u) => {
        const stats = orderStatsMap.get(String(u._id)) || { totalOrder: 0 };
        const dStats = dmbStatsMap.get(String(u._id)) || { totalOrder: 0 };
        
        const activeSub = subMap[String(u._id)];
        let planStr = 'No Active Plan';
        if (activeSub) {
             const dur = activeSub.duration ? (activeSub.duration.charAt(0).toUpperCase() + activeSub.duration.slice(1).replace('_', ' ')) : 'Plan';
             const meal = activeSub.mealPlanId?.name || '';
             planStr = meal ? `${meal} (${dur})` : dur;
        }

        return ({
            id: u._id,
            _id: u._id,
            name: u.name || '',
            email: u.email || '',
            phone: u.phone || '',
            profileImage: sanitizeUrl(u.profileImage || ''),
            countryCode: u.countryCode || '',
            status: u.isActive !== false,
            isActive: u.isActive !== false,
            isVerified: u.isVerified === true,
            totalOrder: stats.totalOrder + dStats.totalOrder,
            customerPlan: planStr,
            pantryPlan: pantryMap[String(u._id)] ? 'Active' : 'No Active Plan',
            joiningDate: u.createdAt,
            createdAt: u.createdAt
        });
    });

    const chooseFirst = parseInt(query.chooseFirst, 10);
    if (Number.isFinite(chooseFirst) && chooseFirst > 0) {
        customers = customers.slice(0, chooseFirst);
    }

    return { customers, total, page, limit };
}

export async function getCustomerById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const u = await FoodUser.findById(id).select('-__v').lean();
    if (!u) return null;
    const customerObjectId = new mongoose.Types.ObjectId(id);
    const orderStats = await FoodOrder.aggregate([
        { $match: { userId: customerObjectId, orderStatus: 'delivered' } },
        {
            $group: {
                _id: '$userId',
                totalOrders: { $sum: 1 },
                totalOrderAmount: { $sum: { $ifNull: ['$pricing.total', 0] } }
            }
        }
    ]);
    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
    const dmbStats = await DMBDailyOrder.aggregate([
        { $match: { userId: customerObjectId, status: 'delivered' } },
        {
            $group: {
                _id: '$userId',
                totalOrders: { $sum: 1 },
                totalOrderAmount: { $sum: { $ifNull: ['$pricing.totalPrice', 0] } }
            }
        }
    ]);
    const stats = orderStats?.[0] || {};
    const dStats = dmbStats?.[0] || {};
    const sanitizeUrl = (s) => {
        if (!s) return '';
        const str = String(s).trim();
        return str.replace(/^`+|`+$/g, '').trim();
    };

    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const subscriptions = await DMBSubscription.find({ userId: customerObjectId })
        .sort({ createdAt: -1 })
        .populate('vendorId', 'restaurantName _id')
        .populate('mealPlanId', 'name')
        .lean();

    // Deliveries (not calendar days) left in each plan, and its real last delivery day.
    const { subscriptionProgress, pantryProgress } = await import('../../../dailymealbox/subscription/progress.js');
    const progressOf = new Map(await Promise.all(subscriptions.map(async (sub) => [String(sub._id), await subscriptionProgress(sub)])));
    const subscriptionPlans = subscriptions.map(sub => {
        const vendor = sub.vendorId || {};
        const mealPlan = sub.mealPlanId || {};
        const progress = progressOf.get(String(sub._id));
        const remainingDays = ['active', 'paused'].includes(sub.status) ? progress.deliveriesLeft : null;

        return {
            _id: sub._id,
            subscriptionId: sub.subscriptionId,
            planName: mealPlan.name || 'Custom Plan',
            duration: sub.duration,
            purchaseDate: sub.createdAt,
            startDate: sub.startDate,
            endDate: sub.endDate,
            status: sub.status,
            vendorName: vendor.restaurantName || vendor.name || 'Unknown',
            vendorDisplayId: vendor._id ? `REST-${vendor._id.toString().slice(-8).toUpperCase()}` : 'N/A',
            amount: sub.pricing?.totalPrice || 0,
            paymentMethod: sub.paymentMethod || 'N/A',
            remainingDays,
            deliveriesLeft: progress.deliveriesLeft,
            totalDeliveries: progress.totalDeliveries,
            lastDeliveryDate: progress.lastDeliveryDate
        };
    });

    const { PantryOrder } = await import('../../restaurant/models/pantryOrder.model.js');
    const pantryOrders = await PantryOrder.find({ userId: customerObjectId, status: 'paid' })
        .sort({ createdAt: -1 })
        .populate('vendorId', 'restaurantName _id')
        .lean();

    const pantryPlans = pantryOrders.map(po => {
        const vendor = po.vendorId || {};
        
        // Bag deliveries still to come (not 7 days from the week it was ordered in), and the last bag's day.
        const progress = pantryProgress(po);
        const remainingDays = progress.deliveriesLeft;
        const endDate = progress.lastDeliveryDate;

        return {
            _id: po._id,
            subscriptionId: po.orderId || po._id.toString().substring(0, 8).toUpperCase(),
            planName: 'Pantry Plan',
            duration: 'weekly',
            purchaseDate: po.createdAt,
            startDate: po.weekStartDate,
            endDate,
            status: 'active',
            vendorName: vendor.restaurantName || vendor.name || 'Unknown',
            vendorDisplayId: vendor._id ? `REST-${vendor._id.toString().slice(-8).toUpperCase()}` : 'N/A',
            amount: po.pricing?.total || 0,
            paymentMethod: po.paymentMethod || 'N/A',
            remainingDays,
            deliveriesLeft: progress.deliveriesLeft,
            totalDeliveries: progress.totalDeliveries,
            lastDeliveryDate: progress.lastDeliveryDate
        };
    });

    const allPlans = [...subscriptionPlans, ...pantryPlans];

    return {
        id: u._id,
        _id: u._id,
        name: u.name || '',
        email: u.email || '',
        phone: u.phone || '',
        profileImage: sanitizeUrl(u.profileImage || ''),
        countryCode: u.countryCode || '',
        status: u.isActive !== false,
        isActive: u.isActive !== false,
        isVerified: u.isVerified === true,
        totalOrders: Number(stats.totalOrders || 0) + Number(dStats.totalOrders || 0),
        totalOrder: Number(stats.totalOrders || 0) + Number(dStats.totalOrders || 0),
        totalOrderAmount: Number(stats.totalOrderAmount || 0) + Number(dStats.totalOrderAmount || 0),
        joiningDate: u.createdAt,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        subscriptionPlans: allPlans
    };
}

export async function updateCustomerStatus(id, isActive) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updatedDoc = await FoodUser.findByIdAndUpdate(
        id,
        { $set: { isActive: Boolean(isActive) } },
        { new: true }
    );
    if (!updatedDoc) return null;
    const updated = updatedDoc.toObject();
    if (updated.isActive === false) {
        await FoodRefreshToken.deleteMany({ userId: updated._id });
    }
    return updated;
}

export async function getSupportTickets(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const source = String(query.source || 'all').toLowerCase();
    const search = String(query.search || '').trim();

    const userFilter = {};
    const restaurantFilter = {};
    if (query.status && ['open', 'in-progress', 'resolved'].includes(String(query.status))) {
        userFilter.status = String(query.status);
        restaurantFilter.status = String(query.status);
    }
    if (query.type && ['order', 'restaurant', 'other'].includes(String(query.type))) {
        userFilter.type = String(query.type);
    }
    if (query.category && ['orders', 'payments', 'menu', 'restaurant', 'technical', 'other'].includes(String(query.category))) {
        restaurantFilter.category = String(query.category);
    }

    const userSearchOr = [];
    const restaurantSearchOr = [];
    if (search) {
        const searchRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        userSearchOr.push(
            { issueType: searchRegex },
            { description: searchRegex }
        );
        restaurantSearchOr.push(
            { issueType: searchRegex },
            { subject: searchRegex },
            { description: searchRegex },
            { orderRef: searchRegex }
        );
        const [restaurantIds, userIds, orderIds] = await Promise.all([
            FoodRestaurant.find({ restaurantName: searchRegex }).select('_id').lean(),
            FoodUser.find({ name: searchRegex }).select('_id').lean(),
            FoodOrder.find({ orderId: searchRegex }).select('_id').lean()
        ]);
        if (restaurantIds.length) {
            const ids = restaurantIds.map((r) => r._id);
            userSearchOr.push({ restaurantId: { $in: ids } });
            restaurantSearchOr.push({ restaurantId: { $in: ids } });
        }
        if (userIds.length) {
            userSearchOr.push({ userId: { $in: userIds.map((u) => u._id) } });
        }
        if (orderIds.length) {
            userSearchOr.push({ orderId: { $in: orderIds.map((o) => o._id) } });
        }
    }
    if (userSearchOr.length) userFilter.$or = userSearchOr;
    if (restaurantSearchOr.length) restaurantFilter.$or = restaurantSearchOr;

    const shouldFetchUser = false; // User complaints are now routed to AdminComplaint/ComplaintInbox
    const shouldFetchRestaurant = true; // SupportTickets is only for restaurant partner tickets

    const [userList, userTotal, restaurantList, restaurantTotal] = await Promise.all([
        shouldFetchUser
            ? FoodSupportTicket.find(userFilter)
                  .sort({ createdAt: -1 })
                  .skip(source === 'all' ? 0 : skip)
                  .limit(source === 'all' ? limit * page : limit)
                  .populate('userId', 'name phone email')
                  .populate('restaurantId', 'restaurantName city area')
                  .populate({
                      path: 'orderId',
                      select: 'restaurantId',
                      populate: { path: 'restaurantId', select: 'restaurantName city area' }
                  })
                  .lean()
            : Promise.resolve([]),
        shouldFetchUser ? FoodSupportTicket.countDocuments(userFilter) : Promise.resolve(0),
        shouldFetchRestaurant
            ? FoodRestaurantSupportTicket.find(restaurantFilter)
                  .sort({ createdAt: -1 })
                  .skip(source === 'all' ? 0 : skip)
                  .limit(source === 'all' ? limit * page : limit)
                  .populate('restaurantId', 'restaurantName city area')
                  .lean()
            : Promise.resolve([]),
        shouldFetchRestaurant ? FoodRestaurantSupportTicket.countDocuments(restaurantFilter) : Promise.resolve(0)
    ]);

    const mappedUserTickets = userList.map((t) => {
        const user =
            t.userId && typeof t.userId === 'object' && t.userId !== null
                ? {
                      _id: t.userId._id,
                      name: t.userId.name || '',
                      phone: t.userId.phone || '',
                      email: t.userId.email || ''
                  }
                : null;
        const userId =
            t.userId && typeof t.userId === 'object' && t.userId !== null ? String(t.userId._id) : String(t.userId);

        let restaurantDoc = null;
        if (t.restaurantId && typeof t.restaurantId === 'object' && t.restaurantId !== null) {
            restaurantDoc = t.restaurantId;
        } else if (t.orderId && typeof t.orderId === 'object' && t.orderId !== null) {
            const rid = t.orderId.restaurantId;
            if (rid && typeof rid === 'object' && rid !== null) {
                restaurantDoc = rid;
            }
        }

        const restaurant =
            restaurantDoc && typeof restaurantDoc === 'object'
                ? {
                      _id: restaurantDoc._id,
                      name: restaurantDoc.restaurantName || '',
                      city: restaurantDoc.city || '',
                      area: restaurantDoc.area || ''
                  }
                : null;

        const restaurantId =
            restaurant && restaurant._id
                ? String(restaurant._id)
                : t.restaurantId
                ? String(t.restaurantId)
                : t.orderId && typeof t.orderId === 'object' && t.orderId !== null && t.orderId.restaurantId
                ? String(t.orderId.restaurantId)
                : null;

        const restaurantName = restaurant ? restaurant.name : '';

        return {
            _id: t._id,
            source: 'user',
            userId,
            type: t.type,
            orderId: t.orderId || null,
            restaurantId,
            issueType: t.issueType,
            description: t.description,
            status: t.status,
            adminResponse: t.adminResponse,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
            user,
            restaurant,
            restaurantName,
            image: t.image || ''
        };
    });

    const mappedRestaurantTickets = restaurantList.map((t) => {
        const restaurant =
            t.restaurantId && typeof t.restaurantId === 'object'
                ? {
                      _id: t.restaurantId._id,
                      name: t.restaurantId.restaurantName || '',
                      city: t.restaurantId.city || '',
                      area: t.restaurantId.area || ''
                  }
                : null;
        const restaurantId =
            restaurant && restaurant._id ? String(restaurant._id) : t.restaurantId ? String(t.restaurantId) : null;
        return {
            _id: t._id,
            source: 'restaurant',
            userId: null,
            type: 'restaurant-support',
            category: t.category || 'other',
            orderId: null,
            orderRef: t.orderRef || '',
            restaurantId,
            issueType: t.issueType,
            subject: t.subject || '',
            description: t.description,
            priority: t.priority || 'medium',
            status: t.status,
            adminResponse: t.adminResponse,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
            user: null,
            restaurant,
            restaurantName: restaurant ? restaurant.name : ''
        };
    });

    let tickets = [];
    let total = 0;
    if (source === 'user') {
        tickets = mappedUserTickets;
        total = userTotal;
    } else if (source === 'restaurant') {
        tickets = mappedRestaurantTickets;
        total = restaurantTotal;
    } else {
        const merged = [...mappedUserTickets, ...mappedRestaurantTickets].sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        tickets = merged.slice(skip, skip + limit);
        total = userTotal + restaurantTotal;
    }

    return { tickets, total, page, limit };
}

export async function updateSupportTicket(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const source = String(body.source || 'user').toLowerCase();
    const set = {};
    if (body.status && ['open', 'in-progress', 'resolved'].includes(String(body.status))) {
        set.status = String(body.status);
    }
    if (typeof body.adminResponse === 'string') {
        set.adminResponse = body.adminResponse;
    }
    if (!Object.keys(set).length) return null;
    const model = source === 'restaurant' ? FoodRestaurantSupportTicket : FoodSupportTicket;
    const updated = await model.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
    return updated || null;
}

// ----- Restaurant Commission (admin) -----
export async function getRestaurantCommissions() {
    const list = await FoodRestaurantCommission.find({})
        .sort({ createdAt: -1 })
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();

    const commissions = list.map((c, index) => ({
        _id: c._id,
        sl: index + 1,
        restaurantId: c.restaurantId?._id ? String(c.restaurantId._id) : String(c.restaurantId),
        restaurantName: c.restaurantId?.restaurantName || '',
        restaurant: c.restaurantId?._id ? { _id: c.restaurantId._id, name: c.restaurantId.restaurantName } : null,
        defaultCommission: c.defaultCommission || { type: 'percentage', value: 0 },
        platformCommissionVatPercent: c.platformCommissionVatPercent ?? 0,
        foodVatPercent: c.foodVatPercent ?? 0,
        notes: c.notes || '',
        status: c.status !== false
    }));

    return { commissions };
}

export async function getRestaurantCommissionBootstrap() {
    const [commissionsData, restaurantsData] = await Promise.all([
        getRestaurantCommissions(),
        getRestaurants({ status: 'approved', limit: 1000, page: 1 })
    ]);

    const commissionByRestaurantId = new Set(
        (commissionsData.commissions || []).map((c) => String(c.restaurantId))
    );

    const restaurants = (restaurantsData.restaurants || []).map((r) => ({
        _id: r._id,
        name: r.restaurantName || r.name || '',
        restaurantId: r._id ? `REST${r._id.toString().slice(-6).padStart(6, '0')}` : '',
        ownerName: r.ownerName || '',
        hasCommissionSetup: commissionByRestaurantId.has(String(r._id))
    }));

    return { commissions: commissionsData.commissions || [], restaurants };
}

export async function getRestaurantCommissionById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurantCommission.findById(id)
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();
    if (!doc) return null;
    return {
        _id: doc._id,
        restaurantId: doc.restaurantId?._id ? String(doc.restaurantId._id) : String(doc.restaurantId),
        restaurant: doc.restaurantId?._id ? { _id: doc.restaurantId._id, name: doc.restaurantId.restaurantName } : null,
        restaurantName: doc.restaurantId?.restaurantName || '',
        defaultCommission: doc.defaultCommission || { type: 'percentage', value: 0 },
        platformCommissionVatPercent: doc.platformCommissionVatPercent ?? 0,
        foodVatPercent: doc.foodVatPercent ?? 0,
        notes: doc.notes || '',
        status: doc.status !== false
    };
}

export async function createRestaurantCommission(body) {
    const exists = await FoodRestaurantCommission.findOne({ restaurantId: body.restaurantId }).lean();
    if (exists) {
        throw new ValidationError('Commission already exists for this restaurant');
    }
    const created = await FoodRestaurantCommission.create({
        restaurantId: body.restaurantId,
        defaultCommission: body.defaultCommission,
        platformCommissionVatPercent: Number(body.platformCommissionVatPercent ?? 0),
        foodVatPercent: Number(body.foodVatPercent ?? 0),
        notes: body.notes || '',
        status: true
    });
    return created.toObject();
}

export async function updateRestaurantCommission(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodRestaurantCommission.findByIdAndUpdate(
        id,
        { $set: {
            defaultCommission: body.defaultCommission,
            platformCommissionVatPercent: Number(body.platformCommissionVatPercent ?? 0),
            foodVatPercent: Number(body.foodVatPercent ?? 0),
            notes: body.notes || ''
        }},
        { new: true }
    ).lean();
    return updated;
}

export async function deleteRestaurantCommission(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodRestaurantCommission.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleRestaurantCommissionStatus(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurantCommission.findById(id);
    if (!doc) return null;
    doc.status = !Boolean(doc.status);
    await doc.save();
    return doc.toObject();
}

// ----- Delivery Boy Commission Rule (admin) -----
export async function getDeliveryCommissionRules() {
    const list = await FoodDeliveryCommissionRule.find({}).sort({ createdAt: -1 }).lean();
    const commissions = list.map((r, index) => ({
        _id: r._id,
        sl: index + 1,
        name: r.name || '',
        minDistance: r.minDistance,
        maxDistance: r.maxDistance ?? null,
        commissionPerKm: r.commissionPerKm,
        basePayout: r.basePayout,
        status: r.status !== false
    }));
    return { commissions };
}

function validateCommissionRuleSet(rules) {
    const active = (rules || []).filter((r) => r && r.status !== false);
    if (!active.length) {
        throw new ValidationError('A base slab with minDistance = 0 is required');
    }
    const baseRules = active.filter((r) => Number(r.minDistance || 0) === 0);
    if (baseRules.length !== 1) {
        throw new ValidationError('A base slab with minDistance = 0 is required');
    }
    const sorted = [...active].sort((a, b) => Number(a.minDistance || 0) - Number(b.minDistance || 0));
    for (let i = 0; i < sorted.length; i += 1) {
        const current = sorted[i];
        const min = Number(current.minDistance || 0);
        const max = current.maxDistance == null ? null : Number(current.maxDistance);
        if (max != null && max <= min) {
            throw new ValidationError('maxDistance must be greater than minDistance');
        }
        if (i > 0) {
            const prev = sorted[i - 1];
            const prevMin = Number(prev.minDistance || 0);
            const prevMax = prev.maxDistance == null ? null : Number(prev.maxDistance);
            const effectivePrevMax = prevMax == null ? Infinity : prevMax;
            if (min < effectivePrevMax) {
                throw new ValidationError('Distance slabs must not overlap');
            }
            if (min === prevMin) {
                throw new ValidationError('Distance slabs must not share the same minDistance');
            }
        }
    }
}

export async function createDeliveryCommissionRule(body) {
    const existing = await FoodDeliveryCommissionRule.find({}).lean();
    const candidate = [
        ...existing,
        {
            minDistance: body.minDistance,
            maxDistance: body.maxDistance ?? null,
            commissionPerKm: body.commissionPerKm,
            basePayout: body.basePayout,
            status: body.status ?? true
        }
    ];
    validateCommissionRuleSet(candidate);
    const created = await FoodDeliveryCommissionRule.create({
        name: body.name || '',
        minDistance: body.minDistance,
        maxDistance: body.maxDistance ?? null,
        commissionPerKm: body.commissionPerKm,
        basePayout: body.basePayout,
        status: body.status ?? true
    });
    return created.toObject();
}

export async function updateDeliveryCommissionRule(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const existing = await FoodDeliveryCommissionRule.find({}).lean();
    const candidate = existing.map((r) =>
        String(r._id) === String(id)
            ? {
                  ...r,
                  minDistance: body.minDistance,
                  maxDistance: body.maxDistance ?? null,
                  commissionPerKm: body.commissionPerKm,
                  basePayout: body.basePayout,
                  status: r.status !== false
              }
            : r
    );
    validateCommissionRuleSet(candidate);
    const updated = await FoodDeliveryCommissionRule.findByIdAndUpdate(
        id,
        {
            $set: {
                name: body.name || '',
                minDistance: body.minDistance,
                maxDistance: body.maxDistance ?? null,
                commissionPerKm: body.commissionPerKm,
                basePayout: body.basePayout
            }
        },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteDeliveryCommissionRule(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodDeliveryCommissionRule.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleDeliveryCommissionRuleStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodDeliveryCommissionRule.findByIdAndUpdate(
        id,
        { $set: { status: Boolean(status) } },
        { new: true }
    ).lean();
    return updated;
}

// ----- Fee Settings (admin) -----
export async function getFeeSettings() {
    const doc = await FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    // If not configured yet, return null so UI does not show defaults automatically.
    return { feeSettings: doc || null };
}

export async function upsertFeeSettings(body) {
    // Single active doc pattern: keep only one active record.
    const existing = await FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 });
    if (existing) {
        const $set = {};
        const $unset = {};

        if (body.deliveryFee === null) $unset.deliveryFee = 1;
        else if (body.deliveryFee !== undefined) $set.deliveryFee = body.deliveryFee;

        if (body.deliveryFeeRanges !== undefined) $set.deliveryFeeRanges = body.deliveryFeeRanges;

        if (body.freeDeliveryUpTo === null) $unset.freeDeliveryUpTo = 1;
        else if (body.freeDeliveryUpTo !== undefined) $set.freeDeliveryUpTo = body.freeDeliveryUpTo;

        if (body.freeDeliveryThreshold === null) $unset.freeDeliveryThreshold = 1;
        else if (body.freeDeliveryThreshold !== undefined) $set.freeDeliveryThreshold = body.freeDeliveryThreshold;

        if (body.platformFee === null) $unset.platformFee = 1;
        else if (body.platformFee !== undefined) $set.platformFee = body.platformFee;

        if (body.packagingFee === null) $unset.packagingFee = 1;
        else if (body.packagingFee !== undefined) $set.packagingFee = body.packagingFee;

        if (body.gstRate === null) $unset.gstRate = 1;
        else if (body.gstRate !== undefined) $set.gstRate = body.gstRate;

        if (body.deliveryBonusAmount === null) $unset.deliveryBonusAmount = 1;
        else if (body.deliveryBonusAmount !== undefined) $set.deliveryBonusAmount = body.deliveryBonusAmount;

        if (body.isActive !== undefined) $set.isActive = body.isActive;

        const update = {};
        if (Object.keys($set).length) update.$set = $set;
        if (Object.keys($unset).length) update.$unset = $unset;
        if (!Object.keys(update).length) return existing.toObject();

        const updated = await FoodFeeSettings.findByIdAndUpdate(existing._id, update, { new: true }).lean();
        return updated;
    }

    const payload = {
        deliveryFeeRanges: body.deliveryFeeRanges ?? [],
        isActive: body.isActive !== false
    };
    if (body.deliveryFee !== undefined && body.deliveryFee !== null) payload.deliveryFee = body.deliveryFee;
    if (body.freeDeliveryUpTo !== undefined && body.freeDeliveryUpTo !== null) payload.freeDeliveryUpTo = body.freeDeliveryUpTo;
    if (body.freeDeliveryThreshold !== undefined && body.freeDeliveryThreshold !== null) payload.freeDeliveryThreshold = body.freeDeliveryThreshold;
    if (body.platformFee !== undefined && body.platformFee !== null) payload.platformFee = body.platformFee;
    if (body.packagingFee !== undefined && body.packagingFee !== null) payload.packagingFee = body.packagingFee;
    if (body.gstRate !== undefined && body.gstRate !== null) payload.gstRate = body.gstRate;
    if (body.deliveryBonusAmount !== undefined && body.deliveryBonusAmount !== null) payload.deliveryBonusAmount = body.deliveryBonusAmount;

    const created = await FoodFeeSettings.create(payload);
    return created.toObject();
}

// ----- Referral Settings (admin) -----
export async function getReferralSettings() {
    const doc = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    return { referralSettings: doc || null };
}

export async function upsertReferralSettings(body = {}) {
    const existing = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 });
    if (existing) {
        const $set = {};

        if (body.referralRewardUser !== undefined) $set.referralRewardUser = Math.max(0, Number(body.referralRewardUser) || 0);
        if (body.referralRewardDelivery !== undefined) $set.referralRewardDelivery = Math.max(0, Number(body.referralRewardDelivery) || 0);
        if (body.referralLimitUser !== undefined) $set.referralLimitUser = Math.max(0, Number(body.referralLimitUser) || 0);
        if (body.referralLimitDelivery !== undefined) $set.referralLimitDelivery = Math.max(0, Number(body.referralLimitDelivery) || 0);
        if (body.isActive !== undefined) $set.isActive = Boolean(body.isActive);

        if (!Object.keys($set).length) return existing.toObject();
        const updated = await FoodReferralSettings.findByIdAndUpdate(existing._id, { $set }, { new: true }).lean();
        return updated;
    }

    const created = await FoodReferralSettings.create({
        referralRewardUser: Math.max(0, Number(body.referralRewardUser) || 0),
        referralRewardDelivery: Math.max(0, Number(body.referralRewardDelivery) || 0),
        referralLimitUser: Math.max(0, Number(body.referralLimitUser) || 0),
        referralLimitDelivery: Math.max(0, Number(body.referralLimitDelivery) || 0),
        isActive: body.isActive !== false
    });
    return created.toObject();
}

// ----- Safety / Emergency Reports (admin) -----
export async function getSafetyEmergencyReports(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.status && ['unread', 'read', 'urgent', 'resolved'].includes(String(query.status))) {
        filter.status = String(query.status);
    }
    if (query.priority && ['low', 'medium', 'high', 'critical'].includes(String(query.priority))) {
        filter.priority = String(query.priority);
    }
    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 120);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
            { userName: { $regex: term, $options: 'i' } },
            { userEmail: { $regex: term, $options: 'i' } },
            { message: { $regex: term, $options: 'i' } }
        ];
    }

    const [list, total] = await Promise.all([
        FoodSafetyEmergencyReport.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        FoodSafetyEmergencyReport.countDocuments(filter)
    ]);

    return {
        safetyEmergencies: list || [],
        pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
    };
}

export async function updateSafetyEmergencyStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const next = String(status);
    if (!['unread', 'read', 'urgent', 'resolved'].includes(next)) throw new ValidationError('Invalid status');
    const updated = await FoodSafetyEmergencyReport.findByIdAndUpdate(
        id,
        { $set: { status: next } },
        { new: true }
    ).lean();
    return updated;
}

export async function updateSafetyEmergencyPriority(id, priority) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const next = String(priority);
    if (!['low', 'medium', 'high', 'critical'].includes(next)) throw new ValidationError('Invalid priority');
    const updated = await FoodSafetyEmergencyReport.findByIdAndUpdate(
        id,
        { $set: { priority: next } },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteSafetyEmergencyReport(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const deleted = await FoodSafetyEmergencyReport.findByIdAndDelete(id).lean();
    return deleted;
}

export async function getContactMessages(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    // Fix old records with 'User' instead of 'FoodUser' for population to work
    await FeedbackExperience.updateMany({ userModel: 'User' }, { $set: { userModel: 'FoodUser' } });

    const filter = {};
    if (query.rating && !isNaN(query.rating)) {
        filter.rating = parseInt(query.rating);
    }

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');
        
        const [users, restaurants, partners] = await Promise.all([
            FoodUser.find({
                $or: [{ name: searchRegex }, { email: searchRegex }, { phone: searchRegex }]
            }).select('_id').lean(),
            FoodRestaurant.find({
                $or: [{ restaurantName: searchRegex }, { ownerEmail: searchRegex }, { ownerPhone: searchRegex }]
            }).select('_id').lean(),
            FoodDeliveryPartner.find({
                $or: [{ name: searchRegex }, { email: searchRegex }, { phone: searchRegex }]
            }).select('_id').lean()
        ]);

        filter.$or = [
            { comment: searchRegex },
            { userId: { $in: [...users.map(u => u._id), ...restaurants.map(r => r._id), ...partners.map(p => p._id)] } }
        ];
    }

    const [list, total] = await Promise.all([
        FeedbackExperience.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId')
            .lean(),
        FeedbackExperience.countDocuments(filter)
    ]);

    const reviews = list.map((doc) => {
        const user = (doc.userId && typeof doc.userId === 'object') ? doc.userId : {};
        return {
            _id: doc._id,
            customer: {
                name: user.name || user.restaurantName || 'Unknown',
                email: user.email || user.ownerEmail || 'N/A',
                phone: user.phone || user.ownerPhone || 'N/A'
            },
            comment: doc.comment || '',
            rating: doc.rating || 0,
            submittedAt: doc.createdAt,
            module: doc.module
        };
    });

    return {
        reviews,
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
        }
    };
}

// ----- Delivery Cash Limit (admin) -----
export async function getDeliveryCashLimitSettings() {
    const doc = await FoodDeliveryCashLimit.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    const settings = doc || { deliveryCashLimit: 0, deliveryWithdrawalLimit: 100, isActive: true };
    return {
        deliveryCashLimit: Number(settings.deliveryCashLimit) || 0,
        deliveryWithdrawalLimit: Number(settings.deliveryWithdrawalLimit) || 100
    };
}

export async function upsertDeliveryCashLimitSettings(body = {}) {
    const existing = await FoodDeliveryCashLimit.findOne({ isActive: true }).sort({ createdAt: -1 });
    const nextCashLimit = body.deliveryCashLimit;
    const nextWithdrawalLimit = body.deliveryWithdrawalLimit;

    if (existing) {
        if (nextCashLimit !== undefined) existing.deliveryCashLimit = Math.max(0, Number(nextCashLimit) || 0);
        if (nextWithdrawalLimit !== undefined) existing.deliveryWithdrawalLimit = Math.max(0, Number(nextWithdrawalLimit) || 0);
        await existing.save();
        return {
            deliveryCashLimit: existing.deliveryCashLimit,
            deliveryWithdrawalLimit: existing.deliveryWithdrawalLimit
        };
    }

    const created = await FoodDeliveryCashLimit.create({
        deliveryCashLimit: nextCashLimit !== undefined ? Math.max(0, Number(nextCashLimit) || 0) : 0,
        deliveryWithdrawalLimit: nextWithdrawalLimit !== undefined ? Math.max(0, Number(nextWithdrawalLimit) || 0) : 100,
        isActive: true
    });

    return {
        deliveryCashLimit: created.deliveryCashLimit,
        deliveryWithdrawalLimit: created.deliveryWithdrawalLimit
    };
}

// ----- Delivery Emergency Help (admin) -----
export async function getDeliveryEmergencyHelp() {
    const doc = await FoodDeliveryEmergencyHelp.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    const data = doc || {
        medicalEmergency: '',
        accidentHelpline: '',
        contactPolice: '',
        insurance: '',
        teamLeader: '',
        isActive: true
    };
    return {
        medicalEmergency: data.medicalEmergency || '',
        accidentHelpline: data.accidentHelpline || '',
        contactPolice: data.contactPolice || '',
        insurance: data.insurance || '',
        teamLeader: data.teamLeader || ''
    };
}

export async function upsertDeliveryEmergencyHelp(body = {}) {
    const existing = await FoodDeliveryEmergencyHelp.findOne({ isActive: true }).sort({ createdAt: -1 });
    if (existing) {
        if (body.medicalEmergency !== undefined) existing.medicalEmergency = String(body.medicalEmergency || '').trim();
        if (body.accidentHelpline !== undefined) existing.accidentHelpline = String(body.accidentHelpline || '').trim();
        if (body.contactPolice !== undefined) existing.contactPolice = String(body.contactPolice || '').trim();
        if (body.insurance !== undefined) existing.insurance = String(body.insurance || '').trim();
        if (body.teamLeader !== undefined) existing.teamLeader = String(body.teamLeader || '').trim();
        await existing.save();
        return {
            medicalEmergency: existing.medicalEmergency || '',
            accidentHelpline: existing.accidentHelpline || '',
            contactPolice: existing.contactPolice || '',
            insurance: existing.insurance || '',
            teamLeader: existing.teamLeader || ''
        };
    }
    const created = await FoodDeliveryEmergencyHelp.create({
        medicalEmergency: String(body.medicalEmergency || '').trim(),
        accidentHelpline: String(body.accidentHelpline || '').trim(),
        contactPolice: String(body.contactPolice || '').trim(),
        insurance: String(body.insurance || '').trim(),
        teamLeader: String(body.teamLeader || '').trim(),
        isActive: true
    });
    return {
        medicalEmergency: created.medicalEmergency || '',
        accidentHelpline: created.accidentHelpline || '',
        contactPolice: created.contactPolice || '',
        insurance: created.insurance || '',
        teamLeader: created.teamLeader || ''
    };
}

export async function getRestaurantReviews(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {
        'ratings.restaurant.rating': { $exists: true, $ne: null }
    };

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');
        
        const restaurants = await FoodRestaurant.find({
            $or: [{ restaurantName: searchRegex }]
        }).select('_id').lean();
        
        const customers = await FoodUser.find({
            $or: [{ name: searchRegex }, { email: searchRegex }]
        }).select('_id').lean();

        filter.$or = [
            { orderId: searchRegex },
            { 'ratings.restaurant.comment': searchRegex },
            { restaurantId: { $in: restaurants.map(r => r._id) } },
            { userId: { $in: customers.map(c => c._id) } }
        ];
    }

    const [docs, total] = await Promise.all([
        FoodOrder.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId', 'name email phone')
            .populate('restaurantId', 'restaurantName')
            .select('orderId userId restaurantId ratings.restaurant createdAt')
            .lean(),
        FoodOrder.countDocuments(filter)
    ]);

    const reviews = docs.map((doc, index) => ({
        sl: skip + index + 1,
        orderId: doc.orderId,
        restaurant: doc.restaurantId?.restaurantName || 'Unknown',
        restaurantId: doc.restaurantId?._id || 'N/A',
        customer: doc.userId?.name || 'Unknown',
        customerId: doc.userId?._id || 'N/A',
        review: doc.ratings?.restaurant?.comment || '',
        rating: doc.ratings?.restaurant?.rating || 0,
        submittedAt: doc.createdAt
    }));

    return { reviews, total, page, limit };
}

export async function getRestaurantById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const restaurant = await FoodRestaurant.findById(id)
        .select('-__v')
        .populate('zoneId', 'name zoneName serviceLocation isActive')
        .populate('kitchenPartnerId', 'companyName')
        .lean();
    if (!restaurant) return null;
    // The zones of the vendor's city: the only ones it may also deliver to ("Zones served").
    const ownZone = restaurant.zoneId?._id || restaurant.zoneId;
    if (ownZone) {
        const { cityIdForZone, zoneIdsForCity } = await import('../../../dailymealbox/platform/platformConfig.service.js');
        restaurant.cityZoneIds = (await zoneIdsForCity(await cityIdForZone(ownZone))).map(String);
    }
    return restaurant;
}

export async function getRestaurantAnalytics(restaurantId) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) return null;
    const rId = new mongoose.Types.ObjectId(restaurantId);

    const [restaurant, commissionDoc, orders, txRows] = await Promise.all([
        FoodRestaurant.findById(rId).lean(),
        FoodRestaurantCommission.findOne({ restaurantId: rId, status: { $ne: false } }).lean(),
        FoodOrder.find({ restaurantId: rId }).lean(),
        FoodTransaction.find({ restaurantId: rId })
            .populate('orderId', 'orderStatus createdAt pricing')
            .sort({ createdAt: -1 })
            .lean(),
    ]);

    if (!restaurant) return null;

    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    const completedOrders = orders.filter(o => o.orderStatus === 'delivered');
    const cancelledOrders = orders.filter(o => ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'].includes(o.orderStatus));

    // Money metrics should come from the ledger (FoodTransaction), not FoodOrder.
    const completedTx = (txRows || []).filter((tx) => {
        const orderStatus = tx?.orderId?.orderStatus;
        if (orderStatus) return orderStatus === 'delivered';
        return tx?.status === 'captured' || tx?.status === 'authorized' || tx?.status === 'settled';
    });

    const sum = (arr, pick) => (arr || []).reduce((s, it) => s + (Number(pick(it)) || 0), 0);

    // 1) Total order value (gross customer paid)
    const totalRevenue = sum(completedTx, (tx) => tx?.amounts?.totalCustomerPaid ?? tx?.pricing?.total ?? tx?.orderId?.pricing?.total);

    // 2) Restaurant share (payout to restaurant)
    const restaurantEarning = sum(completedTx, (tx) => tx?.amounts?.restaurantShare);

    // 3) Restaurant commission paid to admin
    const totalCommission = sum(completedTx, (tx) => tx?.amounts?.restaurantCommission ?? tx?.pricing?.restaurantCommission);

    // 4) Restaurant profit (in this system, equals restaurant share)
    const restaurantProfit = restaurantEarning;

    const monthlyOrdersList = orders.filter(o => {
        const d = new Date(o.createdAt);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    });
    const monthlyCompletedTx = completedTx.filter((tx) => {
        const d = new Date(tx?.createdAt || tx?.orderId?.createdAt || 0);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    });
    const monthlyProfit = sum(monthlyCompletedTx, (tx) => tx?.amounts?.restaurantShare);

    const yearlyOrdersList = orders.filter(o => {
        const d = new Date(o.createdAt);
        return d.getFullYear() === currentYear;
    });
    const yearlyCompletedTx = completedTx.filter((tx) => {
        const d = new Date(tx?.createdAt || tx?.orderId?.createdAt || 0);
        return d.getFullYear() === currentYear;
    });
    const yearlyProfit = sum(yearlyCompletedTx, (tx) => tx?.amounts?.restaurantShare);

    const totalOrdersCount = orders.length;
    const avgOrderValue = completedTx.length > 0 ? totalRevenue / completedTx.length : 0;

    const uniqueCustomers = new Set(orders.map(o => String(o.userId))).size;
    const customerOrderCounts = orders.reduce((acc, o) => {
        const uid = String(o.userId);
        acc[uid] = (acc[uid] || 0) + 1;
        return acc;
    }, {});
    const repeatCustomers = Object.values(customerOrderCounts).filter(count => count > 1).length;

    // 5) Restaurant commission percent
    const commissionType = commissionDoc?.defaultCommission?.type || 'percentage';
    const commissionValue = Number(commissionDoc?.defaultCommission?.value || 0) || 0;
    const completedSubtotal = sum(completedTx, (tx) => tx?.pricing?.subtotal ?? tx?.orderId?.pricing?.subtotal);
    const computedCommissionPercent =
        commissionType === 'percentage'
            ? commissionValue
            : (completedSubtotal > 0 ? (totalCommission / completedSubtotal) * 100 : 0);

    const analytics = {
        totalOrders: totalOrdersCount,
        cancelledOrders: cancelledOrders.length,
        completedOrders: completedOrders.length,
        averageRating: Number(restaurant.rating || 0),
        totalRatings: Number(restaurant.totalRatings || 0),
        commissionPercentage: computedCommissionPercent,
        monthlyProfit,
        yearlyProfit,
        averageOrderValue: avgOrderValue,
        totalRevenue,
        totalCommission,
        restaurantEarning, // restaurant share
        restaurantProfit,
        monthlyOrders: monthlyOrdersList.length,
        yearlyOrders: yearlyOrdersList.length,
        averageMonthlyProfit: monthlyProfit, // Placeholder: can be improved if historical data exists
        averageYearlyProfit: yearlyProfit,   // Placeholder: can be improved if historical data exists
        status: restaurant.status === 'approved' ? 'active' : 'inactive',
        joinDate: restaurant.createdAt,
        totalCustomers: uniqueCustomers,
        repeatCustomers,
        cancellationRate: totalOrdersCount > 0 ? (cancelledOrders.length / totalOrdersCount) * 100 : 0,
        completionRate: totalOrdersCount > 0 ? (completedOrders.length / totalOrdersCount) * 100 : 0
    };

    const paymentSummary = {
        // Pricing (what customer paid components)
        subtotal: sum(completedTx, (tx) => tx?.pricing?.subtotal ?? tx?.orderId?.pricing?.subtotal),
        tax: sum(completedTx, (tx) => tx?.pricing?.tax ?? tx?.amounts?.taxAmount ?? tx?.orderId?.pricing?.tax),
        packagingFee: sum(completedTx, (tx) => tx?.pricing?.packagingFee ?? tx?.orderId?.pricing?.packagingFee),
        deliveryFee: sum(completedTx, (tx) => tx?.pricing?.deliveryFee ?? tx?.orderId?.pricing?.deliveryFee),
        platformFee: sum(completedTx, (tx) => tx?.pricing?.platformFee ?? tx?.orderId?.pricing?.platformFee),
        discount: sum(completedTx, (tx) => tx?.pricing?.discount ?? tx?.orderId?.pricing?.discount),
        total: totalRevenue,
        currency: 'INR',

        // Split (who got what)
        restaurantShare: restaurantEarning,
        restaurantCommission: totalCommission,
        riderShare: sum(completedTx, (tx) => tx?.amounts?.riderShare),
        platformNetProfit: sum(completedTx, (tx) => tx?.amounts?.platformNetProfit),
    };

    return { restaurant, analytics, paymentSummary };
}

export async function getRestaurantMenuById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id).select('menu').lean();
    if (!doc) return null;
    return doc.menu || { sections: [] };
}

export async function updateRestaurantMenuById(id, menu) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;
    const sections = Array.isArray(menu?.sections) ? menu.sections : [];
    doc.menu = { sections };
    await doc.save();
    return doc.menu || { sections: [] };
}

export async function getPendingRestaurants() {
    // KitchenPartner (imported at the top) is registered, so kitchenPartnerId can be populated below.
    void KitchenPartner;
    const restaurants = await FoodRestaurant.find({
        $or: [
            { status: { $in: ['pending', 'rejected'] } },
            { zoneChangeStatus: 'pending' },
            { zoneChangeStatus: 'rejected' }
        ]
    })
        .populate('zoneId', 'name zoneName')
        .populate('pendingZoneId', 'name zoneName')
        .populate('kitchenPartnerId', 'companyName')
        .sort({ createdAt: -1 })
        .lean();

    // Zone changes: how many active subscribers would be left with an address outside the zones the vendor serves after
    // the change (their deliveries would no longer match the vendor's zone), so the admin sees the impact before approving.
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const changing = restaurants.filter((r) => r.zoneChangeStatus === 'pending' && r.pendingZoneId);
    const impact = new Map();
    for (const r of changing) {
        const served = new Set([String(r.pendingZoneId?._id || r.pendingZoneId), ...(r.deliveryZoneIds || []).map(String)]);
        const subs = await DMBSubscription.find({ status: { $in: ['active', 'paused'] }, $or: [{ vendorId: r._id }, { 'rotation.vendorId': r._id }] })
            .select('deliveryAddress.zoneId dayAddresses.address.zoneId').lean();
        const outside = subs.filter((sub) => {
            const zones = [sub.deliveryAddress?.zoneId, ...(sub.dayAddresses || []).map((d) => d.address?.zoneId)].filter(Boolean).map(String);
            return zones.some((z) => !served.has(z));
        }).length;
        impact.set(String(r._id), { activeSubscribers: subs.length, subscribersOutsideNewZone: outside });
    }

    return restaurants.map((r, i) => {
        const isZoneChange = r.zoneChangeStatus === 'pending' || r.zoneChangeStatus === 'rejected';
        const currentZoneName = r.zoneId?.zoneName || r.zoneId?.name || null;
        
        let zoneName = r.zoneId?.zoneName || r.zoneId?.name || null;
        let location = r.location;
        let addressLine1 = r.addressLine1;
        let addressLine2 = r.addressLine2;
        let area = r.area || r.location?.area;
        let city = r.city || r.location?.city;
        let state = r.state || r.location?.state;
        let pincode = r.pincode || r.location?.pincode;
        let landmark = r.landmark;
        let status = r.status;
        let pendingUpdateReason = r.pendingUpdateReason;
        let rejectionReason = r.rejectionReason;

        if (isZoneChange) {
            zoneName = r.pendingZoneId?.zoneName || r.pendingZoneId?.name || zoneName;
            status = r.zoneChangeStatus;
            pendingUpdateReason = 'Zone Change Request';
            rejectionReason = r.zoneChangeRejectionReason;

            if (r.pendingLocation) {
                location = r.pendingLocation;
                addressLine1 = r.pendingLocation.addressLine1 || addressLine1;
                addressLine2 = r.pendingLocation.addressLine2 || addressLine2;
                area = r.pendingLocation.area || area;
                city = r.pendingLocation.city || city;
                state = r.pendingLocation.state || state;
                pincode = r.pendingLocation.pincode || pincode;
                landmark = r.pendingLocation.landmark || landmark;
            }
        }

        return {
            ...r,
            sl: i + 1,
            zone: zoneName,
            status,
            pendingUpdateReason,
            rejectionReason,
            location,
            addressLine1,
            addressLine2,
            area,
            city,
            state,
            pincode,
            landmark,
            // Zone change requests: what changes and for whom (the list otherwise looks like a new registration).
            requestType: isZoneChange ? 'zone_change' : 'registration',
            currentZoneName: isZoneChange ? currentZoneName : null,
            requestedZoneName: isZoneChange ? zoneName : null,
            ...(impact.get(String(r._id)) || {})
        };
    });
}

export async function updateRestaurantById(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    const toStr = (v) => (v != null ? String(v).trim() : '');
    const toFinite = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
    };

    if (body.name !== undefined || body.restaurantName !== undefined) {
        const name = toStr(body.name !== undefined ? body.name : body.restaurantName);
        if (!name) throw new ValidationError('Restaurant name cannot be empty');
        doc.restaurantName = name;
    }

    if (body.ownerName !== undefined) doc.ownerName = toStr(body.ownerName);
    if (body.ownerEmail !== undefined) doc.ownerEmail = toStr(body.ownerEmail).toLowerCase();
    if (body.ownerPhone !== undefined) doc.ownerPhone = toStr(body.ownerPhone);
    if (body.primaryContactNumber !== undefined) doc.primaryContactNumber = toStr(body.primaryContactNumber);

    if (body.pureVegRestaurant !== undefined) {
        doc.pureVegRestaurant = parseBooleanLike(body.pureVegRestaurant, 'pureVegRestaurant');
    }

    if (body.isAcceptingOrders !== undefined) {
        doc.isAcceptingOrders = parseBooleanLike(body.isAcceptingOrders, 'isAcceptingOrders');
    }

    if (body.cuisines !== undefined) {
        if (Array.isArray(body.cuisines)) {
            doc.cuisines = body.cuisines
                .map((c) => toStr(c))
                .filter(Boolean)
                .slice(0, 50);
        } else if (typeof body.cuisines === 'string') {
            doc.cuisines = body.cuisines
                .split(',')
                .map((c) => toStr(c))
                .filter(Boolean)
                .slice(0, 50);
        } else {
            throw new ValidationError('cuisines must be an array or comma-separated string');
        }
    }

    if (body.openingTime !== undefined) doc.openingTime = normalizeRestaurantTime(body.openingTime) || '';
    if (body.closingTime !== undefined) doc.closingTime = normalizeRestaurantTime(body.closingTime) || '';
    validateOpeningClosingTimes(doc.openingTime, doc.closingTime);
    if (body.openDays !== undefined && Array.isArray(body.openDays)) {
        doc.openDays = body.openDays.map(d => toStr(d)).filter(Boolean);
    }
    if (body.offer !== undefined) doc.offer = toStr(body.offer);

    if (body.estimatedDeliveryTime !== undefined) {
        doc.estimatedDeliveryTime = toStr(body.estimatedDeliveryTime);
    }
    if (body.estimatedDeliveryTimeMinutes !== undefined) {
        const minutes = toFiniteNumber(body.estimatedDeliveryTimeMinutes);
        if (minutes === null) {
            doc.estimatedDeliveryTimeMinutes = undefined;
        } else if (minutes < 0) {
            throw new ValidationError('estimatedDeliveryTimeMinutes must be >= 0');
        } else {
            doc.estimatedDeliveryTimeMinutes = Math.round(minutes);
        }
    }

    // Business & Docs
    if (body.panNumber !== undefined) doc.panNumber = toStr(body.panNumber);
    if (body.nameOnPan !== undefined) doc.nameOnPan = toStr(body.nameOnPan);
    if (body.gstRegistered !== undefined) doc.gstRegistered = parseBooleanLike(body.gstRegistered, 'gstRegistered');
    if (body.gstNumber !== undefined) doc.gstNumber = toStr(body.gstNumber);
    if (body.gstLegalName !== undefined) doc.gstLegalName = toStr(body.gstLegalName);
    if (body.gstAddress !== undefined) doc.gstAddress = toStr(body.gstAddress);
    if (body.fssaiNumber !== undefined) doc.fssaiNumber = toStr(body.fssaiNumber);
    if (body.fssaiExpiry !== undefined) doc.fssaiExpiry = body.fssaiExpiry ? new Date(body.fssaiExpiry) : undefined;

    // Bank Details
    if (body.accountNumber !== undefined) doc.accountNumber = toStr(body.accountNumber);
    if (body.ifscCode !== undefined) doc.ifscCode = toStr(body.ifscCode);
    if (body.accountHolderName !== undefined) doc.accountHolderName = toStr(body.accountHolderName);
    if (body.accountType !== undefined) doc.accountType = toStr(body.accountType);

    // Featured Info
    if (body.featuredDish !== undefined) doc.featuredDish = toStr(body.featuredDish);
    if (body.featuredPrice !== undefined) doc.featuredPrice = toFinite(body.featuredPrice);

    // Images
    const getUrl = (v) => (v && typeof v === 'object' ? v.url : v);
    if (body.profileImage !== undefined) doc.profileImage = toStr(getUrl(body.profileImage)) || undefined;
    if (body.panImage !== undefined) doc.panImage = toStr(getUrl(body.panImage)) || undefined;
    if (body.gstImage !== undefined) doc.gstImage = toStr(getUrl(body.gstImage)) || undefined;
    if (body.fssaiImage !== undefined) doc.fssaiImage = toStr(getUrl(body.fssaiImage)) || undefined;

    if (body.menuImages !== undefined) {
        if (Array.isArray(body.menuImages)) {
            doc.menuImages = body.menuImages.map(m => toStr(getUrl(m))).filter(Boolean);
        } else {
            doc.menuImages = [toStr(getUrl(body.menuImages))].filter(Boolean);
        }
    }

    const oldKitchenPartnerId = doc.kitchenPartnerId;
    const oldVendorType = doc.vendorType;
    let isStatusApproved = doc.status === 'approved';

    if (body.vendorType !== undefined) {
        doc.vendorType = toStr(body.vendorType);
    }
    if (body.kitchenPartnerId !== undefined) {
        doc.kitchenPartnerId = body.kitchenPartnerId || null;
    }
    // ACM-126: admin-only, per pantry shop.
    if (body.pantryOrderMode !== undefined) {
        const mode = toStr(body.pantryOrderMode);
        if (!['ondemand', 'subscription'].includes(mode)) throw new ValidationError('Pantry order mode must be On-Demand or Subscription');
        doc.pantryOrderMode = mode;
    }
    // Zones the vendor delivers to besides its own (PRD §13 "Zones served"). Empty = only its own zone. Only zones of the
    // vendor's own city: food never crosses to another city.
    if (body.deliveryZoneIds !== undefined) {
        const ids = [...new Set((Array.isArray(body.deliveryZoneIds) ? body.deliveryZoneIds : []).map((z) => String(z || '').trim()).filter(Boolean))];
        if (ids.some((z) => !mongoose.Types.ObjectId.isValid(z))) throw new ValidationError('Invalid zone in Zones served');
        if (ids.length) {
            const found = await FoodZone.find({ _id: { $in: ids } }).select('_id').lean();
            if (found.length !== ids.length) throw new ValidationError('A zone in Zones served no longer exists');
            const { cityIdForZone } = await import('../../../dailymealbox/platform/platformConfig.service.js');
            const ownCity = doc.zoneId ? String(await cityIdForZone(doc.zoneId) || '') : '';
            for (const z of ids) {
                const city = String(await cityIdForZone(z) || '');
                if (ownCity && city && city !== ownCity) throw new ValidationError('Zones served must be in the same city as the vendor');
            }
        }
        // The vendor's own zone is always served, so it is kept in the list when other zones are added.
        if (ids.length && doc.zoneId && !ids.includes(String(doc.zoneId))) ids.unshift(String(doc.zoneId));
        doc.deliveryZoneIds = ids.map((z) => new mongoose.Types.ObjectId(z));
    }

    await doc.save();

    if (isStatusApproved) {
        const oldIsHomeCook = oldVendorType === 'home_cook' && !!oldKitchenPartnerId;
        const newIsHomeCook = doc.vendorType === 'home_cook' && !!doc.kitchenPartnerId;

        if (oldIsHomeCook && newIsHomeCook) {
            if (String(oldKitchenPartnerId) !== String(doc.kitchenPartnerId)) {
                await KitchenPartner.updateOne({ _id: oldKitchenPartnerId, homeCooks: { $gt: 0 } }, { $inc: { homeCooks: -1 } });
                await KitchenPartner.findByIdAndUpdate(doc.kitchenPartnerId, { $inc: { homeCooks: 1 } });
            }
        } else if (oldIsHomeCook && !newIsHomeCook) {
            await KitchenPartner.updateOne({ _id: oldKitchenPartnerId, homeCooks: { $gt: 0 } }, { $inc: { homeCooks: -1 } });
        } else if (!oldIsHomeCook && newIsHomeCook) {
            await KitchenPartner.findByIdAndUpdate(doc.kitchenPartnerId, { $inc: { homeCooks: 1 } });
        }
    }

    return FoodRestaurant.findById(id).select('-__v').populate('zoneId', 'name zoneName serviceLocation isActive').lean();
}

export async function updateRestaurantStatus(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const raw = body.status !== undefined ? body.status : body.isActive;
    const isActive = parseBooleanLike(raw, 'status');
    const newStatus = isActive ? 'approved' : 'rejected';

    const oldDoc = await FoodRestaurant.findById(id);
    if (!oldDoc) return null;

    const updated = await FoodRestaurant.findByIdAndUpdate(
        id,
        {
            $set: {
                status: newStatus,
                approvedAt: isActive ? new Date() : undefined,
                rejectedAt: isActive ? undefined : new Date(),
                rejectionReason: isActive ? undefined : 'Disabled by admin'
            }
        },
        { new: true, runValidators: false }
    ).lean();

    const isHomeCook = oldDoc.vendorType === 'home_cook' && !!oldDoc.kitchenPartnerId;
    if (isHomeCook && oldDoc.status !== 'approved' && newStatus === 'approved') {
        await KitchenPartner.findByIdAndUpdate(oldDoc.kitchenPartnerId, { 
            $push: { homeCooks: { homeKitchenId: oldDoc._id, homeKitchenName: oldDoc.restaurantName } } 
        });
    } else if (isHomeCook && oldDoc.status === 'approved' && newStatus !== 'approved') {
        await KitchenPartner.updateOne(
            { _id: oldDoc.kitchenPartnerId }, 
            { $pull: { homeCooks: { homeKitchenId: oldDoc._id } } }
        );
    }

    if (oldDoc.status !== 'approved' && newStatus === 'approved') {
        try {
            await assignDeliveryPartnerToVendor(id);
        } catch (err) {
            logger.error(`[ASSIGN-PARTNER] Failed to assign delivery partner to vendor: ${err.message}`);
        }
    }

    return updated;
}

export async function updateRestaurantLocation(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    const source = (body.location && typeof body.location === 'object') ? body.location : body;
    const toStr = (v) => (v != null ? String(v).trim() : '');

    const coordinates = Array.isArray(source.coordinates) ? source.coordinates : [];
    const lngFromCoordinates = toFiniteNumber(coordinates[0]);
    const latFromCoordinates = toFiniteNumber(coordinates[1]);
    const latitude = toFiniteNumber(source.latitude ?? latFromCoordinates);
    const longitude = toFiniteNumber(source.longitude ?? lngFromCoordinates);

    const addressLine1 = toStr(source.addressLine1 || source.formattedAddress || source.address);
    const addressLine2 = toStr(source.addressLine2);
    const area = toStr(source.area);
    const city = toStr(source.city);
    const state = toStr(source.state);
    const pincode = toStr(source.pincode || source.zipCode || source.postalCode);
    const landmark = toStr(source.landmark);
    const formattedAddress = toStr(source.formattedAddress || source.address || addressLine1);

    if (!doc.location || typeof doc.location !== 'object') {
        doc.location = { type: 'Point' };
    }
    doc.location.type = 'Point';
    if (latitude !== null && longitude !== null) {
        doc.location.latitude = latitude;
        doc.location.longitude = longitude;
        doc.location.coordinates = [longitude, latitude];
    }
    doc.location.formattedAddress = formattedAddress;
    doc.location.address = toStr(source.address || formattedAddress);
    doc.location.addressLine1 = addressLine1;
    doc.location.addressLine2 = addressLine2;
    doc.location.area = area;
    doc.location.city = city;
    doc.location.state = state;
    doc.location.pincode = pincode;
    doc.location.landmark = landmark;

    // Keep flat fields in sync for legacy readers.
    doc.addressLine1 = addressLine1;
    doc.addressLine2 = addressLine2;
    doc.area = area;
    doc.city = city;
    doc.state = state;
    doc.pincode = pincode;
    doc.landmark = landmark;

    if (body.zoneId !== undefined) {
        const zoneId = String(body.zoneId || '').trim();
        if (!zoneId) {
            doc.zoneId = undefined;
        } else if (!mongoose.Types.ObjectId.isValid(zoneId)) {
            throw new ValidationError('Invalid zoneId');
        } else {
            doc.zoneId = new mongoose.Types.ObjectId(zoneId);
        }
    }

    await doc.save();
    return FoodRestaurant.findById(id).select('-__v').populate('zoneId', 'name zoneName serviceLocation isActive').lean();
}

// ----- Categories -----
export async function getCategories(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim();
        filter.$or = [{ name: { $regex: term, $options: 'i' } }];
    }
    // Optional zone filter for admin list.
    // - zoneId=global => only global categories (zoneId missing)
    // - zoneId=<ObjectId> => only categories bound to that zone
    if (query.zoneId && String(query.zoneId).trim()) {
        const zid = String(query.zoneId).trim();
        if (zid === 'global') {
            filter.$or = [...(filter.$or || []), { zoneId: { $exists: false } }, { zoneId: null }];
        } else if (mongoose.Types.ObjectId.isValid(zid)) {
            filter.zoneId = new mongoose.Types.ObjectId(zid);
        }
    }
    if (query.approvalStatus) {
        const approvalStatus = String(query.approvalStatus);
        if (approvalStatus === 'pending') {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'pending' },
                    { approvalStatus: { $exists: false }, isApproved: false }
                ]
            }];
        } else {
            filter.approvalStatus = approvalStatus;
        }
    } else if (query.isApproved !== undefined) {
        if (query.isApproved === true) {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'approved' },
                    { approvalStatus: { $exists: false }, isApproved: { $ne: false } }
                ]
            }];
        } else {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'pending' },
                    { approvalStatus: { $exists: false }, isApproved: false }
                ]
            }];
        }
    }

    const [list, total] = await Promise.all([
        FoodCategory.find(filter)
            .sort({ sortOrder: 1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodCategory.countDocuments(filter)
    ]);

    const statsById = await backfillLegacyCategoryWorkflow(list);
    const restaurantIds = Array.from(
        new Set(
            list
                .flatMap((category) => [category?.restaurantId, category?.createdByRestaurantId])
                .map((value) => (value ? String(value) : ''))
                .filter(Boolean)
        )
    );
    const restaurants = restaurantIds.length
        ? await FoodRestaurant.find({ _id: { $in: restaurantIds } })
            .select('restaurantName ownerName ownerPhone')
            .lean()
        : [];
    const restaurantMap = new Map(restaurants.map((restaurant) => [String(restaurant._id), restaurant]));

    const hydratedList = list.map((category) => ({
        ...category,
        restaurantId: category?.restaurantId ? restaurantMap.get(String(category.restaurantId)) || category.restaurantId : category.restaurantId,
        createdByRestaurantId: category?.createdByRestaurantId ? restaurantMap.get(String(category.createdByRestaurantId)) || category.createdByRestaurantId : category.createdByRestaurantId
    }));
    const categories = hydratedList.map((category) => serializeCategoryForResponse(category, { includeCounts: true, statsById }));

    return { categories, total, page, limit };
}

export async function createCategory(body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new ValidationError('Category name is required');
    const doc = new FoodCategory({
        name,
        image: typeof body.image === 'string' ? body.image.trim() : '',
        type: typeof body.type === 'string' ? body.type.trim() : '',
        foodTypeScope: normalizeCategoryFoodTypeScope(body.foodTypeScope, 'Both'),
        zoneId:
            body.zoneId && String(body.zoneId).trim()
                ? (() => {
                    const zid = String(body.zoneId).trim();
                    if (zid === 'global') return undefined;
                    if (!mongoose.Types.ObjectId.isValid(zid)) throw new ValidationError('Invalid zoneId');
                    return new mongoose.Types.ObjectId(zid);
                })()
                : undefined,
        isActive: body.isActive !== false,
        sortOrder: Number.isFinite(Number(body.sortOrder)) ? Number(body.sortOrder) : 0,
        // Admin-created categories are globally available immediately.
        approvalStatus: 'approved',
        isApproved: true,
        approvedAt: new Date(),
        rejectionReason: '',
        restaurantId: undefined,
        createdByRestaurantId: undefined
    });
    await doc.save();
    return doc.toObject();
}

export async function approveCategory(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    doc.approvalStatus = 'approved';
    doc.isApproved = true;
    doc.approvedAt = new Date();
    doc.rejectedAt = undefined;
    doc.rejectionReason = '';
    await doc.save();
    return doc.toObject();
}

export async function rejectCategory(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;
    if (!doc.restaurantId && !doc.createdByRestaurantId) {
        throw new ValidationError('Only restaurant-created categories can be rejected');
    }

    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    doc.approvalStatus = 'rejected';
    doc.isApproved = false;
    doc.rejectionReason = String(reason || '').trim();
    doc.rejectedAt = new Date();
    doc.approvedAt = undefined;
    await doc.save();
    return doc.toObject();
}

export async function makeCategoryGlobal(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    if (!doc.restaurantId && !doc.createdByRestaurantId) {
        return doc.toObject();
    }
    if (String(doc.approvalStatus || '') !== 'approved' && doc.isApproved !== true) {
        throw new ValidationError('Only approved categories can be made global');
    }

    doc.createdByRestaurantId = doc.createdByRestaurantId || doc.restaurantId;
    doc.restaurantId = undefined;
    doc.zoneId = undefined;
    doc.approvalStatus = 'approved';
    doc.isApproved = true;
    doc.rejectionReason = '';
    doc.globalizedAt = new Date();
    doc.approvedAt = doc.approvedAt || new Date();
    await doc.save();
    return doc.toObject();
}

export async function updateCategory(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    const nextFoodTypeScope = body.foodTypeScope !== undefined
        ? normalizeCategoryFoodTypeScope(body.foodTypeScope, doc.foodTypeScope || 'Both')
        : normalizeCategoryFoodTypeScope(doc.foodTypeScope, 'Both');

    if (body.foodTypeScope !== undefined && nextFoodTypeScope !== 'Both') {
        const incompatibleFoods = await FoodItem.countDocuments({
            categoryId: doc._id,
            foodType: nextFoodTypeScope === 'Veg' ? 'Non-Veg' : 'Veg'
        });
        if (incompatibleFoods > 0) {
            throw new ValidationError(`This category already has ${incompatibleFoods} food item(s) outside the selected diet scope`);
        }
    }

    if (body.name !== undefined) doc.name = String(body.name || '').trim();
    if (body.image !== undefined) doc.image = String(body.image || '').trim();
    if (body.type !== undefined) doc.type = String(body.type || '').trim();
    if (body.foodTypeScope !== undefined) doc.foodTypeScope = nextFoodTypeScope;
    if (!doc.restaurantId && doc.createdByRestaurantId) {
        doc.zoneId = undefined;
    } else if (body.zoneId !== undefined) {
        const raw = String(body.zoneId || '').trim();
        if (!raw || raw === 'global') {
            doc.zoneId = undefined;
        } else {
            if (!mongoose.Types.ObjectId.isValid(raw)) throw new ValidationError('Invalid zoneId');
            doc.zoneId = new mongoose.Types.ObjectId(raw);
        }
    }
    if (body.isActive !== undefined) doc.isActive = body.isActive !== false;
    if (body.sortOrder !== undefined) doc.sortOrder = Number(body.sortOrder) || 0;
    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    await doc.save();
    return doc.toObject();
}

export async function deleteCategory(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const inUse = await FoodItem.countDocuments({ categoryId: id });
    if (inUse > 0) {
        throw new ValidationError('Cannot delete category while it has items');
    }
    const deleted = await FoodCategory.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleCategoryStatus(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;
    doc.isActive = !doc.isActive;
    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    await doc.save();
    return doc.toObject();
}

// ----- Restaurant Add-ons approval (admin) -----
export async function getRestaurantAddonsAdmin(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { isDeleted: { $ne: true } };

    const approvalStatus = String(query.approvalStatus || '').trim();
    if (approvalStatus && ['pending', 'approved', 'rejected'].includes(approvalStatus)) {
        filter.approvalStatus = approvalStatus;
    }

    if (query.restaurantId && mongoose.Types.ObjectId.isValid(String(query.restaurantId))) {
        filter.restaurantId = new mongoose.Types.ObjectId(String(query.restaurantId));
    }

    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 80);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const matchingRestaurantIds = await FoodRestaurant.find({
            restaurantName: { $regex: term, $options: 'i' }
        })
            .select('_id')
            .lean();

        filter.$or = [
            { 'draft.name': { $regex: term, $options: 'i' } },
            { restaurantId: { $in: matchingRestaurantIds.map((restaurant) => restaurant._id) } }
        ];
    }

    const [list, total] = await Promise.all([
        FoodAddon.find(filter)
            .sort({ requestedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('restaurantId', 'restaurantName ownerName ownerPhone')
            .lean(),
        FoodAddon.countDocuments(filter)
    ]);

    const addons = list.map((a) => ({
        id: a._id,
        _id: a._id,
        restaurantId: a.restaurantId?._id ? String(a.restaurantId._id) : String(a.restaurantId),
        restaurant: a.restaurantId?._id
            ? {
                _id: a.restaurantId._id,
                name: a.restaurantId.restaurantName || '',
                ownerName: a.restaurantId.ownerName || '',
                ownerPhone: a.restaurantId.ownerPhone || ''
            }
            : null,
        approvalStatus: a.approvalStatus || 'pending',
        rejectionReason: a.rejectionReason || '',
        requestedAt: a.requestedAt,
        approvedAt: a.approvedAt,
        rejectedAt: a.rejectedAt,
        isAvailable: a.isAvailable !== false,
        draft: a.draft || null,
        published: a.published || null,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt
    }));

    return { addons, total, page, limit };
}

export async function updateRestaurantAddonAdmin(addonId, body) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));
    
    const addon = await FoodAddon.findOne({ _id, isDeleted: { $ne: true } });
    if (!addon) return null;

    const updatePayload = {};
    if (body.name !== undefined) updatePayload.name = String(body.name || '').trim();
    if (body.description !== undefined) updatePayload.description = String(body.description || '').trim();
    if (body.price !== undefined) {
        const p = Number(body.price);
        if (!Number.isFinite(p) || p < 0) throw new ValidationError('Price must be a valid positive number');
        updatePayload.price = p;
    }
    if (body.image !== undefined) updatePayload.image = String(body.image || '').trim();
    if (body.images !== undefined && Array.isArray(body.images)) {
        updatePayload.images = body.images.map(img => typeof img === 'string' ? img : img?.url).filter(Boolean);
    } else if (updatePayload.image) {
        updatePayload.images = [updatePayload.image];
    }

    // Update draft fields
    if (addon.draft) {
        Object.assign(addon.draft, updatePayload);
    } else {
        addon.draft = updatePayload;
    }

    // If already approved, update published state as well
    if (addon.approvalStatus === 'approved') {
        if (addon.published) {
            Object.assign(addon.published, updatePayload);
        } else {
            addon.published = updatePayload;
        }
    }

    if (body.isAvailable !== undefined) {
        addon.isAvailable = body.isAvailable === true;
    }

    await addon.save();
    return addon.toObject();
}

export async function approveRestaurantAddon(addonId) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));

    // Use update pipeline to copy draft -> published atomically.
    const updated = await FoodAddon.findOneAndUpdate(
        { _id, isDeleted: { $ne: true } },
        [
            {
                $set: {
                    published: '$draft',
                    approvalStatus: 'approved',
                    approvedAt: '$$NOW',
                    rejectedAt: null,
                    rejectionReason: ''
                }
            }
        ],
        { new: true }
    ).lean();

    if (updated?.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated.restaurantId }],
                {
                    title: 'Addon Approved! ✅',
                    body: `Your addon "${updated.published?.name || 'New Addon'}" has been approved and is now live.`,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: 'addon_approved',
                        addonId: String(updated._id),
                        restaurantId: String(updated.restaurantId)
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send addon approval notification:', e);
        }
    }

    return updated || null;
}

export async function rejectRestaurantAddon(addonId, reason) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));
    const rejectionReason = String(reason || '').trim();
    if (!rejectionReason) {
        throw new ValidationError('Rejection reason is required');
    }
    const updated = await FoodAddon.findOneAndUpdate(
        { _id, isDeleted: { $ne: true } },
        {
            $set: {
                approvalStatus: 'rejected',
                rejectionReason,
                rejectedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (updated?.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated.restaurantId }],
                {
                    title: 'Addon Rejected ❌',
                    body: `Your addon request for "${updated.draft?.name || 'New Addon'}" was rejected. Reason: ${rejectionReason}`,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: 'addon_rejected',
                        addonId: String(updated._id),
                        restaurantId: String(updated.restaurantId),
                        reason: rejectionReason
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send addon rejection notification:', e);
        }
    }

    return updated || null;
}

// ----- Foods (separate collection) -----
export async function getFoods(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const filter = {};

    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = query.restaurantId;
    }
    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim();
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { categoryName: { $regex: term, $options: 'i' } }
        ];
    }
    if (query.approvalStatus && ['pending', 'approved', 'rejected'].includes(String(query.approvalStatus))) {
        filter.approvalStatus = String(query.approvalStatus);
    }

    const [list, total] = await Promise.all([
        FoodItem.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodItem.countDocuments(filter)
    ]);

    const restaurantIds = Array.from(new Set(list.map((f) => String(f.restaurantId)).filter(Boolean)));
    const restaurants = restaurantIds.length
        ? await FoodRestaurant.find({ _id: { $in: restaurantIds } }).select('restaurantName').lean()
        : [];
    const restaurantMap = new Map(restaurants.map((r) => [String(r._id), r.restaurantName]));

    const foods = list.map((f) => ({
        id: f._id,
        _id: f._id,
        restaurantId: f.restaurantId,
        restaurantName: restaurantMap.get(String(f.restaurantId)) || 'Unknown Restaurant',
        categoryId: f.categoryId || null,
        categoryName: f.categoryName || '',
        name: f.name,
        description: f.description || '',
        price: getFoodDisplayPrice(f),
        variants: serializeFoodVariants(f.variants),
        variations: serializeFoodVariants(f.variants),
        image: f.image || '',
        foodType: f.foodType || 'Non-Veg',
        isAvailable: f.isAvailable !== false,
        preparationTime: f.preparationTime || '',
        approvalStatus: f.approvalStatus || 'approved',
        createdAt: f.createdAt,
        updatedAt: f.updatedAt
    }));

    return { foods, total, page, limit };
}

const resolveAdminFoodCategory = async ({ categoryId, categoryName, foodType, pureVegRestaurant }) => {
    let resolvedCategoryId = null;
    let resolvedCategoryName = typeof categoryName === 'string' ? categoryName.trim() : '';
    let categoryDoc = null;

    if (categoryId) {
        if (!mongoose.Types.ObjectId.isValid(categoryId)) {
            throw new ValidationError('Invalid category id');
        }
        categoryDoc = await FoodCategory.findById(categoryId)
            .select('name foodTypeScope')
            .lean();
        if (!categoryDoc?._id) {
            throw new ValidationError('Category not found');
        }
        resolvedCategoryId = categoryDoc._id;
        resolvedCategoryName = categoryDoc.name || resolvedCategoryName;
    }

    if (!resolvedCategoryName) {
        throw new ValidationError('Category is required');
    }

    if (categoryDoc?.foodTypeScope) {
        if (pureVegRestaurant && String(categoryDoc.foodTypeScope || '') !== 'Veg') {
            throw new ValidationError('Pure veg restaurants can only use veg categories');
        }
        if (!categoryAllowsFoodType(categoryDoc.foodTypeScope, foodType)) {
            throw new ValidationError(`This ${categoryDoc.foodTypeScope} category cannot accept ${foodType} food`);
        }
    }

    return {
        categoryId: resolvedCategoryId,
        categoryName: resolvedCategoryName
    };
};

const getAdminFoodCreatePricing = (body = {}) => {
    const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
    if (variants.length > 0) {
        return {
            price: getFoodDisplayPrice({ variants }),
            variants
        };
    }

    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0) throw new ValidationError('Price must be greater than 0');
    return {
        price,
        variants: []
    };
};

const getAdminFoodUpdatedPricing = (existing = {}, body = {}) => {
    const variantsTouched = body.variants !== undefined || body.variations !== undefined;
    const existingHasVariants = hasFoodVariants(existing);
    const update = {};

    if (variantsTouched) {
        const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
        update.variants = variants;

        if (variants.length > 0) {
            update.price = getFoodDisplayPrice({ variants });
            return update;
        }

        const nextBasePrice = body.price !== undefined ? Number(body.price) : Number(existingHasVariants ? NaN : existing.price);
        if (!Number.isFinite(nextBasePrice) || nextBasePrice <= 0) {
            throw new ValidationError('Base price must be greater than 0 when variants are removed');
        }
        update.price = nextBasePrice;
        return update;
    }

    if (body.price !== undefined) {
        if (existingHasVariants) {
            throw new ValidationError('Update variants instead of base price for foods with variants');
        }
        const price = Number(body.price);
        if (!Number.isFinite(price) || price <= 0) throw new ValidationError('Price must be greater than 0');
        update.price = price;
    }

    return update;
};

export async function createFood(body) {
    const restaurantId = body.restaurantId;
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Valid restaurantId is required');
    }
    const restaurant = await FoodRestaurant.findById(restaurantId)
        .select('pureVegRestaurant')
        .lean();
    if (!restaurant?._id) {
        throw new ValidationError('Restaurant not found');
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new ValidationError('Food name is required');
    const foodType = body.foodType === 'Veg' ? 'Veg' : 'Non-Veg';
    if (restaurant.pureVegRestaurant === true && foodType !== 'Veg') {
        throw new ValidationError('Pure veg restaurants can only use veg foods');
    }
    const { price, variants } = getAdminFoodCreatePricing(body);

    let categoryName = typeof body.categoryName === 'string' ? body.categoryName.trim() : '';
    if (!categoryName && typeof body.category === 'string') categoryName = body.category.trim();
    const { categoryId, categoryName: resolvedCategoryName } = await resolveAdminFoodCategory({
        categoryId: body.categoryId,
        categoryName,
        foodType,
        pureVegRestaurant: restaurant.pureVegRestaurant === true
    });

    const doc = new FoodItem({
        restaurantId,
        categoryId,
        categoryName: resolvedCategoryName,
        name,
        description: typeof body.description === 'string' ? body.description.trim() : '',
        price,
        priceOnOtherPlatforms: body.priceOnOtherPlatforms ? Number(body.priceOnOtherPlatforms) : null,
        otherPlatformGst: body.otherPlatformGst !== undefined && body.otherPlatformGst !== null
            ? Number(body.otherPlatformGst)
            : null,
        variants,
        image: typeof body.image === 'string' ? body.image.trim() : '',
        foodType,
        isAvailable: body.isAvailable !== false,
        preparationTime: typeof body.preparationTime === 'string' ? body.preparationTime.trim() : '',
        approvalStatus: 'approved'
    });
    await doc.save();
    return doc.toObject();
}

export async function updateFood(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodItem.findById(id);
    if (!doc) return null;
    const restaurant = await FoodRestaurant.findById(doc.restaurantId)
        .select('pureVegRestaurant')
        .lean();
    if (!restaurant?._id) {
        throw new ValidationError('Restaurant not found');
    }
    if (body.name !== undefined) doc.name = String(body.name || '').trim();
    if (body.description !== undefined) doc.description = String(body.description || '').trim();
    const targetFoodType = body.foodType !== undefined ? (body.foodType === 'Veg' ? 'Veg' : 'Non-Veg') : (doc.foodType === 'Veg' ? 'Veg' : 'Non-Veg');
    if (restaurant.pureVegRestaurant === true && targetFoodType !== 'Veg') {
        throw new ValidationError('Pure veg restaurants can only use veg foods');
    }
    const pricingUpdate = getAdminFoodUpdatedPricing(doc.toObject(), body);
    if (pricingUpdate.price !== undefined) doc.price = pricingUpdate.price;
    if (pricingUpdate.variants !== undefined) doc.variants = pricingUpdate.variants;
    if (body.priceOnOtherPlatforms !== undefined) doc.priceOnOtherPlatforms = body.priceOnOtherPlatforms ? Number(body.priceOnOtherPlatforms) : null;
    if (body.otherPlatformGst !== undefined) {
        doc.otherPlatformGst = body.otherPlatformGst !== null && body.otherPlatformGst !== ''
            ? Number(body.otherPlatformGst)
            : null;
    }
    if (body.image !== undefined) doc.image = String(body.image || '').trim();
    if (body.foodType !== undefined) doc.foodType = targetFoodType;
    if (body.isAvailable !== undefined) doc.isAvailable = body.isAvailable !== false;
    if (body.preparationTime !== undefined) doc.preparationTime = String(body.preparationTime || '').trim();
    if (body.categoryId !== undefined || body.categoryName !== undefined || body.category !== undefined || body.foodType !== undefined) {
        const nextCategoryName = body.categoryName !== undefined
            ? String(body.categoryName || '').trim()
            : (body.category !== undefined ? String(body.category || '').trim() : doc.categoryName);
        const { categoryId, categoryName } = await resolveAdminFoodCategory({
            categoryId: body.categoryId !== undefined ? body.categoryId : doc.categoryId,
            categoryName: nextCategoryName,
            foodType: targetFoodType,
            pureVegRestaurant: restaurant.pureVegRestaurant === true
        });
        doc.categoryId = categoryId;
        doc.categoryName = categoryName;
    }
    await doc.save();
    return doc.toObject();
}

export async function deleteFood(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodItem.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

/** Admin creates a restaurant (JSON body with image URLs already uploaded). Single API. */
export async function createRestaurantByAdmin(body) {
    const loc = body.location || {};
    const toStr = (v) => (v != null && v !== undefined ? String(v).trim() : '');
    const toUrl = (v) => (v && (typeof v === 'string' ? v : v.url)) ? (typeof v === 'string' ? v : v.url) : undefined;
    const coordinates = Array.isArray(loc.coordinates) ? loc.coordinates : [];
    const lngFromCoordinates = toFiniteNumber(coordinates[0]);
    const latFromCoordinates = toFiniteNumber(coordinates[1]);
    const latitude = toFiniteNumber(loc.latitude ?? latFromCoordinates);
    const longitude = toFiniteNumber(loc.longitude ?? lngFromCoordinates);
    const menuUrls = Array.isArray(body.menuImages)
        ? body.menuImages.map((m) => toUrl(m)).filter(Boolean)
        : [];

    const normalizedOpeningTime = normalizeRestaurantTime(body.openingTime) || '09:00';
    const normalizedClosingTime = normalizeRestaurantTime(body.closingTime) || '22:00';
    validateOpeningClosingTimes(normalizedOpeningTime, normalizedClosingTime);

    const doc = {
        restaurantName: toStr(body.restaurantName) || toStr(body.name),
        ownerName: toStr(body.ownerName),
        ownerEmail: toStr(body.ownerEmail),
        ownerPhone: toStr(body.ownerPhone),
        primaryContactNumber: toStr(body.primaryContactNumber) || toStr(body.ownerPhone),
        pureVegRestaurant: body.pureVegRestaurant !== undefined
            ? parseBooleanLike(body.pureVegRestaurant, 'pureVegRestaurant')
            : false,
        addressLine1: toStr(loc.addressLine1),
        addressLine2: toStr(loc.addressLine2),
        area: toStr(loc.area),
        city: toStr(loc.city),
        state: toStr(loc.state),
        pincode: toStr(loc.pincode),
        landmark: toStr(loc.landmark),
        cuisines: Array.isArray(body.cuisines) ? body.cuisines : [],
        openingTime: normalizedOpeningTime,
        closingTime: normalizedClosingTime,
        openDays: Array.isArray(body.openDays) ? body.openDays : [],
        panNumber: toStr(body.panNumber),
        nameOnPan: toStr(body.nameOnPan),
        gstRegistered: Boolean(body.gstRegistered),
        gstNumber: toStr(body.gstNumber),
        gstLegalName: toStr(body.gstLegalName),
        gstAddress: toStr(body.gstAddress),
        fssaiNumber: toStr(body.fssaiNumber),
        fssaiExpiry: body.fssaiExpiry ? new Date(body.fssaiExpiry) : undefined,
        accountNumber: toStr(body.accountNumber),
        ifscCode: toStr(body.ifscCode),
        accountHolderName: toStr(body.accountHolderName),
        accountType: toStr(body.accountType),
        menuImages: menuUrls,
        profileImage: toUrl(body.profileImage),
        panImage: toUrl(body.panImage),
        gstImage: toUrl(body.gstImage),
        fssaiImage: toUrl(body.fssaiImage),
        estimatedDeliveryTime: toStr(body.estimatedDeliveryTime),
        featuredDish: toStr(body.featuredDish),
        featuredPrice: typeof body.featuredPrice === 'number' ? body.featuredPrice : (parseFloat(body.featuredPrice) || undefined),
        offer: toStr(body.offer),
        diningSettings: body.diningSettings && typeof body.diningSettings === 'object'
            ? {
                isEnabled: Boolean(body.diningSettings.isEnabled),
                maxGuests: Math.max(1, parseInt(body.diningSettings.maxGuests, 10) || 6),
                diningType: toStr(body.diningSettings.diningType) || 'family-dining'
            }
            : undefined,
        status: 'approved',
        approvedAt: new Date()
    };

    if (body.zoneId !== undefined) {
        const zoneId = String(body.zoneId || '').trim();
        if (!zoneId) {
            doc.zoneId = undefined;
        } else if (!mongoose.Types.ObjectId.isValid(zoneId)) {
            throw new ValidationError('Invalid zoneId');
        } else {
            doc.zoneId = new mongoose.Types.ObjectId(zoneId);
        }
    }

    if (latitude !== null && longitude !== null) {
        doc.location = {
            type: 'Point',
            coordinates: [longitude, latitude],
            latitude,
            longitude,
            formattedAddress: toStr(loc.formattedAddress || loc.address || loc.addressLine1),
            address: toStr(loc.address || loc.formattedAddress || loc.addressLine1),
            addressLine1: toStr(loc.addressLine1 || loc.formattedAddress || loc.address),
            addressLine2: toStr(loc.addressLine2),
            area: toStr(loc.area),
            city: toStr(loc.city),
            state: toStr(loc.state),
            pincode: toStr(loc.pincode || loc.zipCode || loc.postalCode),
            landmark: toStr(loc.landmark),
        };
    }

    if (!doc.restaurantName || !doc.ownerName) {
        throw new ValidationError('Restaurant name and owner name are required');
    }
    if (!doc.ownerPhone && !doc.primaryContactNumber) {
        throw new ValidationError('Owner phone or primary contact number is required');
    }

    const restaurant = await FoodRestaurant.create(doc);
    return restaurant.toObject();
}

export async function approveRestaurant(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

    const restaurant = await FoodRestaurant.findById(id);
    if (!restaurant) return null;

    // Amendment v2 Gap AA / ACM-165: a Track 1 home cook goes live only after the kitchen photo review.
    if (restaurant.status !== 'approved' && restaurant.zoneChangeStatus !== 'pending') {
        const { assertTrack1ReadyForApproval } = await import('../../../dailymealbox/vendor/vendorAmendment.service.js');
        try {
            await assertTrack1ReadyForApproval(restaurant._id);
        } catch (err) {
            throw new ValidationError(err.message);
        }
    }

    // The kitchen's pin must lie inside its zone before it goes live (or before a zone/location change is applied).
    {
        const { vendorLocationProblem, vendorPoint } = await import('../../../dailymealbox/zones/zoneGeo.service.js');
        const pending = restaurant.zoneChangeStatus === 'pending';
        const point = pending ? vendorPoint({ location: restaurant.pendingLocation || restaurant.location }) : vendorPoint(restaurant);
        const zoneToCheck = pending ? (restaurant.pendingZoneId || restaurant.zoneId) : restaurant.zoneId;
        const problem = await vendorLocationProblem({ lat: point?.lat ?? null, lng: point?.lng ?? null, zoneId: zoneToCheck });
        if (problem) throw new ValidationError(`Cannot approve: ${problem.message} Ask the vendor to correct the location first.`);
    }

    let update = {};
    let isZoneChange = restaurant.zoneChangeStatus === 'pending';

    if (isZoneChange) {
        let zoneName = "";
        if (restaurant.pendingZoneId) {
            const zoneDoc = await FoodZone.findById(restaurant.pendingZoneId).lean();
            if (zoneDoc) {
                zoneName = zoneDoc.name || zoneDoc.zoneName || "";
            }
        }
        update = {
            zoneId: restaurant.pendingZoneId,
            zoneName,
            zoneChangeStatus: 'approved',
            zoneChangeRejectionReason: '',
            pendingUpdateReason: undefined,
            pendingZoneId: null,
            pendingLocation: undefined
        };

        if (restaurant.pendingLocation) {
            update.location = restaurant.pendingLocation;
            update.addressLine1 = restaurant.pendingLocation.addressLine1 || restaurant.addressLine1;
            update.addressLine2 = restaurant.pendingLocation.addressLine2 || restaurant.addressLine2;
            update.area = restaurant.pendingLocation.area || restaurant.area;
            update.city = restaurant.pendingLocation.city || restaurant.city;
            update.state = restaurant.pendingLocation.state || restaurant.state;
            update.pincode = restaurant.pendingLocation.pincode || restaurant.pincode;
            update.landmark = restaurant.pendingLocation.landmark || restaurant.landmark;
        }
    } else {
        // Every live vendor needs a zone: it decides the city (currency, VAT), the drivers and who can order. The pin was
        // checked above to lie inside a zone, so a vendor registered without one gets that zone.
        let zoneFill = {};
        if (!restaurant.zoneId) {
            const { detectZone, vendorPoint } = await import('../../../dailymealbox/zones/zoneGeo.service.js');
            const point = vendorPoint(restaurant);
            const found = point ? await detectZone(Number(point.lat), Number(point.lng)) : null;
            if (!found) throw new ValidationError('Cannot approve: this vendor has no delivery zone. Set its zone first.');
            zoneFill = { zoneId: found._id, zoneName: found.name || found.zoneName || '' };
        }
        update = {
            ...zoneFill,
            status: 'approved',
            approvedAt: new Date(),
            rejectedAt: undefined,
            rejectionReason: undefined,
            pendingUpdateReason: undefined
        };
    }

    const updated = await FoodRestaurant.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true, runValidators: false }
    ).lean();

    if (updated) {
        if (!isZoneChange) {
            const isHomeCook = updated.vendorType === 'home_cook' && !!updated.kitchenPartnerId;
            if (restaurant.status !== 'approved' && updated.status === 'approved') {
                // A newly approved kitchen starts with the platform's plans (the vendor edits them in My Subscription Plans).
                try {
                    const { giveStarterPlans } = await import('../../../dailymealbox/subscription/vendorPlans.service.js');
                    await giveStarterPlans(updated._id);
                } catch (err) {
                    logger.warn(`Starter plans for vendor ${updated._id} failed: ${err.message}`);
                }
            }
            if (isHomeCook && restaurant.status !== 'approved' && updated.status === 'approved') {
                await KitchenPartner.findByIdAndUpdate(updated.kitchenPartnerId, { 
                    $push: { homeCooks: { homeKitchenId: updated._id, homeKitchenName: updated.restaurantName } } 
                });
            }
        }
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            const title = isZoneChange ? 'Zone Update Approved 🗺️' : 'Congratulations! 🎉';
            const body = isZoneChange
                ? `Your request to update zone for "${updated.restaurantName}" has been approved by the admin.`
                : `Your restaurant "${updated.restaurantName}" has been approved. You can now start receiving orders!`;

            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated._id }],
                {
                    title,
                    body,
                    image: updated.profileImage || 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: isZoneChange ? 'restaurant_zone_approved' : 'restaurant_approved',
                        restaurantId: String(updated._id)
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send restaurant approval notification:', e);
        }

        // PRD ACM-50: vendor approval is FCM + email, cannot be turned off.
        if (!isZoneChange && updated.ownerEmail) {
            queueEmail({
                to: updated.ownerEmail,
                subjectKey: 'Your kitchen is live!',
                bodyKey: 'Congratulations, {{restaurantName}}! Your restaurant has been approved by our team and is now live on DailyMealBox. You can start receiving orders right away — open the vendor app to finish setting up your menu.',
                vars: { restaurantName: updated.restaurantName },
                ownerType: 'RESTAURANT',
                ownerId: updated._id
            }).catch((e) => console.error('Failed to send restaurant approval email:', e.message));
        }
    }
    return updated;
}

export async function rejectRestaurant(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

    const restaurant = await FoodRestaurant.findById(id);
    if (!restaurant) return null;

    let update = {};
    let isZoneChange = restaurant.zoneChangeStatus === 'pending';

    // Amendment 1 #6: an application cannot be rejected without a real reason (min 20 characters) - the vendor reads it.
    if (!isZoneChange && String(reason || '').trim().length < 20) {
        throw new ValidationError('A rejection reason of at least 20 characters is required');
    }

    if (isZoneChange) {
        update = {
            zoneChangeStatus: 'rejected',
            zoneChangeRejectionReason: typeof reason === 'string' ? reason.trim() : 'Rejected by admin',
            pendingUpdateReason: undefined,
            pendingZoneId: null,
            pendingLocation: undefined
        };
    } else {
        update = {
            status: 'rejected',
            rejectedAt: new Date(),
            rejectionReason: typeof reason === 'string' ? reason.trim() : undefined,
            approvedAt: null,
            pendingUpdateReason: undefined
        };
    }

    const updated = await FoodRestaurant.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true, runValidators: false }
    ).lean();

    if (updated) {
        if (!isZoneChange) {
            const isHomeCook = updated.vendorType === 'home_cook' && !!updated.kitchenPartnerId;
            if (isHomeCook && restaurant.status === 'approved' && updated.status !== 'approved') {
                await KitchenPartner.updateOne(
                    { _id: updated.kitchenPartnerId }, 
                    { $pull: { homeCooks: { homeKitchenId: updated._id } } }
                );
            }
        }
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            const title = isZoneChange ? 'Zone Update Rejected 🗺️' : 'Update on Registration 📝';
            const body = isZoneChange
                ? `Your request to update zone for "${updated.restaurantName}" has been rejected. Reason: ${reason || 'Rejected by admin'}.`
                : `Your restaurant registration for "${updated.restaurantName}" has been rejected. Reason: ${reason || 'Incomplete documents'}.`;

            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated._id }],
                {
                    title,
                    body,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: isZoneChange ? 'restaurant_zone_rejected' : 'restaurant_rejected',
                        restaurantId: String(updated._id),
                        reason: reason || ''
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send restaurant rejection notification:', e);
        }

        // PRD ACM-50: vendor rejection is FCM + email, cannot be turned off.
        if (!isZoneChange && updated.ownerEmail) {
            queueEmail({
                to: updated.ownerEmail,
                subjectKey: 'Update on your registration',
                bodyKey: 'Thanks for applying to join DailyMealBox, {{restaurantName}}. We were not able to approve your registration this time.\n\nReason: {{reason}}\n\nYou can fix the flagged issue and resubmit your application from the vendor app at any time.',
                vars: { restaurantName: updated.restaurantName, reason: reason || 'Incomplete documents' },
                ownerType: 'RESTAURANT',
                ownerId: updated._id
            }).catch((e) => console.error('Failed to send restaurant rejection email:', e.message));
        }
    }
    return updated;
}

export async function deleteRestaurant(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const restaurantId = new mongoose.Types.ObjectId(id);

    const restaurant = await FoodRestaurant.findById(restaurantId).lean();
    if (!restaurant) return null;

    // Cascading deletion
    await Promise.all([
        // Delete all food items
        FoodItem.deleteMany({ restaurantId }),
        // Delete all addons
        FoodAddon.deleteMany({ restaurantId }),
        // Delete restaurant-specific categories
        FoodCategory.deleteMany({ restaurantId }),
        // Delete commissions
        FoodRestaurantCommission.deleteMany({ restaurantId }),
        // Delete withdrawals
        FoodRestaurantWithdrawal.deleteMany({ restaurantId }),
        // Delete support tickets
        FoodRestaurantSupportTicket.deleteMany({ restaurantId }),
        // Delete offers linked to this restaurant
        FoodOffer.deleteMany({ restaurantId, restaurantScope: 'selected' }),
        // Finally delete the restaurant
        FoodRestaurant.findByIdAndDelete(restaurantId)
    ]);

    return { id: restaurantId };
}

// ----- Offers & Coupons -----
export async function getAllOffers(_query = {}) {
    const list = await FoodOffer.find({})
        .sort({ createdAt: -1 })
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();

    const offers = list.map((o, index) => {
        const now = Date.now();
        const endTs = o.endDate ? new Date(o.endDate).getTime() : null;
        const isExpired = Boolean(endTs && now >= endTs);
        const restaurantName =
            o.restaurantScope === 'selected'
                ? (o.restaurantId?.restaurantName || 'Selected Restaurant')
                : 'All Restaurants';

        const discountPercentage = o.discountType === 'percentage' ? Number(o.discountValue) : 0;

        const originalPrice = o.discountType === 'flat-price' ? Number(o.discountValue) : 0;
        const discountedPrice = 0;

        return {
            sl: index + 1,
            offerId: String(o._id),
            dishId: 'all',
            restaurantName,
            dishName: 'All Items',
            couponCode: o.couponCode,
            customerGroup: o.customerScope === 'first-time' ? 'new' : 'all',
            discountType: o.discountType,
            discountPercentage,
            originalPrice,
            discountedPrice,
            status: isExpired ? 'inactive' : (o.status || 'active'),
            showInCart: o.showInCart !== false,
            endDate: o.endDate || null,
            // Additional info for admin UI (backward compatible)
            minOrderValue: o.minOrderValue ?? 0,
            maxDiscount: o.maxDiscount ?? null,
            usageLimit: o.usageLimit ?? null,
            usedCount: o.usedCount ?? 0,
            restaurantScope: o.restaurantScope
        };
    });

    return { offers };
}

export async function createAdminOffer(body) {
    const existing = await FoodOffer.findOne({ couponCode: body.couponCode }).lean();
    if (existing) {
        throw new ValidationError('Coupon code already exists');
    }

    const doc = await FoodOffer.create({
        couponCode: body.couponCode,
        discountType: body.discountType,
        discountValue: body.discountValue,
        customerScope: body.customerScope,
        restaurantScope: body.restaurantScope,
        restaurantId: body.restaurantScope === 'selected' ? body.restaurantId : undefined,
        minOrderValue: body.minOrderValue ?? 0,
        maxDiscount: body.maxDiscount ?? null,
        usageLimit: body.usageLimit ?? null,
        perUserLimit: body.perUserLimit ?? null,
        startDate: body.startDate,
        isFirstOrderOnly: body.isFirstOrderOnly ?? false,
        endDate: body.endDate,
        status: body.endDate && new Date(body.endDate).getTime() <= Date.now() ? 'inactive' : 'active',
        showInCart: true
    });

    if (doc.restaurantScope === 'selected' && doc.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: doc.restaurantId }],
                {
                    title: 'New Campaign Invitation! 📢',
                    body: `You have been invited to join a new campaign: "${doc.couponCode}". Check it out now!`,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: 'campaign_invitation',
                        offerId: String(doc._id),
                        couponCode: doc.couponCode
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send campaign invitation notification:', e);
        }
    }

    return doc.toObject();
}

export async function updateAdminOfferCartVisibility(offerId, itemId, showInCart) {
    if (!offerId || !mongoose.Types.ObjectId.isValid(offerId)) return null;
    if (!itemId) return null;
    const updated = await FoodOffer.findByIdAndUpdate(
        offerId,
        { $set: { showInCart: Boolean(showInCart) } },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteAdminOffer(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodOffer.findByIdAndDelete(id).lean();
    if (!deleted) return null;
    await FoodOfferUsage.deleteMany({ offerId: new mongoose.Types.ObjectId(id) });
    return { id };
}

export async function expireExpiredOffers() {
    const now = new Date();
    await FoodOffer.updateMany(
        { status: 'active', endDate: { $lte: now } },
        { $set: { status: 'inactive' } }
    );
}
// ----- Delivery join requests -----
export async function getDeliveryJoinRequests(query) {
    const { status = 'pending', page = 1, limit = 1000, search, zone, vehicleType } = query;
    const filter = {};
    if (status === 'pending') filter.status = 'pending';
    else if (status === 'denied' || status === 'rejected') filter.status = 'rejected';
    else filter.status = status;

    const andParts = [];
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        andParts.push({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } }
            ]
        });
    }
    if (zone && zone.trim()) {
        const z = zone.trim();
        andParts.push({
            $or: [
                { city: { $regex: z, $options: 'i' } },
                { state: { $regex: z, $options: 'i' } },
                { address: { $regex: z, $options: 'i' } }
            ]
        });
    }
    if (andParts.length) filter.$and = andParts;
    if (vehicleType && vehicleType.trim()) {
        filter.vehicleType = { $regex: vehicleType.trim(), $options: 'i' };
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const list = await FoodDeliveryPartner.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean();

    const requests = list.map((doc, index) => ({
        _id: doc._id,
        sl: skip + index + 1,
        name: doc.name || '',
        email: doc.email || '',
        phone: doc.phone || '',
        zone: doc.city || doc.state || doc.address || '',
        vehicleType: doc.vehicleType || '',
        status: doc.status === 'rejected' ? 'denied' : doc.status,
        rejectionReason: doc.rejectionReason || undefined,
        profilePhoto: doc.profilePhoto || null,
        profileImage: doc.profilePhoto ? { url: doc.profilePhoto } : null,
        createdAt: doc.createdAt
    }));

    return { requests };
}

export function getDeliveryWalletsStub() {
    return {
        wallets: [],
        pagination: { page: 1, limit: 100, total: 0, pages: 0 }
    };
}

// ----- Support tickets -----
export async function getSupportTicketStats() {
    const [open, inProgress, resolved, closed] = await Promise.all([
        DeliverySupportTicket.countDocuments({ status: 'open' }),
        DeliverySupportTicket.countDocuments({ status: 'in_progress' }),
        DeliverySupportTicket.countDocuments({ status: 'resolved' }),
        DeliverySupportTicket.countDocuments({ status: 'closed' })
    ]);
    return {
        total: open + inProgress + resolved + closed,
        open,
        inProgress,
        resolved,
        closed
    };
}

export async function getDeliverySupportTickets(query = {}) {
    const { status, priority, search, page = 1, limit = 100 } = query;
    const filter = {};
    if (status && String(status).trim()) filter.status = String(status).trim();
    if (priority && String(priority).trim()) filter.priority = String(priority).trim();
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        filter.$or = [
            { subject: { $regex: term, $options: 'i' } },
            { description: { $regex: term, $options: 'i' } },
            { ticketId: { $regex: term, $options: 'i' } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(500, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(500, Number(limit) || 100));

    const [list, total] = await Promise.all([
        DeliverySupportTicket.find(filter)
            .populate('deliveryPartnerId', 'name phone email')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .lean(),
        DeliverySupportTicket.countDocuments(filter)
    ]);

    const tickets = list.map((t) => ({
        _id: t._id,
        ticketId: t.ticketId,
        subject: t.subject,
        description: t.description,
        category: t.category,
        priority: t.priority,
        status: t.status,
        adminResponse: t.adminResponse,
        respondedAt: t.respondedAt,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        deliveryPartner: t.deliveryPartnerId
            ? {
                _id: t.deliveryPartnerId._id,
                name: t.deliveryPartnerId.name || '',
                phone: t.deliveryPartnerId.phone || '',
                email: t.deliveryPartnerId.email || ''
            }
            : null
    }));

    return {
        tickets,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function updateDeliverySupportTicket(id, body = {}) {
    const ticket = await DeliverySupportTicket.findById(id);
    if (!ticket) return null;
    const { status, adminResponse } = body || {};
    if (status !== undefined) {
        const allowed = ['open', 'in_progress', 'resolved', 'closed'];
        if (allowed.includes(String(status))) ticket.status = String(status);
    }
    if (adminResponse !== undefined) {
        ticket.adminResponse = typeof adminResponse === 'string' ? adminResponse.trim() : '';
        if (ticket.adminResponse) ticket.respondedAt = new Date();
    }
    await ticket.save();
    return ticket.toObject();
}

// ----- Delivery partners (approved list) -----
export async function getAvailableDeliveryPartners(query) {
    const filter = { status: 'approved', availabilityStatus: 'online' };
    const list = await FoodDeliveryPartner.find(filter).lean();

    const busyPartners = await FoodOrder.distinct('dispatch.deliveryPartnerId', {
        'dispatch.status': 'accepted',
        orderStatus: { $in: ['confirmed', 'preparing', 'ready_for_pickup', 'picked_up', 'reached_drop'] }
    });
    const busyIds = busyPartners.map(id => String(id));

    const availablePartners = list.filter(p => !busyIds.includes(String(p._id)));

    return {
        availablePartners: availablePartners.map(doc => ({
            _id: doc._id,
            name: doc.name || '',
            phone: doc.phone || '',
            vehicleType: doc.vehicleType || '',
            profilePhoto: doc.profilePhoto || null,
            lastLat: doc.lastLat,
            lastLng: doc.lastLng,
            city: doc.city,
            area: doc.address || doc.state || ''
        }))
    };
}
export async function getDeliveryPartners(query) {
    const { page = 1, limit = 1000, search } = query;
    const filter = { status: 'approved' };
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { phone: { $regex: term, $options: 'i' } },
            { email: { $regex: term, $options: 'i' } },
            { city: { $regex: term, $options: 'i' } },
            { state: { $regex: term, $options: 'i' } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        FoodDeliveryPartner.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .lean(),
        FoodDeliveryPartner.countDocuments(filter)
    ]);

    // Fetch total orders for these partners in real-time
    const partnerIds = list.map((p) => p._id);
    const orderCounts = await FoodOrder.aggregate([
        {
            $match: {
                'dispatch.deliveryPartnerId': { $in: partnerIds },
                orderStatus: 'delivered'
            }
        },
        {
            $group: {
                _id: '$dispatch.deliveryPartnerId',
                count: { $sum: 1 }
            }
        }
    ]);

    const countsMap = new Map(
        (orderCounts || []).map((c) => [String(c._id), c.count])
    );

    const deliveryPartners = list.map((doc, index) => ({
        _id: doc._id,
        sl: skip + index + 1,
        name: doc.name || '',
        email: doc.email || '',
        phone: doc.phone || '',
        deliveryId: doc._id ? `DP-${doc._id.toString().slice(-8).toUpperCase()}` : null,
        zone: doc.city || doc.state || doc.address || '',
        vehicleType: doc.vehicleType || '',
        status: doc.status,
        totalOrders: (countsMap.get(String(doc._id)) || 0) + (doc.deliveriesToday || 0),
        profilePhoto: doc.profilePhoto || null,
        profileImage: doc.profilePhoto ? { url: doc.profilePhoto } : null
    }));

    return {
        deliveryPartners,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

// ----- Delivery partner bonus (admin) -----
function generateBonusTransactionId() {
    const n = Date.now().toString(36).slice(-6).toUpperCase();
    const r = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `BON-${n}${r}`;
}

export async function getDeliveryPartnerBonusTransactions(query = {}) {
    const { page = 1, limit = 1000, search } = query;
    const filter = {};

    // For search (name/phone/email/transactionId) we do a two-step lookup to keep it simple.
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        const partnerIds = await FoodDeliveryPartner.find({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } },
                { email: { $regex: term, $options: 'i' } }
            ]
        }).select('_id').lean();
        filter.$or = [
            { transactionId: { $regex: term, $options: 'i' } },
            { deliveryPartnerId: { $in: partnerIds.map((p) => p._id) } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        DeliveryBonusTransaction.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .populate({ path: 'deliveryPartnerId', select: 'name phone email' })
            .lean(),
        DeliveryBonusTransaction.countDocuments(filter)
    ]);

    const transactions = list.map((t, index) => {
        const partner = t.deliveryPartnerId;
        const partnerId = partner?._id ? String(partner._id) : null;
        return {
            sl: skip + index + 1,
            transactionId: t.transactionId,
            deliveryPartnerId: partnerId,
            deliveryId: partnerId ? `DP-${partnerId.slice(-8).toUpperCase()}` : null,
            deliveryman: partner?.name || '',
            amount: t.amount,
            bonus: t.amount, // legacy compatibility
            reference: t.reference || '',
            createdAt: t.createdAt
        };
    });

    return {
        transactions,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function addDeliveryPartnerBonus(body, adminUser) {
    const partner = await FoodDeliveryPartner.findById(body.deliveryPartnerId).lean();
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }
    if (partner.status !== 'approved') {
        throw new ValidationError('Delivery partner must be approved');
    }

    let transactionId = generateBonusTransactionId();
    let exists = await DeliveryBonusTransaction.findOne({ transactionId }).lean();
    while (exists) {
        transactionId = generateBonusTransactionId();
        exists = await DeliveryBonusTransaction.findOne({ transactionId }).lean();
    }

    const created = await DeliveryBonusTransaction.create({
        deliveryPartnerId: body.deliveryPartnerId,
        transactionId,
        amount: body.amount,
        reference: body.reference || '',
        createdByAdminId: adminUser?._id
    });

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        // The amount in the driver's own currency (their zone decides it), never a fixed rupee sign.
        let amountText = Number(body.amount).toFixed(2);
        try {
            const { resolvePaymentContext } = await import('../../../payments/payments.settings.js');
            const zoneId = partner.primaryZoneId || (partner.zoneIds || [])[0] || partner.zoneId;
            const { currency } = await resolvePaymentContext({ zoneId });
            if (currency) amountText = new Intl.NumberFormat('en', { style: 'currency', currency }).format(Number(body.amount));
        } catch { /* plain number */ }
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: body.deliveryPartnerId },
            {
                title: 'Bonus credited! 🎉',
                body: `You have received a bonus of ${amountText}. ${body.reference || 'Great job!'}`,
                image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                data: {
                    type: 'bonus_credited',
                    amount: String(body.amount),
                    transactionId: created.transactionId
                }
            }
        );
    } catch (e) {
        console.error('Failed to send bonus notification:', e);
    }

    return created.toObject();
}

// ----- Delivery Earnings (admin) -----
export async function getDeliveryEarnings(query = {}) {
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.max(1, Math.min(1000, parseInt(query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const partnerFilter = { status: 'approved' };
    if (query.deliveryPartnerId && mongoose.Types.ObjectId.isValid(query.deliveryPartnerId)) {
        partnerFilter._id = new mongoose.Types.ObjectId(query.deliveryPartnerId);
    }
    
    const search = String(query.search || '').trim();
    if (search) {
        const regex = new RegExp(search, 'i');
        partnerFilter.$or = [
            { name: regex },
            { phone: regex },
            { email: regex }
        ];
    }

    const [partners, totalPartners] = await Promise.all([
        FoodDeliveryPartner.find(partnerFilter)
            .select('name phone email status')
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodDeliveryPartner.countDocuments(partnerFilter)
    ]);

    const partnerIds = partners.map(p => p._id);

    // Date filters (only for Today/Week/Month scoped orders, if requested specifically by date)
    let startOfToday, startOfWeek, startOfMonth;
    const now = new Date();
    
    if (query.fromDate && query.toDate) {
        startOfToday = new Date(query.fromDate);
        startOfToday.setHours(0, 0, 0, 0);
        // If specific dates are provided, treat them as the "period" for today/week/month
    } else {
        startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        startOfWeek = new Date(startOfToday);
        startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
        startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    const wallets = await FoodDeliveryWallet.find({ deliveryPartnerId: { $in: partnerIds } }).lean();
    const walletMap = wallets.reduce((acc, w) => {
        acc[w.deliveryPartnerId.toString()] = w;
        return acc;
    }, {});

    // Aggregate orders for today, week, month
    const orderStats = await FoodOrder.aggregate([
        { 
            $match: { 
                'dispatch.deliveryPartnerId': { $in: partnerIds },
                orderStatus: 'delivered'
            } 
        },
        {
            $group: {
                _id: '$dispatch.deliveryPartnerId',
                todayEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveryState.deliveredAt', startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                weeklyEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveryState.deliveredAt', startOfWeek || startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                monthlyEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveryState.deliveredAt', startOfMonth || startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                lifetimeEarning: {
                    $sum: { $ifNull: ['$riderEarning', 0] }
                },
                totalTips: { $sum: { $ifNull: ['$tipAmount', 0] } },
                totalDeliveries: { $sum: 1 },
                lastEarningDate: { $max: '$deliveryState.deliveredAt' }
            }
        }
    ]);

    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
    const dmbStats = await DMBDailyOrder.aggregate([
        { 
            $match: { 
                'dispatch.deliveryPartnerId': { $in: partnerIds },
                status: 'delivered'
            } 
        },
        {
            $group: {
                _id: '$dispatch.deliveryPartnerId',
                todayEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveredAt', startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                weeklyEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveredAt', startOfWeek || startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                monthlyEarning: {
                    $sum: {
                        $cond: [{ $gte: ['$deliveredAt', startOfMonth || startOfToday] }, { $ifNull: ['$riderEarning', 0] }, 0]
                    }
                },
                lifetimeEarning: {
                    $sum: { $ifNull: ['$riderEarning', 0] }
                },
                totalTips: { $sum: { $ifNull: ['$driverTip', 0] } },
                totalDeliveries: { $sum: 1 },
                lastEarningDate: { $max: '$deliveredAt' }
            }
        }
    ]);

    const bonusStats = await DeliveryBonusTransaction.aggregate([
        { 
            $match: { 
                deliveryPartnerId: { $in: partnerIds }
            } 
        },
        {
            $group: {
                _id: '$deliveryPartnerId',
                totalAddonRewards: { $sum: '$amount' },
                todayBonus: {
                    $sum: {
                        $cond: [{ $gte: ['$createdAt', startOfToday] }, '$amount', 0]
                    }
                },
                weeklyBonus: {
                    $sum: {
                        $cond: [{ $gte: ['$createdAt', startOfWeek || startOfToday] }, '$amount', 0]
                    }
                },
                monthlyBonus: {
                    $sum: {
                        $cond: [{ $gte: ['$createdAt', startOfMonth || startOfToday] }, '$amount', 0]
                    }
                },
                lifetimeBonus: { $sum: '$amount' },
                lastBonusDate: { $max: '$createdAt' }
            }
        }
    ]);

    const orderStatsMap = orderStats.reduce((acc, s) => {
        acc[s._id.toString()] = s;
        return acc;
    }, {});

    const dmbStatsMap = dmbStats.reduce((acc, s) => {
        acc[s._id.toString()] = s;
        return acc;
    }, {});

    const bonusStatsMap = bonusStats.reduce((acc, s) => {
        acc[s._id.toString()] = s;
        return acc;
    }, {});

    let globalTotalEarnings = 0;

    let globalDeliveryPay = 0;

    let globalBonuses = 0;

    let globalTips = 0;
    let globalTotalOrders = 0;

    const earnings = partners.map(partner => {
        const pid = partner._id.toString();
        const orders = orderStatsMap[pid] || {};
        const dmb = dmbStatsMap[pid] || {};
        const bonus = bonusStatsMap[pid] || {};

        const lastEarningTime = Math.max(
            orders.lastEarningDate ? new Date(orders.lastEarningDate).getTime() : 0,
            dmb.lastEarningDate ? new Date(dmb.lastEarningDate).getTime() : 0,
            bonus.lastBonusDate ? new Date(bonus.lastBonusDate).getTime() : 0
        );

        const totalTips = (orders.totalTips || 0) + (dmb.totalTips || 0);
        const totalEarn = (orders.lifetimeEarning || 0) + (dmb.lifetimeEarning || 0) + (bonus.lifetimeBonus || 0) + totalTips;
        const totalDel = (orders.totalDeliveries || 0) + (dmb.totalDeliveries || 0);

        globalTotalEarnings += totalEarn;
        globalTotalOrders += totalDel;
        globalDeliveryPay += (orders.lifetimeEarning || 0) + (dmb.lifetimeEarning || 0);
        globalBonuses += bonus.lifetimeBonus || 0;
        globalTips += totalTips;

        return {
            deliveryPartnerId: partner._id,
            deliveryId: `DP-${pid.slice(-8).toUpperCase()}`,
            name: partner.name,
            phone: partner.phone,
            totalEarnings: totalEarn,
            orderEarnings: (orders.lifetimeEarning || 0) + (dmb.lifetimeEarning || 0),
            addonRewards: bonus.totalAddonRewards || 0,
            tips: totalTips,
            totalCompletedOrders: totalDel,
            todayEarnings: (orders.todayEarning || 0) + (dmb.todayEarning || 0) + (bonus.todayBonus || 0),
            weeklyEarnings: (orders.weeklyEarning || 0) + (dmb.weeklyEarning || 0) + (bonus.weeklyBonus || 0),
            monthlyEarnings: (orders.monthlyEarning || 0) + (dmb.monthlyEarning || 0) + (bonus.monthlyBonus || 0),
            lifetimeEarnings: totalEarn,
            lastEarningDate: lastEarningTime > 0 ? new Date(lastEarningTime) : null
        };
    });

    return {
        earnings,
        summary: {
            totalDeliveryPartners: totalPartners,
            totalEarnings: globalTotalEarnings,
            // The parts of totalEarnings, so this page and Driver Money → Wallets visibly add up.
            deliveryPay: Math.round(globalDeliveryPay * 100) / 100,
            bonuses: Math.round(globalBonuses * 100) / 100,
            tips: Math.round(globalTips * 100) / 100,
            totalOrders: globalTotalOrders
        },
        pagination: {
            page,
            limit,
            total: totalPartners,
            pages: Math.ceil(totalPartners / limit) || 1
        }
    };
}

export async function getDeliveryEarningTransactions(query = {}) {
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.max(1, Math.min(1000, parseInt(query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const partnerFilter = { 'dispatch.deliveryPartnerId': { $ne: null }, orderStatus: 'delivered' };
    const bonusFilter = {};

    if (query.deliveryPartnerId && mongoose.Types.ObjectId.isValid(query.deliveryPartnerId)) {
        const pid = new mongoose.Types.ObjectId(query.deliveryPartnerId);
        partnerFilter['dispatch.deliveryPartnerId'] = pid;
        bonusFilter.deliveryPartnerId = pid;
    }

    if (query.fromDate && query.toDate) {
        const from = new Date(query.fromDate);
        from.setHours(0, 0, 0, 0);
        const to = new Date(query.toDate);
        to.setHours(23, 59, 59, 999);
        partnerFilter['deliveryState.deliveredAt'] = { $gte: from, $lte: to };
        bonusFilter.createdAt = { $gte: from, $lte: to };
    }


    const [orders, bonuses] = await Promise.all([
        FoodOrder.find(partnerFilter)
            .sort({ 'deliveryState.deliveredAt': -1 })
            .limit(skip + limit)
            .select('orderId orderStatus deliveryState.deliveredAt pricing riderEarning deliveryPartnerSettlement tipAmount')
            .lean(),
        DeliveryBonusTransaction.find(bonusFilter)
            .sort({ createdAt: -1 })
            .limit(skip + limit)
            .lean()
    ]);

    let transactions = [];

    for (const order of orders) {
        const amount = Number(order.riderEarning || order.deliveryPartnerSettlement || order.pricing?.deliveryFee || 0);
        if (amount > 0) {
            transactions.push({
                transactionId: `ORD-${order._id}`,
                date: order.deliveryState?.deliveredAt || order.createdAt || new Date(),
                source: 'Order Earning',
                referenceId: order.orderId,
                amount: amount,
                status: 'credited'
            });
        }
        if (order.tipAmount > 0) {
            transactions.push({
                transactionId: `TIP-${order._id}`,
                date: order.deliveryState?.deliveredAt || order.createdAt || new Date(),
                source: 'Customer Tip',
                referenceId: order.orderId,
                amount: order.tipAmount,
                status: 'credited'
            });
        }
    }

    for (const bonus of bonuses) {
        transactions.push({
            transactionId: `BONUS-${bonus._id}`,
            date: bonus.createdAt,
            source: bonus.reference?.includes('Addon') ? 'Earning Addon Reward' : 'Bonus / Adjustment',
            referenceId: bonus.transactionId,
            amount: bonus.amount,
            status: 'credited'
        });
    }

    // Sort descending by date
    transactions.sort((a, b) => new Date(b.date) - new Date(a.date));

    const totalTransactions = transactions.length;
    const paginated = transactions.slice(skip, skip + limit);

    return {
        transactions: paginated,
        pagination: {
            page,
            limit,
            total: totalTransactions,
            pages: Math.ceil(totalTransactions / limit) || 1
        }
    };
}

// ----- Earning Addon Offers (admin) -----
export async function getEarningAddons() {
    const list = await FoodEarningAddon.find({})
        .sort({ createdAt: -1 })
        .lean();

    const now = Date.now();
    const earningAddons = list.map((a) => {
        const start = a.startDate ? new Date(a.startDate).getTime() : 0;
        const end = a.endDate ? new Date(a.endDate).getTime() : 0;
        const isValid = Boolean(a.status === 'active' && start && end && now >= start && now <= end);
        const isExpired = Boolean(end && now > end);

        return {
            ...a,
            isValid,
            status: isExpired ? 'expired' : (a.status || 'inactive')
        };
    });

    return { earningAddons };
}

export async function createEarningAddon(body) {
    const created = await FoodEarningAddon.create({
        title: body.title,
        requiredOrders: body.requiredOrders,
        earningAmount: body.earningAmount,
        startDate: body.startDate,
        endDate: body.endDate,
        maxRedemptions: body.maxRedemptions ?? null,
        status: 'active'
    });
    return created.toObject();
}

export async function updateEarningAddon(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodEarningAddon.findById(id);
    if (!doc) return null;
    doc.title = body.title;
    doc.requiredOrders = body.requiredOrders;
    doc.earningAmount = body.earningAmount;
    doc.startDate = body.startDate;
    doc.endDate = body.endDate;
    doc.maxRedemptions = body.maxRedemptions ?? null;
    await doc.save();
    return doc.toObject();
}

export async function deleteEarningAddon(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodEarningAddon.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleEarningAddonStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    return FoodEarningAddon.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean();
}

// ----- Earning Addon History (admin) -----
export async function getEarningAddonHistory(query = {}) {
    const { page = 1, limit = 1000, search } = query;
    const filter = {};

    // Optional search by delivery partner name/phone/email or offer title.
    // Keep it simple and fast: only apply when search is provided.
    let partnerIds = null;
    let offerIds = null;
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        partnerIds = await FoodDeliveryPartner.find({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } },
                { email: { $regex: term, $options: 'i' } }
            ]
        }).select('_id').lean();
        offerIds = await FoodEarningAddon.find({ title: { $regex: term, $options: 'i' } }).select('_id').lean();
        filter.$or = [
            { deliveryPartnerId: { $in: (partnerIds || []).map((p) => p._id) } },
            { offerId: { $in: (offerIds || []).map((o) => o._id) } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        FoodEarningAddonHistory.find(filter)
            .sort({ completedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .populate({ path: 'deliveryPartnerId', select: 'name phone email' })
            .populate({ path: 'offerId', select: 'title requiredOrders earningAmount' })
            .lean(),
        FoodEarningAddonHistory.countDocuments(filter)
    ]);

    const history = list.map((h, index) => {
        const partner = h.deliveryPartnerId;
        const offer = h.offerId;
        const partnerId = partner?._id ? String(partner._id) : null;
        return {
            _id: h._id,
            sl: skip + index + 1,
            deliveryPartnerId: partnerId,
            deliveryId: partnerId ? `DP-${partnerId.slice(-8).toUpperCase()}` : null,
            deliveryman: partner?.name || '',
            deliveryPhone: partner?.phone || 'N/A',
            offerTitle: offer?.title || '',
            ordersCompleted: h.ordersCompleted ?? 0,
            ordersRequired: h.ordersRequired ?? offer?.requiredOrders ?? 0,
            earningAmount: h.earningAmount ?? offer?.earningAmount ?? 0,
            totalEarning: h.totalEarning ?? h.earningAmount ?? 0,
            status: h.status || 'pending',
            date: h.completedAt || h.createdAt,
            completedAt: h.completedAt || h.createdAt
        };
    });

    return {
        history,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function creditEarningAddonHistory(historyId, notes) {
    if (!historyId || !mongoose.Types.ObjectId.isValid(historyId)) return null;
    const doc = await FoodEarningAddonHistory.findById(historyId).populate('offerId');
    if (!doc) return null;
    if (doc.status !== 'pending') return doc.toObject();

    const amountToCredit = Number(doc.earningAmount || 0);

    // 1. Update history status
    doc.status = 'credited';
    doc.creditedAt = new Date();
    doc.creditedNotes = typeof notes === 'string' ? notes.trim() : '';
    await doc.save();

    // 2. Credit the wallet
    if (amountToCredit > 0) {
        await FoodDeliveryWallet.findOneAndUpdate(
            { deliveryPartnerId: doc.deliveryPartnerId },
            { $inc: { balance: amountToCredit, totalEarnings: amountToCredit } },
            { upsert: true }
        );

        // 3. Create a transaction for ledger
        try {
            await DeliveryBonusTransaction.create({
                deliveryPartnerId: doc.deliveryPartnerId,
                transactionId: `ADDON-${String(doc._id).slice(-8).toUpperCase()}-${Date.now().toString().slice(-4)}`,
                amount: amountToCredit,
                reference: `Earning Addon: ${doc.offerId?.title || 'Offer Reward'}`
            });
        } catch (txnError) {
            console.error('Failed to create bonus transaction:', txnError);
            // Non-blocking but should be logged.
        }
    }

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: doc.deliveryPartnerId },
            {
                title: 'Incentive Credited! 🎯',
                body: `Your incentive for "${doc.offerId?.title || 'Earning Addon'}" has been approved and moved to your pocket.`,
                image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                data: {
                    type: 'incentive_credited',
                    historyId: String(doc._id),
                    amount: String(doc.earningAmount || 0)
                }
            }
        );
    } catch (e) {
        console.error('Failed to send incentive credited notification:', e);
    }

    return doc.toObject();
}

export async function cancelEarningAddonHistory(historyId, reason) {
    if (!historyId || !mongoose.Types.ObjectId.isValid(historyId)) return null;
    const doc = await FoodEarningAddonHistory.findById(historyId).populate('offerId');
    if (!doc) return null;
    if (doc.status !== 'pending') return doc.toObject();
    doc.status = 'cancelled';
    doc.cancelledAt = new Date();
    doc.cancelReason = typeof reason === 'string' ? reason.trim() : '';
    await doc.save();

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: doc.deliveryPartnerId },
            {
                title: 'Incentive Update 📋',
                body: `Your incentive request for "${doc.offerId?.title || 'Earning Addon'}" was not approved. Reason: ${doc.cancelReason || 'Ineligible'}`,
                image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                data: {
                    type: 'incentive_rejected',
                    historyId: String(doc._id),
                    reason: doc.cancelReason
                }
            }
        );
    } catch (e) {
        console.error('Failed to send incentive rejection notification:', e);
    }

    return doc.toObject();
}

export async function checkEarningAddonCompletions(deliveryPartnerId, _force = false) {
    const now = new Date();
    
    // Only search for active offers that are currently running.
    const activeOffers = await FoodEarningAddon.find({
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now }
    }).lean();

    if (activeOffers.length === 0) return { completionsFound: 0 };

    let partnerIds = [];
    if (deliveryPartnerId === 'all') {
        const partners = await FoodDeliveryPartner.find({ status: 'approved' }).select('_id').lean();
        partnerIds = partners.map(p => p._id);
    } else if (deliveryPartnerId && mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        partnerIds = [new mongoose.Types.ObjectId(deliveryPartnerId)];
    }

    if (partnerIds.length === 0) return { completionsFound: 0 };

    let globalCompletions = 0;

    for (const pId of partnerIds) {
        for (const offer of activeOffers) {
            // Find existing history so we don't grant it twice for the same offer.
            const existing = await FoodEarningAddonHistory.findOne({
                deliveryPartnerId: pId,
                offerId: offer._id,
                status: { $in: ['pending', 'credited'] }
            }).lean();

            if (existing) continue;

            // Count orders delivered by this partner during the offer period.
            const orderCount = await FoodOrder.countDocuments({
                'dispatch.deliveryPartnerId': pId,
                orderStatus: 'delivered',
                'deliveryState.deliveredAt': { $gte: offer.startDate, $lte: offer.endDate }
            });

            if (orderCount >= (offer.requiredOrders || 1)) {
                // Requirement met!
                const history = await FoodEarningAddonHistory.create({
                    offerId: offer._id,
                    deliveryPartnerId: pId,
                    ordersCompleted: orderCount,
                    ordersRequired: offer.requiredOrders,
                    earningAmount: offer.earningAmount,
                    totalEarning: offer.earningAmount,
                    status: 'pending',
                    completedAt: now
                });
                
                // Update current redemptions in addon
                await FoodEarningAddon.findByIdAndUpdate(offer._id, { $inc: { currentRedemptions: 1 } });
                
                // Auto-credit immediately!
                try {
                    await creditEarningAddonHistory(history._id, 'Auto-credited upon completion');
                } catch (creditErr) {
                    console.error('Failed to auto-credit addon history', creditErr);
                }
                
                globalCompletions++;
            }
        }
    }

    return { completionsFound: globalCompletions };
}

export async function getDeliveryPartnerById(id) {
    const partner = await FoodDeliveryPartner.findById(id).populate({
        path: 'assignedVendors',
        select: '_id restaurantName'
    }).lean();
    if (!partner) return null;
    const deliveryId = partner._id ? `DP-${partner._id.toString().slice(-8).toUpperCase()}` : null;
    return {
        ...partner,
        email: partner.email || null,
        deliveryId,
        status: partner.status === 'rejected' ? 'blocked' : partner.status,
        profileImage: partner.profilePhoto ? { url: partner.profilePhoto } : null,
        documents: {
            drivingLicense: (partner.drivingLicensePhoto || partner.drivingLicenseNumber)
                ? { number: partner.drivingLicenseNumber || null, document: partner.drivingLicensePhoto || null }
                : null,
            drivingLicenseBack: partner.drivingLicenseBackPhoto ? { document: partner.drivingLicenseBackPhoto } : null,
            nationalId: partner.nationalIdUrl ? { document: partner.nationalIdUrl } : null,
            vehicleRegistration: partner.vehicleRegistrationUrl ? { document: partner.vehicleRegistrationUrl } : null,
            vehicleInsurance: partner.vehicleInsuranceUrl ? { document: partner.vehicleInsuranceUrl } : null,
            bankDetails:
                partner.bankAccountHolderName || partner.bankAccountNumber || partner.bankIfscCode || partner.bankName
                    ? {
                        accountHolderName: partner.bankAccountHolderName || null,
                        accountNumber: partner.bankAccountNumber || null,
                        ifscCode: partner.bankIfscCode || null,
                        bankName: partner.bankName || null
                    }
                    : null
        },
        location: (partner.address || partner.city || partner.state)
            ? { addressLine1: partner.address, city: partner.city, state: partner.state }
            : null,
        vehicle: (partner.vehicleType || partner.vehicleName || partner.vehicleNumber)
            ? {
                type: partner.vehicleType,
                brand: partner.vehicleName,
                model: partner.vehicleName,
                number: partner.vehicleNumber
            }
            : null
    };
}

export async function getDeliverymanReviews(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const foodFilter = {
        'ratings.deliveryPartner.rating': { $exists: true, $ne: null }
    };
    
    const dmbFilter = {
        'isRated': true,
        'deliveryRating': { $exists: true, $ne: null }
    };

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');
        
        // Find delivery partners matching search
        const partners = await FoodDeliveryPartner.find({
            $or: [
                { name: searchRegex },
                { phone: searchRegex }
            ]
        }).select('_id').lean();
        
        // Find customers matching search
        const customers = await FoodUser.find({
            $or: [
                { name: searchRegex },
                { email: searchRegex }
            ]
        }).select('_id').lean();

        foodFilter.$or = [
            { orderId: searchRegex },
            { 'ratings.deliveryPartner.comment': searchRegex },
            { 'dispatch.deliveryPartnerId': { $in: partners.map(p => p._id) } },
            { userId: { $in: customers.map(c => c._id) } }
        ];
        
        dmbFilter.$or = [
            { orderId: searchRegex },
            { 'ratingFeedback': searchRegex },
            { 'dispatch.deliveryPartnerId': { $in: partners.map(p => p._id) } },
            { userId: { $in: customers.map(c => c._id) } }
        ];
    }

    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');

    const [foodDocs, dmbDocs, totalFood, totalDmb] = await Promise.all([
        FoodOrder.find(foodFilter)
            .sort({ createdAt: -1 })
            .limit(skip + limit)
            .populate('userId', 'name email phone')
            .populate('dispatch.deliveryPartnerId', 'name phone')
            .select('orderId userId dispatch.deliveryPartnerId ratings.deliveryPartner createdAt deliveryState.deliveredAt')
            .lean(),
        DMBDailyOrder.find(dmbFilter)
            .sort({ createdAt: -1 })
            .limit(skip + limit)
            .populate('userId', 'name email phone')
            .populate('dispatch.deliveryPartnerId', 'name phone')
            .select('orderId userId dispatch.deliveryPartnerId deliveryRating ratingFeedback createdAt deliveredAt')
            .lean(),
        FoodOrder.countDocuments(foodFilter),
        DMBDailyOrder.countDocuments(dmbFilter)
    ]);

    const foodReviews = foodDocs.map(doc => ({
        orderId: doc.orderId,
        deliveryman: doc.dispatch?.deliveryPartnerId?.name || 'Unknown',
        deliverymanId: doc.dispatch?.deliveryPartnerId?._id || 'N/A',
        deliverymanPhone: doc.dispatch?.deliveryPartnerId?.phone || 'N/A',
        customer: doc.userId?.name || 'Unknown',
        customerId: doc.userId?._id || 'N/A',
        customerPhone: doc.userId?.phone || 'N/A',
        review: doc.ratings?.deliveryPartner?.comment || '',
        rating: doc.ratings?.deliveryPartner?.rating || 0,
        submittedAt: doc.createdAt,
        deliveredAt: doc.deliveryState?.deliveredAt,
        type: 'food'
    }));
    
    const dmbReviews = dmbDocs.map(doc => ({
        orderId: doc.orderId,
        deliveryman: doc.dispatch?.deliveryPartnerId?.name || 'Unknown',
        deliverymanId: doc.dispatch?.deliveryPartnerId?._id || 'N/A',
        deliverymanPhone: doc.dispatch?.deliveryPartnerId?.phone || 'N/A',
        customer: doc.userId?.name || 'Unknown',
        customerId: doc.userId?._id || 'N/A',
        customerPhone: doc.userId?.phone || 'N/A',
        review: doc.ratingFeedback || '',
        rating: doc.deliveryRating || 0,
        submittedAt: doc.createdAt,
        deliveredAt: doc.deliveredAt,
        type: 'dmb'
    }));

    const allReviews = [...foodReviews, ...dmbReviews]
        .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt))
        .slice(skip, skip + limit)
        .map((review, index) => ({
            ...review,
            sl: skip + index + 1
        }));

    const total = totalFood + totalDmb;

    return { reviews: allReviews, total, page, limit };
}

export async function approveDeliveryPartner(id, zoneIds, allowedShifts, maxVendorCapacity) {
    if (!zoneIds || !Array.isArray(zoneIds) || zoneIds.length === 0) {
        throw new ValidationError('At least one valid Zone ID must be assigned to approve the delivery partner');
    }
    
    // validate all zones
    const zoneCount = await FoodZone.countDocuments({ _id: { $in: zoneIds } });
    if (zoneCount !== zoneIds.length) {
        throw new ValidationError('One or more assigned zones do not exist');
    }

    const partner = await FoodDeliveryPartner.findById(id);
    if (!partner) return null;
    partner.zoneIds = zoneIds.map(z => new mongoose.Types.ObjectId(z));
    partner.allowedShifts = allowedShifts || [];
    partner.maxVendorCapacity = Number(maxVendorCapacity) || 0;
    partner.status = 'approved';
    partner.approvedAt = new Date();
    partner.rejectedAt = undefined;
    partner.rejectionReason = undefined;
    await partner.save();

    try {
        await assignVendorsToDeliveryPartner(partner._id);
    } catch (err) {
        logger.error(`[ASSIGN-VENDOR] Failed to assign vendors to delivery partner: ${err.message}`);
    }

    try {
        const { notifyVendorsOfDriverUpdate } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.service.js');
        await notifyVendorsOfDriverUpdate(partner);
    } catch (e) {
        logger.error(`[REALTIME-DRIVER-ASSIGN] Failed to notify vendors of driver approval/assign: ${e.message}`);
    }

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: partner._id },
            {
                title: 'Welcome Aboard! 🚲',
                body: `Your delivery partner application has been approved. You can now go online and start earning!`,
                image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                data: {
                    type: 'onboarding_approved',
                    partnerId: String(partner._id)
                }
            }
        );
    } catch (e) {
        console.error('Failed to send delivery partner approval notification:', e);
    }

    // PRD ACM-64: driver approval is FCM + email, cannot be turned off.
    if (partner.email) {
        queueEmail({
            to: partner.email,
            subjectKey: 'Welcome! You are approved.',
            bodyKey: 'Welcome aboard{{name}}! Your delivery partner application has been approved. You can now go online in the app and start earning.',
            vars: { name: partner.name ? `, ${partner.name}` : '' },
            ownerType: 'DELIVERY_PARTNER',
            ownerId: partner._id
        }).catch((e) => console.error('Failed to send delivery partner approval email:', e.message));
    }

    // Referral crediting: on approval, credit the referrer partner's pocket balance via DeliveryBonusTransaction.
    try {
        const referrerId = partner.referredBy ? String(partner.referredBy) : '';
        if (referrerId && mongoose.Types.ObjectId.isValid(referrerId)) {
            const already = await FoodReferralLog.findOne({ refereeId: partner._id, role: 'DELIVERY_PARTNER' }).lean();
            if (!already) {
                const settingsDoc = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
                const reward = Math.max(0, Number(settingsDoc?.referralRewardDelivery) || 0);
                const limit = Math.max(0, Number(settingsDoc?.referralLimitDelivery) || 0);
                const referrer = await FoodDeliveryPartner.findById(referrerId).select('_id referralCount status').lean();

                if (referrer && referrer.status === 'approved' && reward > 0 && limit > 0 && Number(referrer.referralCount || 0) < limit) {
                    const log = await FoodReferralLog.create({
                        referrerId: referrer._id,
                        refereeId: partner._id,
                        role: 'DELIVERY_PARTNER',
                        rewardAmount: reward,
                        status: 'credited'
                    });

                    await Promise.all([
                        FoodDeliveryPartner.updateOne({ _id: referrer._id }, { $inc: { referralCount: 1 } }),
                        addDeliveryPartnerBonus(
                            { deliveryPartnerId: String(referrer._id), amount: reward, reference: 'Referral bonus' },
                            null
                        )
                    ]);
                } else {
                    await FoodReferralLog.create({
                        referrerId: new mongoose.Types.ObjectId(referrerId),
                        refereeId: partner._id,
                        role: 'DELIVERY_PARTNER',
                        rewardAmount: reward,
                        status: 'rejected',
                        reason: !referrer ? 'referrer_not_found' : reward <= 0 ? 'reward_disabled' : limit <= 0 ? 'limit_disabled' : 'limit_reached'
                    });
                }
            }
        }
    } catch (e) {
        // Never fail approval due to referral errors.
        // eslint-disable-next-line no-console
        console.warn('Referral crediting failed (delivery approval):', e?.message || e);
    }
    return partner.toObject();
}

export async function rejectDeliveryPartner(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodDeliveryPartner.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'rejected',
                rejectedAt: new Date(),
                rejectionReason: typeof reason === 'string' ? reason.trim() : undefined,
                approvedAt: null
            }
        },
        { new: true }
    ).lean();

    if (updated) {
        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnerSafely(
                { ownerType: 'DELIVERY_PARTNER', ownerId: updated._id },
                {
                    title: 'Onboarding Update 📋',
                    body: `Your application to join as a delivery partner was rejected. Reason: ${reason || 'Incomplete documents'}.`,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: 'onboarding_rejected',
                        partnerId: String(updated._id),
                        reason: reason || ''
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send delivery partner rejection notification:', e);
        }

        // PRD ACM-64: driver rejection is FCM + email, cannot be turned off.
        if (updated.email) {
            queueEmail({
                to: updated.email,
                subjectKey: 'Application not approved',
                bodyKey: 'Thanks for applying to become a DailyMealBox delivery partner. We were not able to approve your application this time.\n\nReason: {{reason}}\n\nYou can fix the flagged issue and resubmit your documents from the app at any time.',
                vars: { reason: reason || 'Incomplete documents' },
                ownerType: 'DELIVERY_PARTNER',
                ownerId: updated._id
            }).catch((e) => console.error('Failed to send delivery partner rejection email:', e.message));
        }
    }
    return updated;
}

export async function deleteDeliveryPartner(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodDeliveryPartner.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'rejected',
                rejectedAt: new Date(),
                rejectionReason: 'Account deactivated by admin',
                approvedAt: null,
                fcmTokens: [],
                fcmTokenMobile: []
            }
        },
        { new: true }
    ).lean();

    if (updated) {
        // Clear refresh tokens to force logout
        const { FoodRefreshToken } = await import('../../../../core/refreshTokens/refreshToken.model.js');
        await FoodRefreshToken.deleteMany({ userId: id });

        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnerSafely(
                { ownerType: 'DELIVERY_PARTNER', ownerId: updated._id },
                {
                    title: 'Account Deactivated 🚫',
                    body: `Your delivery partner account has been deactivated by the admin.`,
                    image: 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png',
                    data: {
                        type: 'account_deactivated',
                        partnerId: String(updated._id)
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send delivery partner deactivation notification:', e);
        }
    }
    return updated;
}

// ----- Zones CRUD -----
export async function getZones(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const isActive = query.isActive;
    const search = typeof query.search === 'string' ? query.search.trim() : '';

    const filter = {};
    if (isActive !== undefined && isActive !== '') {
        filter.isActive = isActive === 'true' || isActive === '1';
    }
    if (search) {
        filter.$or = [
            { name: { $regex: search, $options: 'i' } },
            { zoneName: { $regex: search, $options: 'i' } },
            { serviceLocation: { $regex: search, $options: 'i' } },
            { country: { $regex: search, $options: 'i' } }
        ];
    }

    // Zones are made under City & Sub-Zones. The list holds the sub-zones of a city (with the city's name); a zone that
    // belongs to no city is a leftover of the old Zone Setup — listed only with `unassigned=true`, to attach or delete.
    const { AdminCity } = await import('../models/adminCity.model.js');
    const cities = await AdminCity.find({}).select('name zoneIds').lean();
    const cityOf = new Map();
    for (const c of cities) for (const z of c.zoneIds || []) cityOf.set(String(z), c);
    const inCities = [...cityOf.keys()].map((id) => new mongoose.Types.ObjectId(id));
    filter._id = query.unassigned === 'true' || query.unassigned === '1' ? { $nin: inCities } : { $in: inCities };

    const [zones, total] = await Promise.all([
        FoodZone.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        FoodZone.countDocuments(filter)
    ]);
    return {
        zones: zones.map((z) => ({ ...z, cityId: cityOf.get(String(z._id))?._id || null, cityName: cityOf.get(String(z._id))?.name || '' })),
        total, page, limit
    };
}

export async function deleteZone(id) {
    const zone = await FoodZone.findByIdAndDelete(id);
    if (zone) {
        const { AdminCity } = await import('../models/adminCity.model.js');
        await AdminCity.updateMany({ zoneIds: zone._id }, { $pull: { zoneIds: zone._id } });
    }
    invalidateZoneCache();
    invalidateZoneCityCache();
    return zone ? { id } : null;
}

// ----- Financial Overview Summary (admin) -----
export async function getFinancialOverviewSummary() {
    const { FoodOrder } = await import('../../orders/models/order.model.js');
    const { FoodTransaction } = await import('../../orders/models/foodTransaction.model.js');
    const { FoodRestaurantWithdrawal } = await import('../../restaurant/models/foodRestaurantWithdrawal.model.js');
    const { FoodDeliveryWithdrawal } = await import('../../delivery/models/foodDeliveryWithdrawal.model.js');
    const { FoodRestaurant } = await import('../../restaurant/models/restaurant.model.js');
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const { DeliveryBonusTransaction } = await import('../models/deliveryBonusTransaction.model.js');
    const { getVendorEarningsSummary } = await import('../../restaurant/services/restaurantFinance.service.js');

    // 1. Calculate Vendor Wallet Balances, Total Vendor Earnings, and extracted Commission VAT across all Restaurants
    let totalVendorEarned = 0;
    let totalVendorPaid = 0;
    let totalVendorWalletBalance = 0;
    let totalVendorCommissionVat = 0; // The platform tax/commission deducted from vendors
    let totalVendorPlatformFee = 0; // Platform fee deducted from vendors (ledger + subscription orders)
    try {
        const restaurants = await FoodRestaurant.find({}).select('_id').lean();
        for (const rest of restaurants) {
            const summaryObj = await getVendorEarningsSummary(rest._id);
            const net = Number(summaryObj?.summary?.netEarnings || summaryObj?.summary?.grossEarnings || 0);
            const paid = Number(summaryObj?.summary?.totalWithdrawals || 0);
            const available = Number(summaryObj?.summary?.availableBalance ?? Math.max(0, net - paid));
            const commVat = Number(summaryObj?.summary?.commissionVatDeduction || 0);
            
            totalVendorEarned += net;
            totalVendorPaid += paid;
            totalVendorWalletBalance += available;
            totalVendorCommissionVat += commVat;
            totalVendorPlatformFee += Number(summaryObj?.summary?.platformCommissionVatDeduction || 0);
        }
    } catch (_) {}

    // Direct Withdrawal sum fallback if needed
    let directVendorPaid = 0;
    try {
        const vAgg = await FoodRestaurantWithdrawal.aggregate([
            { $group: { _id: null, total: { $sum: '$amount' } } }
        ]);
        directVendorPaid = Number(vAgg[0]?.total || 0);
    } catch (_) {}
    totalVendorPaid = Math.max(totalVendorPaid, directVendorPaid);

    // 2. Calculate Delivery Driver Wallet Balances & Total Driver Earnings
    let totalDriverEarned = 0; // delivery fees + tips from delivered orders only
    let totalDriverBonus = 0; // admin bonuses are paid on top and are not order earnings
    let totalDriverPaid = 0;
    let totalDriverWalletBalance = 0;
    try {
        const { FoodDeliveryPartner } = await import('../../delivery/models/deliveryPartner.model.js');
        const { FoodDeliveryWallet } = await import('../../delivery/models/deliveryWallet.model.js');
        const { getDeliveryPartnerWalletEnhanced } = await import('../../delivery/services/deliveryFinance.service.js');

        // Sum via enhanced wallets for each driver individually (Strict definition)
        const partners = await FoodDeliveryPartner.find({}).select('_id').lean();
        
        for (const p of partners) {
            try {
                const w = await getDeliveryPartnerWalletEnhanced(p._id);
                // Earnings from delivered orders (fees + tips); the bonuses admin gave are counted separately.
                totalDriverEarned += Number(w?.totalEarned || 0);
                totalDriverBonus += Number(w?.totalBonus || 0);
                // totalWithdrawn = Actually paid out
                totalDriverPaid += Number(w?.totalWithdrawn || 0);
                // pocketBalance = Available to withdraw (Wallet Balance)
                totalDriverWalletBalance += Number(w?.pocketBalance || 0);
            } catch (_) {}
        }

        // Fallback to FoodDeliveryWallet model sum if enhanced calculation somehow returns 0
        if (totalDriverEarned === 0 && totalDriverWalletBalance === 0) {
            const walletAgg = await FoodDeliveryWallet.aggregate([
                { 
                    $group: { 
                        _id: null, 
                        totalBalance: { $sum: { $ifNull: ['$balance', 0] } },
                        totalEarnings: { $sum: { $ifNull: ['$totalEarnings', 0] } },
                        totalBonus: { $sum: { $ifNull: ['$totalBonus', 0] } },
                        totalSettled: { $sum: { $ifNull: ['$totalSettled', 0] } }
                    } 
                }
            ]);
            
            totalDriverWalletBalance = Number(walletAgg[0]?.totalBalance || 0);
            totalDriverEarned = Number(walletAgg[0]?.totalEarnings || 0);
            totalDriverBonus = Number(walletAgg[0]?.totalBonus || 0);
            totalDriverPaid = Number(walletAgg[0]?.totalSettled || 0);
        }
    } catch (_) {}

    // 3. Platform Revenue (Admin Commission) & Orders Gross Payments & Tax
    let adminCommission = 0;
    let unledgeredCommission = 0;
    let totalCustomerPayments = 0;
    let totalTaxCollected = 0;

    try {
        const [orderPricingAgg, txAgg] = await Promise.all([
            FoodOrder.aggregate([
                { $match: { orderStatus: { $in: ['delivered'] } } },
                {
                    $group: {
                        _id: null,
                        totalComm: { $sum: { $add: [{ $ifNull: ['$pricing.restaurantCommission', 0] }, { $ifNull: ['$pricing.platformFee', 0] }] } },
                        totalCust: { $sum: { $ifNull: ['$pricing.total', 0] } },
                        totalTax: { $sum: { $max: [{ $ifNull: ['$vatBreakdown.commissionVatAmount', 0] }, { $ifNull: ['$pricing.restaurantCommission', 0] }, { $ifNull: ['$pricing.tax', 0] }] } },
                        totalVendorShare: { $sum: { $subtract: [{ $ifNull: ['$pricing.subtotal', 0] }, { $ifNull: ['$pricing.restaurantCommission', 0] }] } },
                        totalRiderShare: { $sum: { $ifNull: ['$pricing.deliveryFee', 0] } }
                    }
                }
            ]),
            FoodTransaction.aggregate([
                { $match: { status: { $in: ['captured', 'authorized'] } } },
                {
                    $group: {
                        _id: null,
                        totalComm: { $sum: { $add: [{ $ifNull: ['$amounts.restaurantCommission', { $ifNull: ['$pricing.restaurantCommission', 0] }] }, { $ifNull: ['$pricing.platformFee', 0] }] } },
                        totalCust: { $sum: { $ifNull: ['$pricing.total', 0] } },
                        totalTax: { $sum: { $max: [{ $ifNull: ['$amounts.commissionVatAmount', 0] }, { $ifNull: ['$amounts.restaurantCommission', 0] }, { $ifNull: ['$pricing.restaurantCommission', 0] }] } },
                        totalVendorShare: { $sum: { $subtract: [{ $ifNull: ['$pricing.subtotal', 0] }, { $ifNull: ['$amounts.restaurantCommission', { $ifNull: ['$pricing.restaurantCommission', 0] }] }] } },
                        totalRiderShare: { $sum: { $ifNull: ['$pricing.deliveryFee', 0] } }
                    }
                }
            ])
        ]);

        const o = orderPricingAgg[0] || {};
        const t = txAgg[0] || {};

        // Delivered food orders that have no ledger row yet are missing from the per-vendor figures above: add their
        // vendor share and commission here (orders WITH a ledger row are already inside the per-vendor totals).
        const [unledgered] = await FoodOrder.aggregate([
            { $match: { orderStatus: 'delivered' } },
            { $lookup: { from: 'food_transactions', localField: '_id', foreignField: 'orderId', as: 'tx' } },
            { $match: { tx: { $size: 0 } } },
            {
                $group: {
                    _id: null,
                    vendorShare: { $sum: { $subtract: [{ $ifNull: ['$pricing.subtotal', 0] }, { $ifNull: ['$pricing.restaurantCommission', 0] }] } },
                    commission: { $sum: { $ifNull: ['$pricing.restaurantCommission', 0] } },
                    platformFee: { $sum: { $ifNull: ['$pricing.platformFee', 0] } },
                    riderShare: { $sum: { $ifNull: ['$pricing.deliveryFee', 0] } }
                }
            }
        ]);
        totalVendorEarned += Number(unledgered?.vendorShare || 0);
        unledgeredCommission = Number(unledgered?.commission || 0) + Number(unledgered?.platformFee || 0);

        totalCustomerPayments = Math.max(Number(o.totalCust || 0), Number(t.totalCust || 0));
        totalTaxCollected = totalVendorCommissionVat + Math.max(Number(o.totalTax || 0), Number(t.totalTax || 0));

        if (totalDriverEarned === 0) {
            totalDriverEarned = Math.max(Number(o.totalRiderShare || 0), Number(t.totalRiderShare || 0));
        }
    } catch (_) {}

    // 4. Customer Subscriptions with Tax
    let subRevenueWithTax = 0;
    let subCount = 0;
    let subTax = 0;
    let subPlatformFee = 0;
    try {
        const subAgg = await DMBSubscription.aggregate([
            {
                $match: {
                    status: { $in: ['active', 'paused', 'cancelled', 'expired'] }
                }
            },
            {
                $group: {
                    _id: null,
                    total: { $sum: { $ifNull: ['$pricing.totalPrice', 0] } },
                    totalTax: { $sum: { $add: [{ $ifNull: ['$pricing.foodVatAmount', 0] }, { $ifNull: ['$pricing.deliveryVatAmount', 0] }] } },
                    totalPlatformFee: { $sum: { $ifNull: ['$pricing.platformFeeAmount', 0] } },
                    count: { $sum: 1 }
                }
            }
        ]);
        subRevenueWithTax = Number(subAgg[0]?.total || 0);
        subTax = Number(subAgg[0]?.totalTax || 0);
        subPlatformFee = Number(subAgg[0]?.totalPlatformFee || 0);
        subCount = Number(subAgg[0]?.count || 0);
    } catch (_) {}

    // Calculate final summary totals
    const finalTotalCustomerPayments = totalCustomerPayments + subRevenueWithTax;
    const finalTotalFoodTaxCollected = totalTaxCollected + subTax;

    // What the platform itself earns: commission and platform fees only. The customer total (which already contains VAT)
    // and the VAT collected for the tax office are shown separately and are not platform earnings.
    adminCommission = totalVendorCommissionVat + totalVendorPlatformFee + unledgeredCommission + subPlatformFee;

    return {
        adminTotalEarnings: adminCommission,
        vendorStats: {
            totalEarned: totalVendorEarned,
            totalPaidByAdmin: totalVendorPaid,
            pendingBalance: totalVendorWalletBalance,
            walletBalance: totalVendorWalletBalance
        },
        deliveryStats: {
            totalEarned: totalDriverEarned,
            totalBonus: totalDriverBonus,
            totalPaidByAdmin: totalDriverPaid,
            pendingBalance: totalDriverWalletBalance,
            walletBalance: totalDriverWalletBalance
        },
        subscriptionStats: {
            totalRevenueWithTax: subRevenueWithTax,
            totalSubscriptions: subCount
        },
        summary: {
            totalCustomerPayments: finalTotalCustomerPayments,
            totalFoodTaxCollected: finalTotalFoodTaxCollected
        }
    };
}

// ----- Withdrawals (admin) -----
export async function getWithdrawals(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.status && query.status !== 'all') {
        filter.status = query.status.toLowerCase();
    }
    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = new mongoose.Types.ObjectId(query.restaurantId);
    }

    const [withdrawals, total] = await Promise.all([
        FoodRestaurantWithdrawal.find(filter)
            .populate('restaurantId', 'restaurantName profileImage ownerName phone ownerPhone accountHolderName accountNumber ifscCode accountType upiId upiQrImage')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodRestaurantWithdrawal.countDocuments(filter)
    ]);

    // UI expects status with first letter capitalized, and data in 'requests' key
    const requests = withdrawals.map((w) => ({
        ...w,
        id: w._id,
        restaurantName: w.restaurantId?.restaurantName || 'N/A',
        restaurantIdString: w.restaurantId ? `REST${w.restaurantId._id.toString().slice(-6).padStart(6, '0')}` : 'N/A',
        restaurantBankDetails: {
            accountHolderName: w.bankDetails?.accountHolderName || w.restaurantId?.accountHolderName || '',
            accountNumber: w.bankDetails?.accountNumber || w.restaurantId?.accountNumber || '',
            ifscCode: w.bankDetails?.ifscCode || w.restaurantId?.ifscCode || '',
            accountType: w.restaurantId?.accountType || '',
            upiId: w.restaurantId?.upiId || '',
            upiQrImage: w.restaurantId?.upiQrImage || ''
        },
        status: w.status.charAt(0).toUpperCase() + w.status.slice(1)
    }));

    return { requests, total, page, limit };
}

export async function updateWithdrawalStatus(id, { status, adminNote, rejectionReason, transactionId }) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid withdrawal ID');
    
    const update = {
        status: String(status).toLowerCase(),
        adminNote,
        rejectionReason,
        transactionId,
        processedAt: new Date()
    };

    const updated = await FoodRestaurantWithdrawal.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true }
    ).populate('restaurantId', 'restaurantName').lean();

    if (!updated) throw new ValidationError('Withdrawal request not found');
    return updated;
}

export async function getDeliveryWithdrawals(query = {}) {
    const limit = parseInt(query.limit, 10) || 100;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.status && query.status !== 'All') {
        filter.status = query.status.toLowerCase();
    }

    if (query.search) {
        // Search by amount or placeholder for name (name requires join usually)
        if (!isNaN(query.search)) {
            filter.amount = Number(query.search);
        }
    }

    const [withdrawals, total] = await Promise.all([
        FoodDeliveryWithdrawal.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('deliveryPartnerId', 'name phone profilePartnerId upiId upiQrCode')
            .lean(),
        FoodDeliveryWithdrawal.countDocuments(filter)
    ]);

    const requests = withdrawals.map((w) => ({
        ...w,
        id: w._id,
        deliveryName: w.deliveryPartnerId?.name || 'N/A',
        deliveryPhone: w.deliveryPartnerId?.phone || 'N/A',
        deliveryIdString: w.deliveryPartnerId?.profilePartnerId || 'N/A',
        status: w.status.charAt(0).toUpperCase() + w.status.slice(1)
    }));

    return { requests, total, page, limit };
}

export async function updateDeliveryWithdrawalStatus(id, { status, adminNote, rejectionReason, transactionId }) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid withdrawal ID');
    
    const update = {
        status: String(status).toLowerCase(),
        adminNote,
        rejectionReason,
        transactionId,
        processedAt: new Date()
    };

    const updated = await FoodDeliveryWithdrawal.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true }
    ).populate('deliveryPartnerId', 'name phone profilePartnerId').lean();

    if (!updated) throw new ValidationError('Withdrawal request not found');

    // If approved, deduct from wallet balance
    if (status.toLowerCase() === 'approved' || status.toLowerCase() === 'processed') {
        const amount = Number(updated.amount || 0);
        if (amount > 0) {
            await FoodDeliveryWallet.findOneAndUpdate(
                { deliveryPartnerId: updated.deliveryPartnerId?._id || updated.deliveryPartnerId },
                { 
                    $inc: { 
                        balance: -amount,
                        totalSettled: amount 
                    } 
                }
            );
        }
    }

    return updated;
}

/**
 * Fetch delivery partner wallets with financial summary
 */
export async function getDeliveryWallets(query = {}) {
    const limit = parseInt(query.limit, 10) || 20;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const filter = { status: 'approved' };
    if (query.search) {
        filter.$or = [
            { name: new RegExp(query.search, 'i') },
            { phone: new RegExp(query.search, 'i') }
        ];
    }

    const [partners, total] = await Promise.all([
        FoodDeliveryPartner.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodDeliveryPartner.countDocuments(filter)
    ]);

    const cashLimitSettings = await FoodDeliveryCashLimit.findOne({ isActive: true }).lean();
    const globalLimit = Number(cashLimitSettings?.deliveryCashLimit || 0);

    const wallets = await Promise.all(partners.map(async (p) => {
        const wallet = await FoodDeliveryWallet.findOne({ deliveryPartnerId: p._id }).lean();
        const partnerIdstr = p._id ? `DP-${p._id.toString().slice(-8).toUpperCase()}` : '—';
        
        if (!p._id) {
            return {
                walletId: wallet?._id,
                deliveryId: p._id,
                name: p.name,
                phone: p.phone || '',
                deliveryIdString: partnerIdstr,
                pocketBalance: 0,
                remainingCashLimit: globalLimit,
                cashCollected: 0,
                totalEarning: 0,
                bonus: 0,
                totalWithdrawn: 0,
                cashInHand: 0,
            };
        }

        const partnerId = new mongoose.Types.ObjectId(p._id);

        const { getDeliveryPartnerWalletEnhanced } = await import('../../delivery/services/deliveryFinance.service.js');
        const enhancedWallet = await getDeliveryPartnerWalletEnhanced(p._id);

        return {
            walletId: wallet?._id,
            deliveryId: p._id,
            name: p.name,
            phone: p.phone || '',
            deliveryIdString: partnerIdstr,
            pocketBalance: enhancedWallet.pocketBalance || 0,
            remainingCashLimit: enhancedWallet.availableCashLimit || 0,
            cashCollected: enhancedWallet.cashInHand || 0,
            totalEarning: enhancedWallet.totalEarned || 0,
            bonus: enhancedWallet.totalBonus || 0,
            totalWithdrawn: enhancedWallet.totalWithdrawn || 0,
            cashInHand: enhancedWallet.cashInHand || 0,
        };
    }));

    return { 
        wallets, 
        pagination: { 
            total, 
            page, 
            limit, 
            pages: Math.ceil(total / limit) || 1 
        } 
    };
}

/**
 * Fetch cash limit settlement (deposit) transactions
 */
export async function getCashLimitSettlements(query = {}) {
    const limit = parseInt(query.limit, 10) || 20;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.search) {
        // Search by razorpay ID or find partner IDs to search by partner
        if (query.search.startsWith('pay_')) {
            filter.razorpayPaymentId = query.search;
        }
    }

    const [deposits, total] = await Promise.all([
        FoodDeliveryCashDeposit.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('deliveryPartnerId', 'name phone')
            .lean(),
        FoodDeliveryCashDeposit.countDocuments(filter)
    ]);

    const transactions = deposits.map((d) => ({
        id: d._id,
        createdAt: d.createdAt,
        deliveryId: d.deliveryPartnerId?._id,
        deliveryName: d.deliveryPartnerId?.name || 'N/A',
        deliveryIdString: d.deliveryPartnerId?.phone || 'N/A',
        amount: Number(d.amount || 0),
        status: d.status,
        razorpayPaymentId: d.razorpayPaymentId || '-'
    }));

    let extraTotal = 0;
    try {
        const { PaymentTransaction } = await import('../../../payments/payments.models.js');
        const payFilter = { purpose: 'driver_deposit', status: 'paid' };
        if (query.search) payFilter.publicId = { $regex: new RegExp(String(query.search).trim(), 'i') };
        const [payRows, payCount] = await Promise.all([
            PaymentTransaction.find(payFilter).sort({ createdAt: -1 }).limit(limit).lean(),
            PaymentTransaction.countDocuments(payFilter)
        ]);
        extraTotal = payCount;
        const driverIds = [...new Set(payRows.map(p => p.refs?.driverId || p.userId).filter(Boolean).map(String))];
        const drivers = driverIds.length ? await FoodDeliveryPartner.find({ _id: { $in: driverIds } }).select('name phone').lean() : [];
        const driverMap = new Map(drivers.map(dr => [String(dr._id), dr]));
        for (const p of payRows) {
            const dr = driverMap.get(String(p.refs?.driverId || p.userId || ''));
            transactions.push({
                id: p._id,
                createdAt: p.createdAt,
                deliveryId: dr?._id || p.userId,
                deliveryName: dr?.name || 'Driver',
                deliveryIdString: dr?.phone || 'N/A',
                amount: Number(p.amount || 0),
                status: p.status,
                razorpayPaymentId: p.publicId || p.gateway?.paymentIntentId || '-'
            });
        }
        transactions.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    } catch { /* ignore */ }

    const combinedTotal = total + extraTotal;
    return { 
        transactions: transactions.slice(0, limit), 
        pagination: { 
            total: combinedTotal, 
            page, 
            limit, 
            pages: Math.ceil(combinedTotal / limit) || 1 
        } 
    };
}

export async function getSidebarBadges() {
    try {
        const [
            pendingRestaurants,
            pendingDeliveryPartners,
            pendingFoods,
            pendingAddons,
            pendingOrders,
            pendingOfflinePayments,
            pendingRestaurantWithdrawals,
            pendingDeliveryWithdrawals,
            openUserSupportTickets,
            openDeliverySupportTickets,
            pendingEarningAddons,
            pendingSafetyReports,
            pendingEmergencyHelp,
            pendingRestaurantComplaints
        ] = await Promise.all([
            FoodRestaurant.countDocuments({ status: 'pending' }),
            FoodDeliveryPartner.countDocuments({ status: 'pending' }),
            FoodItem.countDocuments({ status: 'pending' }),
            FoodAddon.countDocuments({ status: 'pending' }),
            FoodOrder.countDocuments({ orderStatus: 'pending' }),
            FoodOrder.countDocuments({ paymentMethod: 'offline_payment', orderStatus: 'pending' }),
            FoodRestaurantWithdrawal.countDocuments({ status: 'pending' }),
            FoodDeliveryWithdrawal.countDocuments({ status: 'pending' }),
            FoodSupportTicket.countDocuments({ status: 'open', userId: { $exists: true }, restaurantId: { $exists: false } }),
            DeliverySupportTicket.countDocuments({ status: 'open' }),
            FoodEarningAddonHistory.countDocuments({ status: 'pending' }),
            FoodSafetyEmergencyReport.countDocuments({ status: 'pending' }),
            FoodDeliveryEmergencyHelp.countDocuments({ status: 'pending' }),
            FoodSupportTicket.countDocuments({ status: 'open', restaurantId: { $exists: true } })
        ]);

        return {
            restaurants: pendingRestaurants,
            deliveryPartners: pendingDeliveryPartners,
            foods: pendingFoods + pendingAddons,
            foodApprovals: pendingFoods,
            orders: pendingOrders,
            offlinePayments: pendingOfflinePayments,
            restaurantWithdrawals: pendingRestaurantWithdrawals,
            deliveryWithdrawals: pendingDeliveryWithdrawals,
            userSupportTickets: openUserSupportTickets,
            deliverySupportTickets: openDeliverySupportTickets,
            earningAddons: pendingEarningAddons,
            safetyReports: pendingSafetyReports,
            emergencyHelp: pendingEmergencyHelp,
            restaurantComplaints: pendingRestaurantComplaints
        };
    } catch (error) {
        console.error('Error fetching sidebar badges:', error);
        return {};
    }
}

export async function updateRestaurantZoneRank(restaurantId, rank) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Invalid restaurant ID');
    }
    
    const parsedRank = rank === null || rank === '' ? null : parseInt(rank, 10);
    
    if (parsedRank !== null && (isNaN(parsedRank) || parsedRank < 1 || parsedRank > 5)) {
        throw new ValidationError('Rank must be between 1 and 5');
    }

    const restaurant = await FoodRestaurant.findById(restaurantId);
    if (!restaurant) {
        throw new ValidationError('Restaurant not found');
    }

    // If assigning a rank, ensure no other restaurant in the same zone has this rank
    if (parsedRank !== null && restaurant.zoneId) {
        await FoodRestaurant.updateMany(
            { zoneId: restaurant.zoneId, zoneRank: parsedRank, _id: { $ne: restaurantId } },
            { $set: { zoneRank: null } }
        );
    }

    restaurant.zoneRank = parsedRank;
    await restaurant.save();

    return restaurant;
}

// ─── Delivery Order Fee Settings & Commission Audit ────────────────────────────
export async function getDeliveryOrderFeeSettings() {
    const { DeliveryOrderFeeSettings } = await import('../models/deliveryOrderFeeSettings.model.js');
    let settings = await DeliveryOrderFeeSettings.findOne({ isActive: true });
    if (!settings) {
        settings = await DeliveryOrderFeeSettings.create({
            feePerOrder: 0,
            commissionPerDay: 0,
            commissionPerWeek: 0,
            commissionPerMonth: 0,
            isActive: true
        });
    }
    return settings;
}

export async function updateDeliveryOrderFeeSettings(body = {}) {
    const { DeliveryOrderFeeSettings } = await import('../models/deliveryOrderFeeSettings.model.js');
    
    const feePerOrder = Number(body.feePerOrder) || 0;
    const commissionPerDay = Number(body.commissionPerDay) || 0;
    const commissionPerWeek = Number(body.commissionPerWeek) || 0;
    const commissionPerMonth = Number(body.commissionPerMonth) || 0;

    let settings = await DeliveryOrderFeeSettings.findOne({ isActive: true });
    if (settings) {
        settings.feePerOrder = Math.max(0, feePerOrder);
        settings.commissionPerDay = Math.max(0, commissionPerDay);
        settings.commissionPerWeek = Math.max(0, commissionPerWeek);
        settings.commissionPerMonth = Math.max(0, commissionPerMonth);
        await settings.save();
    } else {
        settings = await DeliveryOrderFeeSettings.create({
            feePerOrder: Math.max(0, feePerOrder),
            commissionPerDay: Math.max(0, commissionPerDay),
            commissionPerWeek: Math.max(0, commissionPerWeek),
            commissionPerMonth: Math.max(0, commissionPerMonth),
            isActive: true
        });
    }
    return settings;
}

export async function getDeliveryCommissionAudit(query = {}) {
    const { DeliveryOrderFeeSettings } = await import('../models/deliveryOrderFeeSettings.model.js');
    const { FoodDeliveryPartner } = await import('../../delivery/models/deliveryPartner.model.js');
    
    const settings = await getDeliveryOrderFeeSettings();
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { status: 'approved' }; // Active drivers

    const [partners, total] = await Promise.all([
        FoodDeliveryPartner.find(filter)
            .select('user name phone primaryZoneId zoneIds availabilityStatus vehicle.type')
            .populate('primaryZoneId', 'name zoneName')
            .populate('zoneIds', 'name zoneName')
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodDeliveryPartner.countDocuments(filter)
    ]);

    // For each partner, we return what they owe based on the current settings.
    // (This acts as a display grid for the admin).
    const auditData = partners.map(p => ({
        partnerId: p._id,
        partnerName: p.name || 'Unknown',
        phone: p.phone || 'N/A',
        zone: p.primaryZoneId?.zoneName || p.primaryZoneId?.name || p.zoneIds?.[0]?.zoneName || p.zoneIds?.[0]?.name || 'Unassigned',
        currentStatus: p.availabilityStatus || 'offline',
        dailyCommissionOwed: settings.commissionPerDay,
        weeklyCommissionOwed: settings.commissionPerWeek,
        monthlyCommissionOwed: settings.commissionPerMonth,
    }));

    return { auditData, total, page, limit, settings };
}

// ─── Vendor Timing Settings ────────────────────────────────────────────────

// Slot windows live in the DeliverySlot collection (admin CRUD). This document only keeps global rules.
// The returned object stays keyed by slot key ({ lunch: {...}, early_bird: {...} }) for existing consumers,
// and also exposes the ordered `slots` array.
export async function getVendorTimingSettings() {
    const { VendorTimingSettings } = await import('../models/vendorTimingSettings.model.js');
    const { listSlots, getSlotTimingMap } = await import('../../../dailymealbox/deliverySlot/deliverySlot.service.js');
    const doc = (await VendorTimingSettings.findOne({ isActive: true }).lean()) || {};
    return {
        ...(await getSlotTimingMap()),
        slots: await listSlots(),
        mealChangeCutoffTime: doc.mealChangeCutoffTime || '20:00',
        bypassPrepTimingRestrictions: Boolean(doc.bypassPrepTimingRestrictions)
    };
}

const isValidTime = (t) => /^\d{2}:\d{2}$/.test(t || '');

export async function upsertVendorTimingSettings(payload) {
    const { VendorTimingSettings } = await import('../models/vendorTimingSettings.model.js');

    const update = {
        mealChangeCutoffTime: isValidTime(payload.mealChangeCutoffTime) ? payload.mealChangeCutoffTime : '20:00',
        ...(payload.bypassPrepTimingRestrictions !== undefined ? { bypassPrepTimingRestrictions: Boolean(payload.bypassPrepTimingRestrictions) } : {}),
        isActive:  true
    };

    const doc = await VendorTimingSettings.findOneAndUpdate(
        { isActive: true },
        { $set: update },
        { new: true, upsert: true, runValidators: false }
    ).lean();
    return doc;
}

export async function getVendorSubscribers(vendorId, options = {}) {
    const mongoose = (await import('mongoose')).default;
    if (!vendorId || !mongoose.Types.ObjectId.isValid(vendorId)) {
        throw new Error('Invalid vendor ID');
    }
    const { page = 1, limit = 10, status, mealType, planType, search } = options;
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const { FoodUser } = await import('../../../../core/users/user.model.js');
    
    let query = { vendorId: new mongoose.Types.ObjectId(vendorId) };
    if (status) query.status = status;
    if (planType) query.duration = planType;
    if (mealType) query['meals.type'] = mealType;
    
    if (search) {
        const users = await FoodUser.find({
            $or: [
                { name: { $regex: search, $options: 'i' } },
                { phone: { $regex: search, $options: 'i' } }
            ]
        }).select('_id').lean();
        const userIds = users.map(u => u._id);
        
        query.$or = [
            { subscriptionId: { $regex: search, $options: 'i' } },
            { userId: { $in: userIds } }
        ];
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
        DMBSubscription.find(query)
            .populate('userId', 'name phone email profileImage')
            .populate('mealPlanId', 'name')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(parseInt(limit, 10))
            .lean(),
        DMBSubscription.countDocuments(query)
    ]);

    const { subscriptionProgress } = await import('../../../dailymealbox/subscription/progress.js');
    const progressOf = new Map(await Promise.all(docs.map(async (doc) => [String(doc._id), await subscriptionProgress(doc)])));
    const subscribers = docs.map(doc => {
        const user = doc.userId || {};
        const mealPlan = doc.mealPlanId || {};
        const progress = progressOf.get(String(doc._id));
        const remainingDays = progress.deliveriesLeft; // deliveries still to come, not calendar days

        return {
            _id: doc._id,
            subscriptionId: doc.subscriptionId,
            customerName: user.name || 'Unknown',
            customerPhone: user.phone || 'N/A',
            customerEmail: user.email || 'N/A',
            customerId: user._id,
            planName: mealPlan.name || 'Custom Plan',
            planType: doc.duration,
            mealTypes: (doc.meals || []).map(m => m.type).join(', '),
            deliveryDays: doc.deliveryDays === 'mon_fri' ? 'Mon-Fri' : (doc.deliveryDays === 'full_week' ? 'Full Week' : (doc.deliveryDays || 'N/A')),
            startDate: doc.startDate,
            endDate: doc.endDate,
            remainingDays,
            deliveriesLeft: progress.deliveriesLeft,
            totalDeliveries: progress.totalDeliveries,
            lastDeliveryDate: progress.lastDeliveryDate,
            status: doc.status,
            totalRevenue: doc.pricing?.totalPrice || 0,
            assignedDeliveryPartner: doc.assignedDeliveryPartner || null,
        };
    });

    return { subscribers, total, page: parseInt(page, 10), pages: Math.ceil(total / limit) || 1 };
}

export async function getVendorSubscribersSummary(vendorId) {
    const mongoose = (await import('mongoose')).default;
    if (!vendorId || !mongoose.Types.ObjectId.isValid(vendorId)) {
        throw new Error('Invalid vendor ID');
    }
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const objectId = new mongoose.Types.ObjectId(vendorId);

    const stats = await DMBSubscription.aggregate([
        { $match: { vendorId: objectId } },
        {
            $group: {
                _id: '$status',
                count: { $sum: 1 },
                revenue: { $sum: '$pricing.totalPrice' }
            }
        }
    ]);

    const summary = {
        totalSubscribers: 0,
        activeSubscribers: 0,
        pausedSubscribers: 0,
        expiredSubscribers: 0,
        cancelledSubscribers: 0,
        totalRevenue: 0
    };

    stats.forEach(stat => {
        summary.totalSubscribers += stat.count;
        
        // Only include revenue from successfully completed payments
        if (['active', 'paused', 'expired'].includes(stat._id)) {
            summary.totalRevenue += stat.revenue || 0;
        }

        if (stat._id === 'active') summary.activeSubscribers += stat.count;
        if (stat._id === 'paused') summary.pausedSubscribers += stat.count;
        if (stat._id === 'expired') summary.expiredSubscribers += stat.count;
        if (stat._id === 'cancelled') summary.cancelledSubscribers += stat.count;
    });

    return summary;
}

export async function getVendorSubscriberDetails(vendorId, subId) {
    const mongoose = (await import('mongoose')).default;
    if (!subId || !mongoose.Types.ObjectId.isValid(subId)) {
        throw new Error('Invalid subscription ID');
    }
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
    const { deliveriesOn } = await import('../../../dailymealbox/subscription/schedule.js');
    const { storageDateStr, addDays } = await import('../../../../utils/platformTime.js');
    const { listSlots, getSlotLabel } = await import('../../../dailymealbox/deliverySlot/deliverySlot.service.js');

    const subscription = await DMBSubscription.findOne({ _id: subId, vendorId })
        .populate('mealPlanId', 'name')
        .populate('meals.mealPlanId', 'name')
        .populate('userId', 'name phone email addresses')
        .lean();

    if (!subscription) return null;

    const dailyOrders = await DMBDailyOrder.find({ subscriptionId: subId })
        .populate('dispatch.deliveryPartnerId', 'name phone')
        .lean();

    // Deliveries left / total, meals left / total and the last delivery day — counted in deliveries, not calendar days.
    const { subscriptionProgress } = await import('../../../dailymealbox/subscription/progress.js');
    const progress = await subscriptionProgress(subscription);
    const remainingDays = progress.deliveriesLeft;

    const user = subscription.userId || {};
    let address = {};
    if (subscription.deliveryAddress) {
        address = subscription.deliveryAddress;
    } else if (user.addresses && user.addresses.length > 0) {
        address = user.addresses.find(a => a.isDefault) || user.addresses[0];
    }

    // Every delivery of the subscription, not only the days whose order has already been generated: the full schedule from
    // the start to the end of the paid period, each date/slot joined with its real order (status, driver, proof) when it exists.
    const slotDefs = await listSlots();
    const slotName = (key) => getSlotLabel(slotDefs, key) || key;
    const { holidaySetForZone } = await import('../../../dailymealbox/platform/holiday.service.js');
    const holidays = await holidaySetForZone(subscription.zoneId); // a holiday is not a delivery day
    const rows = [];
    const seen = new Set();
    const orderAt = new Map(dailyOrders.map((o) => [`${storageDateStr(o.deliveryDate)}|${o.deliverySlot}`, o]));
    if (subscription.startDate) {
        const from = new Date(storageDateStr(subscription.startDate));
        const to = subscription.endDate ? new Date(storageDateStr(subscription.endDate)) : addDays(from, 60);
        for (let day = from, guard = 0; day < to && guard < 400; day = addDays(day, 1), guard++) {
            for (const d of deliveriesOn(subscription, day, { slotDefs, holidays })) {
                const key = `${storageDateStr(day)}|${d.slot}`;
                const order = orderAt.get(key);
                seen.add(key);
                rows.push({ day, slot: d.slot, order });
            }
        }
    }
    // Orders that exist but fall outside the computed schedule (moved or manual) are still listed.
    for (const o of dailyOrders) {
        const key = `${storageDateStr(o.deliveryDate)}|${o.deliverySlot}`;
        if (!seen.has(key)) rows.push({ day: new Date(o.deliveryDate), slot: o.deliverySlot, order: o });
    }
    rows.sort((x, y) => new Date(y.day) - new Date(x.day));

    const slotKeys = subscription.deliverySlots?.length ? subscription.deliverySlots : (subscription.deliverySlot ? [subscription.deliverySlot] : []);
    const todayStr = storageDateStr(new Date());

    return {
        ...subscription,
        userId: user,
        deliveryAddress: address,
        remainingDays,
        deliveriesLeft: progress.deliveriesLeft,
        totalDeliveries: progress.totalDeliveries,
        mealsLeft: progress.mealsLeft,
        totalMealsCount: progress.totalMeals,
        lastDeliveryDate: progress.lastDeliveryDate,
        deliverySlotsInfo: slotKeys.map((k) => ({ key: k, name: slotName(k) })),
        mealsInfo: (subscription.meals || []).map((m) => ({ name: m.mealPlanId?.name || m.name || '', quantity: m.quantity || 1 })),
        deliveryHistory: rows.map(({ day, slot, order }) => ({
            _id: order?._id || `${storageDateStr(day)}|${slot}`,
            deliveryDate: day,
            mealType: slotName(slot),
            status: order?.status || (storageDateStr(day) < todayStr ? 'no_order' : 'scheduled'),
            driverName: order?.dispatch?.deliveryPartnerId?.name || '',
            driverPhone: order?.dispatch?.deliveryPartnerId?.phone || '',
            podImage: order?.proofPhotoUrl || order?.proofOfDelivery || null
        }))
    };
}

export async function getAllSubscribersSummary() {
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const stats = await DMBSubscription.aggregate([
        {
            $group: {
                _id: null,
                totalSubscribers: { $sum: 1 },
                activeSubscribers: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } },
                pausedSubscribers: { $sum: { $cond: [{ $eq: ['$status', 'paused'] }, 1, 0] } },
                expiredSubscribers: { $sum: { $cond: [{ $eq: ['$status', 'expired'] }, 1, 0] } },
                cancelledSubscribers: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
                totalRevenue: { 
                    $sum: { 
                        $cond: [
                            { $in: ['$status', ['active', 'paused', 'expired']] },
                            { $ifNull: ['$pricing.totalPrice', 0] },
                            0
                        ]
                    } 
                }
            }
        }
    ]);
    return stats[0] || {
        totalSubscribers: 0,
        activeSubscribers: 0,
        pausedSubscribers: 0,
        expiredSubscribers: 0,
        cancelledSubscribers: 0,
        totalRevenue: 0
    };
}

export async function getAllSubscribers(options = {}) {
    const { page = 1, limit = 10, status, mealType, planType, search } = options;
    const { DMBSubscription } = await import('../../../dailymealbox/subscription/subscription.model.js');
    const { FoodUser } = await import('../../../../core/users/user.model.js');
    
    let query = {};
    if (status) query.status = status;
    if (planType) query.duration = planType;
    if (mealType) query['meals.type'] = mealType;
    
    if (search) {
        const users = await FoodUser.find({
            $or: [
                { name: { $regex: search, $options: 'i' } },
                { phone: { $regex: search, $options: 'i' } }
            ]
        }).select('_id').lean();
        const userIds = users.map(u => u._id);
        
        query.$or = [
            { subscriptionId: { $regex: search, $options: 'i' } },
            { userId: { $in: userIds } }
        ];
    }

    const skip = (page - 1) * limit;
    const [docs, total] = await Promise.all([
        DMBSubscription.find(query)
            .populate('userId', 'name phone email profileImage')
            .populate('mealPlanId', 'name')
            .populate('vendorId', 'restaurantName')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(parseInt(limit, 10))
            .lean(),
        DMBSubscription.countDocuments(query)
    ]);

    const { subscriptionProgress } = await import('../../../dailymealbox/subscription/progress.js');
    const progressOf = new Map(await Promise.all(docs.map(async (doc) => [String(doc._id), await subscriptionProgress(doc)])));
    const subscribers = docs.map(doc => {
        const user = doc.userId || {};
        const mealPlan = doc.mealPlanId || {};
        const vendor = doc.vendorId || {};
        const progress = progressOf.get(String(doc._id));
        const remainingDays = progress.deliveriesLeft; // deliveries still to come, not calendar days

        return {
            _id: doc._id,
            subscriptionId: doc.subscriptionId,
            customerName: user.name || 'Unknown',
            customerPhone: user.phone || 'N/A',
            customerEmail: user.email || 'N/A',
            customerId: user._id,
            vendorName: vendor.restaurantName || 'Unknown Vendor',
            vendorId: doc.vendorId?._id || doc.vendorId,
            planName: mealPlan.name || 'Custom Plan',
            planType: doc.duration,
            mealTypes: (doc.meals || []).map(m => m.type).join(', '),
            deliveryDays: doc.deliveryDays === 'mon_fri' ? 'Mon-Fri' : (doc.deliveryDays === 'full_week' ? 'Full Week' : (doc.deliveryDays || 'N/A')),
            startDate: doc.startDate,
            endDate: doc.endDate,
            remainingDays,
            deliveriesLeft: progress.deliveriesLeft,
            totalDeliveries: progress.totalDeliveries,
            lastDeliveryDate: progress.lastDeliveryDate,
            status: doc.status,
            totalRevenue: doc.pricing?.totalPrice || 0,
            assignedDeliveryPartner: doc.assignedDeliveryPartner || null,
        };
    });

    return { data: subscribers, total, page: parseInt(page, 10), pages: Math.ceil(total / limit) || 1 };
}

export async function getVendorEarningsList(query = {}) {
    const search = typeof query.search === 'string' ? query.search.trim() : '';
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { status: 'approved' };
    if (search) {
        filter.restaurantName = { $regex: search, $options: 'i' };
    }

    const [restaurants, total] = await Promise.all([
        FoodRestaurant.find(filter)
            .select('restaurantName ownerName ownerEmail ownerPhone createdAt')
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodRestaurant.countDocuments(filter)
    ]);

    const { getVendorEarningsSummary } = await import('../../restaurant/services/restaurantFinance.service.js');

    const data = [];
    for (const rest of restaurants) {
        const summaryObj = await getVendorEarningsSummary(rest._id);
        const summary = summaryObj?.summary || {
            totalOrders: 0,
            grossEarnings: 0,
            commissionVatDeduction: 0,
            platformCommissionVatDeduction: 0,
            foodVatDeduction: 0,
            netEarnings: 0,
            totalWithdrawals: 0,
            availableBalance: 0
        };

        data.push({
            vendorId: rest._id,
            vendorIdString: `REST${rest._id.toString().slice(-6).padStart(6, '0')}`,
            vendorName: rest.restaurantName || 'N/A',
            ownerName: rest.ownerName || 'N/A',
            ownerEmail: rest.ownerEmail || 'N/A',
            ownerPhone: rest.ownerPhone || 'N/A',
            createdAt: rest.createdAt,
            ...summary
        });
    }

    return { data, total, page, limit, pages: Math.ceil(total / limit) || 1 };
}

export async function getShiftChangeRequests(options = {}) {
    const { status, page = 1, limit = 20 } = options;
    const filter = {};
    if (status) filter.status = status;

    const skip = (Number(page) - 1) * Number(limit);

    const [requests, total] = await Promise.all([
        DeliveryShiftChangeRequest.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(Number(limit))
            .populate('partnerId', 'name phone profilePhoto')
            .lean(),
        DeliveryShiftChangeRequest.countDocuments(filter)
    ]);

    return { requests, total, page: Number(page), limit: Number(limit) };
}

export async function approveShiftChangeRequest(requestId, adminId) {
    const request = await DeliveryShiftChangeRequest.findById(requestId);
    if (!request) throw new Error('Request not found');
    if (request.status !== 'pending') throw new Error(`Request is already ${request.status}`);

    const partner = await FoodDeliveryPartner.findById(request.partnerId);
    if (!partner) throw new Error('Partner not found');

    // Update partner shifts
    partner.allowedShifts = request.requestedShifts;
    await partner.save();

    // Update request status
    request.status = 'approved';
    request.adminId = adminId;
    request.resolvedAt = new Date();
    await request.save();

    return request;
}

export async function rejectShiftChangeRequest(requestId, adminId) {
    const request = await DeliveryShiftChangeRequest.findById(requestId);
    if (!request) throw new Error('Request not found');
    if (request.status !== 'pending') throw new Error(`Request is already ${request.status}`);

    request.status = 'rejected';
    request.adminId = adminId;
    request.resolvedAt = new Date();
    await request.save();

    return request;
}
