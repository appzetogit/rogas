import '../../../core/users/user.model.js';
import { getSlotPriorityMap, listSlots, slotServesDay } from '../deliverySlot/deliverySlot.service.js';
import { platformCurrencySync } from '../../payments/payments.settings.js';
// import { DMBDailyOrder } from './dmb.dailyOrder.model.js';
// import { DMBSubscription } from './subscription.model.js';
// import { DMBMealPlan } from '../mealplan/mealPlan.model.js';
// import { CollectionBatch } from '../delivery/collectionBatch.model.js';
// import { FoodRestaurant } from '../../food/restaurant/models/restaurant.model.js';
// import { FoodDeliveryPartner } from '../../food/delivery/models/deliveryPartner.model.js';
// import { getIO } from '../../../config/socket.js';
// import { logger } from '../../../utils/logger.js';
// import crypto from 'crypto';

// /**
//  * DMB Daily Orders Service
//  * Handles creation and management of per-day delivery instances
//  */

// // ─── Helpers ──────────────────────────────────────────────────────────────────
// const toDateOnly = (date) => {
//     const d = new Date(date);
//     d.setUTCHours(0, 0, 0, 0);
//     return d;
// };

// const dateStr = (date) => new Date(date).toISOString().split('T')[0];

// // ─── Helper: Fetch fresh dishName from DMBDailyMenu & update order if needed ──
// // Ensures vendor's latest meal choice always reflects in customer orders.
// const refreshMealNameFromDailyMenu = async (order) => {
//     try {
//         const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
//         const dayStart = toDateOnly(new Date(order.deliveryDate));
//         let updated = false;

//         for (const m of order.meals) {
//             const planId = m.mealPlanId?._id || m.mealPlanId;
//             if (!planId) continue;
//             try {
//                 let dailyMenuItem = await DMBDailyMenu.findOne({
//                     vendorId: order.vendorId,
//                     mealPlanId: planId,
//                     date: dayStart
//                 }).lean();
//                 if (!dailyMenuItem) {
//                     dailyMenuItem = await DMBDailyMenu.findOne({
//                         vendorId: order.vendorId,
//                         date: dayStart
//                     }).lean();
//                 }
//                 if (dailyMenuItem?.dishName && m.name !== dailyMenuItem.dishName) {
//                     m.name = dailyMenuItem.dishName;
//                     updated = true;
//                 }
//             } catch (e) { /* ignore */ }
//         }

//         if (updated) {
//             await DMBDailyOrder.updateOne({ _id: order._id }, { $set: { meals: order.meals } });
//         }
//     } catch (e) {
//         // silently ignore import errors
//     }
//     return order;
// };

// // ─── Helper: Fetch and attach custom daily menu details (photo, nutrition) to lean orders ──
// const attachDailyMenuDetails = async (orders) => {
//     try {
//         const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
//         const ordersArray = Array.isArray(orders) ? orders : [orders];
//         for (const order of ordersArray) {
//             const dayStart = toDateOnly(new Date(order.deliveryDate));
//             for (const m of (order.meals || [])) {
//                 const planId = m.mealPlanId?._id || m.mealPlanId;
//                 let dailyMenuItem = null;
//                 if (planId) {
//                     dailyMenuItem = await DMBDailyMenu.findOne({
//                         vendorId: order.vendorId?._id || order.vendorId,
//                         mealPlanId: planId,
//                         date: dayStart
//                     }).lean();
//                 }
//                 if (!dailyMenuItem) {
//                     dailyMenuItem = await DMBDailyMenu.findOne({
//                         vendorId: order.vendorId?._id || order.vendorId,
//                         date: dayStart
//                     }).lean();
//                 }
//                 if (dailyMenuItem) {
//                     if (dailyMenuItem.dishName) m.name = dailyMenuItem.dishName;
//                     if (dailyMenuItem.photo) m.customPhoto = dailyMenuItem.photo;
//                     if (dailyMenuItem.nutrition) m.customNutrition = dailyMenuItem.nutrition;
//                     if (dailyMenuItem.description) m.customDescription = dailyMenuItem.description;
//                 }
//             }
//         }
//     } catch (e) {
//         // silently ignore
//     }
//     return orders;
// };


// /**
//  * Generate DMBDailyOrder records for all active subscriptions on a given date.
//  * Called at startup / CRON / on-demand to ensure orders exist for today+tomorrow.
//  */
// export const generateDailyOrdersForDate = async (targetDate = new Date()) => {
//     const dayStart = toDateOnly(targetDate);
//     const dayEnd = new Date(dayStart);
//     dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

//     const dayOfWeek = dayStart.getUTCDay(); // 0=Sun, 1=Mon...6=Sat

//     // Skip if Sunday (no deliveries on Sunday by default)
//     // For mon_fri subscriptions, skip Sat & Sun
//     // This can be customized per subscription's deliveryDays

//     const activeSubscriptions = await DMBSubscription.find({ status: 'active' })
//         .populate('meals.mealPlanId', 'name pricePerDay')
//         .lean();

//     let created = 0;
//     let skipped = 0;

//     for (const sub of activeSubscriptions) {
//         try {
//             // Check if delivery day is applicable
//             const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
//             const isSaturday = dayOfWeek === 6;
//             const isSunday = dayOfWeek === 0;

//             const isMonFri = sub.deliveryDays === 'mon_fri';
//             const isFullWeek = sub.deliveryDays === 'full_week';

//             if (isMonFri && !isWeekday) {
//                 skipped++;
//                 continue;
//             }
//             /* For Sunday delivery enablement: commented out Sunday skip for full_week
//             if (isFullWeek && isSunday) {
//                 // Full week still skips Sunday in this implementation
//                 // Can be changed later per PRD
//                 skipped++;
//                 continue;
//             }
//             */

//             // Check if order already exists for this sub + date
//             const existing = await DMBDailyOrder.findOne({
//                 subscriptionId: sub._id,
//                 deliveryDate: { $gte: dayStart, $lt: dayEnd }
//             });

//             if (existing) {
//                 skipped++;
//                 continue;
//             }

//             // Build meals snapshot
//             const mealsSnapshot = [];
//             for (const m of (sub.meals || [])) {
//                 const planId = m.mealPlanId?._id || m.mealPlanId;
//                 let displayName = m.mealPlanId?.name || 'Meal';

//                 try {
//                     const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
//                     let dailyMenuItem = await DMBDailyMenu.findOne({
//                         vendorId: sub.vendorId,
//                         mealPlanId: planId,
//                         date: dayStart
//                     });
//                     if (!dailyMenuItem) {
//                         dailyMenuItem = await DMBDailyMenu.findOne({
//                             vendorId: sub.vendorId,
//                             date: dayStart
//                         });
//                     }
//                     if (dailyMenuItem && dailyMenuItem.dishName) {
//                         displayName = dailyMenuItem.dishName;
//                     }
//                 } catch (e) {
//                     logger.warn(`Error resolving daily menu for daily order: ${e.message}`);
//                 }

//                 mealsSnapshot.push({
//                     mealPlanId: planId,
//                     name: displayName,
//                     quantity: m.quantity || 1
//                 });
//             }

//             const totalPrice = (sub.meals || []).reduce((acc, m) => {
//                 const pricePerDay = m.mealPlanId?.pricePerDay || 0;
//                 return acc + (pricePerDay * (m.quantity || 1));
//             }, 0) || sub.pricing?.basePricePerDay || 0;

//             await DMBDailyOrder.create({
//                 subscriptionId: sub._id,
//                 userId: sub.userId,
//                 vendorId: sub.vendorId,
//                 meals: mealsSnapshot,
//                 deliveryDate: dayStart,
//                 deliverySlot: sub.deliverySlot,
//                 status: 'scheduled',
//                 pricing: { totalPrice, currency: 'INR' },
//                 deliveryAddress: sub.deliveryAddress
//             });

//             created++;
//         } catch (err) {
//             logger.warn(`Failed to generate daily order for sub ${sub._id}: ${err.message}`);
//         }
//     }

//     logger.info(`Daily orders for ${dateStr(targetDate)}: created=${created}, skipped=${skipped}`);
//     return { created, skipped, date: dateStr(targetDate) };
// };

// /**
//  * Ensure next 14 days of orders exist for a specific user.
//  * Called lazily when the customer opens HomeScreen / OrdersScreen.
//  * Generates orders for ALL upcoming days so vendor-scheduled meals appear.
//  */
// export const ensureOrdersForUser = async (userId) => {
//     const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js').catch(() => ({ DMBDailyMenu: null }));

//     // Get active subscriptions for this user
//     const subs = await DMBSubscription.find({ userId, status: 'active' })
//         .populate('meals.mealPlanId', 'name pricePerDay')
//         .lean();

//     const today = toDateOnly(new Date());
//     const tomorrow = toDateOnly(new Date(Date.now() + 86400000));

//     for (const sub of subs) {
//         // Collect all target dates to ensure orders exist.
//         // We always ensure today and tomorrow.
//         const targetDates = [today, tomorrow];

//         // Also query DMBDailyMenu for any upcoming customized menus from this vendor
//         if (DMBDailyMenu) {
//             try {
//                 const upcomingCustomMenus = await DMBDailyMenu.find({
//                     vendorId: sub.vendorId,
//                     date: { $gte: today }
//                 }).lean();
//                 for (const menu of upcomingCustomMenus) {
//                     const menuDate = toDateOnly(menu.date);
//                     if (!targetDates.some(d => d.getTime() === menuDate.getTime())) {
//                         targetDates.push(menuDate);
//                     }
//                 }
//             } catch (err) {
//                 logger.warn(`ensureOrdersForUser custom menu query failed: ${err.message}`);
//             }
//         }

//         // Now ensure order exists for each target date
//         for (const targetDate of targetDates) {
//             const dayStart = toDateOnly(targetDate);
//             const dayEnd = new Date(dayStart);
//             dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

//             const dayOfWeek = dayStart.getUTCDay();
//             const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
//             // Skip days not in subscription's delivery schedule
//             if (sub.deliveryDays === 'mon_fri' && !isWeekday) continue;
//             if (dayOfWeek === 0 && sub.deliveryDays !== 'full_week') continue; // Skip Sunday unless it is full_week

//             const existing = await DMBDailyOrder.findOne({
//                 subscriptionId: sub._id,
//                 deliveryDate: { $gte: dayStart, $lt: dayEnd }
//             });

//             if (!existing) {
//                 // Create new order for this day
//                 const mealsSnapshot = [];
//                 for (const m of (sub.meals || [])) {
//                     const planId = m.mealPlanId?._id || m.mealPlanId;
//                     let displayName = m.mealPlanId?.name || 'Meal';

//                     try {
//                         if (DMBDailyMenu) {
//                             let dailyMenuItem = await DMBDailyMenu.findOne({
//                                 vendorId: sub.vendorId,
//                                 mealPlanId: planId,
//                                 date: dayStart
//                             }).lean();
//                             if (!dailyMenuItem) {
//                                 dailyMenuItem = await DMBDailyMenu.findOne({
//                                     vendorId: sub.vendorId,
//                                     date: dayStart
//                                 }).lean();
//                             }
//                             if (dailyMenuItem?.dishName) {
//                                 displayName = dailyMenuItem.dishName;
//                             }
//                         }
//                     } catch (e) { }

//                     mealsSnapshot.push({
//                         mealPlanId: planId,
//                         name: displayName,
//                         quantity: m.quantity || 1
//                     });
//                 }

//                 const totalPrice = (sub.meals || []).reduce((acc, m) => {
//                     return acc + ((m.mealPlanId?.pricePerDay || 0) * (m.quantity || 1));
//                 }, 0) || sub.pricing?.basePricePerDay || 0;

//                 await DMBDailyOrder.create({
//                     subscriptionId: sub._id,
//                     userId: sub.userId,
//                     vendorId: sub.vendorId,
//                     meals: mealsSnapshot,
//                     deliveryDate: dayStart,
//                     deliverySlot: sub.deliverySlot,
//                     status: 'scheduled',
//                     pricing: { totalPrice, currency: 'INR' },
//                     deliveryAddress: sub.deliveryAddress
//                 }).catch(e => logger.warn(`ensureOrdersForUser: ${e.message}`));
//             }
//         }
//     }
// };

// /**
//  * Get today's and tomorrow's meal info for a customer (HomeScreen card)
//  * Always fetches fresh dishName from DMBDailyMenu so vendor changes reflect immediately.
//  */
// export const getTodayAndTomorrowMeals = async (userId) => {
//     await ensureOrdersForUser(userId);

//     const today = toDateOnly(new Date());
//     const tomorrow = toDateOnly(new Date(Date.now() + 86400000));
//     const dayAfterTomorrow = toDateOnly(new Date(Date.now() + 2 * 86400000));

//     // Fetch as mutable documents (NOT lean) so we can update + save if name changed
//     const orderDocs = await DMBDailyOrder.find({
//         userId,
//         deliveryDate: { $gte: today, $lt: dayAfterTomorrow },
//         status: { $nin: ['failed'] }
//     }).sort({ deliveryDate: 1 });

//     // Refresh meal names from latest DMBDailyMenu for each order
//     for (const order of orderDocs) {
//         let dirty = false;
//         if (!order.deliveryPin) {
//             order.deliveryPin = String(Math.floor(1000 + Math.random() * 9000));
//             dirty = true;
//         }
//         await refreshMealNameFromDailyMenu(order);
//         if (dirty) {
//             await order.save().catch(err => logger.error(`Error saving generated deliveryPin: ${err.message}`));
//         }
//     }

//     // Now populate for formatting
//     const orders = await DMBDailyOrder.find({
//         userId,
//         deliveryDate: { $gte: today, $lt: dayAfterTomorrow },
//         status: { $nin: ['failed'] }
//     })
//         .populate('vendorId', 'restaurantName profileImage city location')
//         .populate('dispatch.deliveryPartnerId', 'name profilePhoto vehicleType phone')
//         .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
//         .sort({ deliveryDate: 1 })
//         .lean();

//     // Attach custom photo, nutrition, description
//     await attachDailyMenuDetails(orders);

//     const todayOrders = orders.filter(o =>
//         new Date(o.deliveryDate).getTime() === today.getTime()
//     );
//     const tomorrowOrders = orders.filter(o =>
//         new Date(o.deliveryDate).getTime() === tomorrow.getTime()
//     );

//     return {
//         today: todayOrders.length > 0 ? formatOrderCard(todayOrders[0]) : null,
//         tomorrow: tomorrowOrders.length > 0 ? formatOrderCard(tomorrowOrders[0]) : null
//     };
// };

// /**
//  * Get upcoming + past orders for a customer (OrdersScreen)
//  * For upcoming orders, always refreshes dishName from DMBDailyMenu.
//  */
// export const getCustomerOrders = async (userId, { type = 'upcoming' } = {}) => {
//     await ensureOrdersForUser(userId);

//     const today = toDateOnly(new Date());

//     const filter = { userId };
//     if (type === 'upcoming') {
//         filter.deliveryDate = { $gte: today };
//         filter.status = { $nin: ['delivered', 'failed'] };
//     } else {
//         filter.$or = [
//             { deliveryDate: { $lt: today } },
//             { status: { $in: ['delivered', 'failed'] } }
//         ];
//     }

//     // For upcoming orders: refresh meal names from DMBDailyMenu first
//     if (type === 'upcoming') {
//         const orderDocs = await DMBDailyOrder.find(filter)
//             .sort({ deliveryDate: 1 })
//             .limit(50);
//         for (const order of orderDocs) {
//             let dirty = false;
//             if (!order.deliveryPin) {
//                 order.deliveryPin = String(Math.floor(1000 + Math.random() * 9000));
//                 dirty = true;
//             }
//             await refreshMealNameFromDailyMenu(order);
//             if (dirty) {
//                 await order.save().catch(err => logger.error(`Error saving generated deliveryPin: ${err.message}`));
//             }
//         }
//     }

//     const orders = await DMBDailyOrder.find(filter)
//         .populate('vendorId', 'restaurantName profileImage city location')
//         .populate('dispatch.deliveryPartnerId', 'name profilePhoto vehicleType phone')
//         .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
//         .populate('subscriptionId', 'deliveryDays')
//         .sort(type === 'upcoming' ? { deliveryDate: 1 } : { deliveryDate: -1 })
//         .limit(50)
//         .lean();

//     // Attach custom photo, nutrition, description
//     await attachDailyMenuDetails(orders);

//     // Resolve order status dynamically before returning
//     const mappedOrders = orders.map(order => {
//         let status = order.status;
//         const deliveryDateOnly = toDateOnly(order.deliveryDate);
//         if (deliveryDateOnly < today) {
//             if (status !== 'delivered' && status !== 'skipped' && status !== 'failed') {
//                 status = 'failed';
//             }
//         }
//         return {
//             ...order,
//             status
//         };
//     });

//     return mappedOrders.map(formatOrderCard);
// };

// /**
//  * Get vendor's daily orders (Vendor OrdersManager)
//  */
// export const getVendorDailyOrders = async (vendorId, { date, slot } = {}) => {
//     const targetDate = date ? toDateOnly(new Date(date)) : toDateOnly(new Date());
//     const nextDay = new Date(targetDate);
//     nextDay.setUTCDate(nextDay.getUTCDate() + 1);

//     const filter = {
//         vendorId,
//         deliveryDate: { $gte: targetDate, $lt: nextDay }
//     };
//     if (slot) filter.deliverySlot = slot;

//     const orders = await DMBDailyOrder.find(filter)
//         .populate('userId', 'name phone')
//         .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
//         .sort({ deliverySlot: 1, createdAt: 1 })
//         .lean();

//     // Attach custom photo, nutrition, description
//     await attachDailyMenuDetails(orders);

//     return orders.map(o => ({
//         _id: o._id,
//         orderId: o.orderId,
//         status: o.status,
//         deliverySlot: o.deliverySlot,
//         deliveryDate: o.deliveryDate,
//         customer: {
//             name: o.userId?.name || '',
//             phone: o.userId?.phone || ''
//         },
//         meals: o.meals.map(m => ({
//             name: m.name || m.mealPlanId?.name || 'Meal',
//             quantity: m.quantity,
//             photo: m.customPhoto || m.mealPlanId?.photos?.[0] || null,
//             nutrition: m.customNutrition || m.mealPlanId?.nutrition || null,
//             description: m.customDescription || m.mealPlanId?.description || ''
//         })),
//         pricing: o.pricing,
//         deliveryAddress: o.deliveryAddress,
//         collectionPin: o.collectionPin
//     }));
// };

// /**
//  * Vendor updates order status → broadcasts via Socket.IO to customer
//  */
// // ─── Prep Window Validation Helpers ─────────────────────────────────────────
// const isWithinPrepWindow = (slot, date = new Date()) => {
//     const hours = date.getHours();
//     const minutes = date.getMinutes();
//     const timeVal = hours * 60 + minutes; // minutes from midnight

//     if (slot === 'breakfast') {
//         return timeVal >= 4 * 60 + 30 && timeVal <= 6 * 60; // 04:30 to 06:00
//     }
//     if (slot === 'lunch') {
//         return timeVal >= 11 * 60 + 30 && timeVal <= 11 * 60 + 40; // 11:30 to 11:40
//     }
//     if (slot === 'dinner') {
//         return timeVal >= 16 * 60 + 30 && timeVal <= 18 * 60; // 16:30 to 18:00
//     }
//     return false;
// };

// const getLocalDateString = (date) => {
//     const d = new Date(date);
//     const year = d.getFullYear();
//     const month = String(d.getMonth() + 1).padStart(2, '0');
//     const day = String(d.getDate()).padStart(2, '0');
//     return `${year}-${month}-${day}`;
// };

// /**
//  * Triggers driver notification if all orders in a slot are ready.
//  */
// export const triggerDriverNotificationIfAllReady = async (vendorId, date, slot) => {
//     const targetDate = toDateOnly(date);
//     const nextDay = new Date(targetDate);
//     nextDay.setUTCDate(nextDay.getUTCDate() + 1);

//     const filter = {
//         vendorId,
//         deliveryDate: { $gte: targetDate, $lt: nextDay },
//         deliverySlot: slot
//     };

//     const allOrdersInSlot = await DMBDailyOrder.find(filter);
//     if (allOrdersInSlot.length === 0) {
//         logger.info(`No orders found for vendor ${vendorId} in slot ${slot} on ${dateStr(targetDate)}`);
//         return;
//     }

//     // Check if there are any orders still in scheduled or preparing status
//     const pendingOrders = allOrdersInSlot.filter(o => ['scheduled', 'preparing'].includes(o.status));
//     if (pendingOrders.length > 0) {
//         logger.info(`Cannot notify driver: there are still ${pendingOrders.length} pending orders for vendor ${vendorId} in slot ${slot} on ${dateStr(targetDate)}`);
//         return;
//     }

//     // Check if there are ready orders to collect
//     const readyOrders = allOrdersInSlot.filter(o => o.status === 'ready');
//     if (readyOrders.length === 0) {
//         logger.info(`All orders processed for vendor ${vendorId} in slot ${slot} on ${dateStr(targetDate)}, but none are 'ready' (all might be skipped).`);
//         return;
//     }

//     try {
//         const vendor = await FoodRestaurant.findById(vendorId).select('restaurantName location zoneId serviceZone city phone');
//         const vendorZoneId = vendor?.zoneId || vendor?.serviceZone;
//         const vendorCity = vendor?.city || vendor?.location?.city;

//         const driverFilter = {
//             availabilityStatus: 'online',
//             status: 'approved',
//         };

//         if (vendorZoneId) {
//             driverFilter.$or = [
//                 { zoneIds: vendorZoneId },
//                 { city: { $regex: new RegExp(`^${vendorCity}$`, 'i') } }
//             ];
//         } else if (vendorCity) {
//             driverFilter.city = { $regex: new RegExp(`^${vendorCity}$`, 'i') };
//         } else {
//             logger.warn(`Vendor ${vendorId} has no zoneId or city configured. Cannot broadcast.`);
//             return;
//         }

//         // Find existing batch or create a new one
//         let batch = await CollectionBatch.findOne({
//             vendorId,
//             deliveryDate: targetDate,
//             deliverySlot: slot
//         });

//         if (batch && batch.status !== 'pending') {
//             logger.info(`Batch ${batch.batchId} status is ${batch.status}, not broadcasting again.`);
//             return;
//         }

//         if (!batch) {
//             const pin = String(Math.floor(1000 + crypto.randomInt(9000))).padStart(4, '0');
//             batch = await CollectionBatch.create({
//                 vendorId,
//                 deliveryDate: targetDate,
//                 deliverySlot: slot,
//                 collectionPinHash: pin, // Store raw 4-digit PIN for verification
//                 boxCount: readyOrders.length,
//                 orderIds: readyOrders.map(o => o._id),
//                 status: 'pending'
//             });
//         } else {
//             batch.boxCount = readyOrders.length;
//             batch.orderIds = readyOrders.map(o => o._id);
//             await batch.save();
//         }

//         const onlineDrivers = await FoodDeliveryPartner.find(driverFilter).select('_id fcmTokens socketRoomId');
//         logger.info(`Vendor ${vendorId} automatic broadcast query matched ${onlineDrivers.length} online drivers`);

//         const io = getIO();
//         if (io && onlineDrivers.length > 0) {
//             const payload = {
//                 batchId: batch.batchId,
//                 slotType: slot,
//                 totalMealBoxCount: batch.boxCount,
//                 vendorInfo: {
//                     vendorId: vendor._id,
//                     vendorName: vendor.restaurantName,
//                     vendorLocation: vendor.location,
//                     vendorPhone: vendor.phone || ''
//                 },
//                 pickupStatus: batch.status,

//                 // Backward compatibility
//                 vendorId: vendor._id,
//                 vendorName: vendor.restaurantName,
//                 vendorLocation: vendor.location,
//                 boxCount: batch.boxCount,
//                 slot: slot,
//                 totalOrders: batch.boxCount
//             };

//             onlineDrivers.forEach(driver => {
//                 const roomName = `delivery:${driver._id.toString()}`;
//                 io.to(roomName).emit('new_delivery_request', payload);
//             });

//             logger.info(`Automatic notification for vendor ${vendorId} slot ${slot} batch ${batch.batchId} broadcasted to ${onlineDrivers.length} drivers`);
//         }
//     } catch (err) {
//         logger.error(`Error in triggerDriverNotificationIfAllReady: ${err.message}`);
//     }
// };

// export const notifyDriverOfRouteUpdate = (driverId) => {
//     try {
//         const io = getIO();
//         if (io && driverId) {
//             io.to(`delivery:${driverId.toString()}`).emit('order_status_update', {
//                 timestamp: Date.now(),
//                 message: 'Route updated'
//             });
//             logger.info(`Socket emitted order_status_update to driver ${driverId}`);
//         }
//     } catch (err) {
//         logger.warn(`Failed to notify driver of route update: ${err.message}`);
//     }
// };

// /**
//  * Vendor updates order status → broadcasts via Socket.IO to customer
//  */
// export const updateDailyOrderStatus = async (orderId, status, vendorId) => {
//     const validTransitions = {
//         scheduled: ['preparing', 'skipped'],
//         preparing: ['ready'],
//         ready: ['out_for_delivery'],
//         out_for_delivery: ['delivered'],
//         delivered: [],
//         skipped: [],
//         failed: []
//     };

//     const order = await DMBDailyOrder.findOne({ _id: orderId, vendorId });
//     if (!order) throw new Error('Order not found or not authorized');

//     /* For testing: Timing restrictions commented out
//     if (status === 'preparing') {
//         const orderDateStr = getLocalDateString(order.deliveryDate);
//         const todayStr = getLocalDateString(new Date());

//         if (orderDateStr !== todayStr) {
//             throw new Error('Can only start preparation for today\'s orders');
//         }

//         if (!isWithinPrepWindow(order.deliverySlot)) {
//             let windowText = '';
//             if (order.deliverySlot === 'breakfast') windowText = '4:30 AM – 6:00 AM';
//             else if (order.deliverySlot === 'lunch') windowText = '11:30 AM – 11:40 AM';
//             else if (order.deliverySlot === 'dinner') windowText = '4:30 PM – 6:00 PM';
//             throw new Error(`Cannot start preparation for ${order.deliverySlot} outside its configured preparation window (${windowText})`);
//         }
//     }
//     */

//     const allowed = validTransitions[order.status] || [];
//     if (!allowed.includes(status)) {
//         throw new Error(`Cannot transition from ${order.status} to ${status}`);
//     }

//     // Set timestamps
//     if (status === 'preparing') order.preparingAt = new Date();
//     if (status === 'ready') order.readyAt = new Date();
//     if (status === 'out_for_delivery') order.pickedUpAt = new Date();
//     if (status === 'delivered') order.deliveredAt = new Date();

//     order.status = status;
//     await order.save();

//     // Real-time: emit to customer's subscription room
//     const io = getIO();
//     if (io) {
//         const roomName = `sub_${order.subscriptionId}`;
//         io.to(roomName).emit('order_status_updated', {
//             orderId: order.orderId,
//             _id: order._id,
//             status: order.status,
//             deliveryDate: order.deliveryDate,
//             deliverySlot: order.deliverySlot,
//             updatedAt: new Date().toISOString()
//         });
//         logger.info(`Socket emitted order_status_updated to room ${roomName}: ${status}`);
//     }

//     // Trigger driver notification if all orders in this slot are ready
//     if (status === 'ready') {
//         await triggerDriverNotificationIfAllReady(order.vendorId, order.deliveryDate, order.deliverySlot);
//     }

//     if (order.dispatch?.deliveryPartnerId) {
//         notifyDriverOfRouteUpdate(order.dispatch.deliveryPartnerId);
//     }

//     logger.info(`DMB order ${order.orderId} status → ${status} by vendor ${vendorId}`);
//     return order;
// };

// /**
//  * Batch: Vendor marks all orders for a slot as "ready"
//  */
// export const markAllOrdersReady = async (vendorId, { date, slot }) => {
//     const targetDate = toDateOnly(date ? new Date(date) : new Date());
//     const nextDay = new Date(targetDate);
//     nextDay.setUTCDate(nextDay.getUTCDate() + 1);

//     const filter = {
//         vendorId,
//         deliveryDate: { $gte: targetDate, $lt: nextDay },
//         status: { $in: ['scheduled', 'preparing'] }
//     };
//     if (slot) filter.deliverySlot = slot;

//     const orders = await DMBDailyOrder.find(filter);
//     if (orders.length === 0) {
//         return { count: 0, date: dateStr(targetDate), slot, message: 'No pending orders found' };
//     }

//     const io = getIO();
//     let count = 0;

//     for (const order of orders) {
//         order.status = 'ready';
//         order.readyAt = new Date();
//         await order.save();
//         count++;

//         // Notify each subscriber
//         if (io) {
//             io.to(`sub_${order.subscriptionId}`).emit('order_status_updated', {
//                 orderId: order.orderId,
//                 _id: order._id,
//                 status: 'ready',
//                 deliveryDate: order.deliveryDate,
//                 deliverySlot: order.deliverySlot,
//                 updatedAt: new Date().toISOString()
//             });
//         }

//         if (order.dispatch?.deliveryPartnerId) {
//             notifyDriverOfRouteUpdate(order.dispatch.deliveryPartnerId);
//         }
//     }

//     // Automatically trigger driver notification if all slot meals are ready
//     await triggerDriverNotificationIfAllReady(vendorId, targetDate, slot || 'lunch');

//     logger.info(`Vendor ${vendorId} marked ${count} orders as ready for ${dateStr(targetDate)} / ${slot}`);
//     return { count, date: dateStr(targetDate), slot };
// };

// // ─── Internal Formatter ────────────────────────────────────────────────────
// // Priority: m.name (vendor-set custom dishName) > mealPlanId.name (default plan name)
// const formatOrderCard = (order) => ({
//     _id: order._id,
//     orderId: order.orderId,
//     status: order.status,
//     deliveryDate: order.deliveryDate,
//     deliverySlot: order.deliverySlot,
//     vendor: {
//         name: order.vendorId?.restaurantName || '',
//         image: order.vendorId?.profileImage || null,
//         city: order.vendorId?.city || '',
//         location: order.vendorId?.location || null
//     },
//     meals: (order.meals || []).map(m => ({
//         // ✅ FIX: m.name (custom dishName from vendor) FIRST, then default plan name
//         name: m.name || m.mealPlanId?.name || 'Meal',
//         photo: m.customPhoto || m.mealPlanId?.photos?.[0] || null,
//         nutrition: m.customNutrition || m.mealPlanId?.nutrition || null,
//         description: m.customDescription || m.mealPlanId?.description || '',
//         quantity: m.quantity
//     })),
//     pricing: order.pricing,
//     subscriptionId: order.subscriptionId,
//     deliveryPin: order.deliveryPin || '',
//     deliveryAddress: order.deliveryAddress,
//     dispatch: order.dispatch ? {
//         deliveryPartner: order.dispatch.deliveryPartnerId ? {
//             _id: order.dispatch.deliveryPartnerId._id,
//             name: order.dispatch.deliveryPartnerId.name,
//             profilePhoto: order.dispatch.deliveryPartnerId.profilePhoto,
//             vehicleType: order.dispatch.deliveryPartnerId.vehicleType,
//             phone: order.dispatch.deliveryPartnerId.phone
//         } : null
//     } : null
// });





// cloud code
import { DMBDailyOrder } from './dmb.dailyOrder.model.js';
import { localToday, localParts, addDays as addLocalDays } from '../../../utils/platformTime.js';
import { applyCustomerOrderVisibility } from '../platform/visibility.js';
import { DMBSubscription } from './subscription.model.js';
import { DMBMealPlan } from '../mealplan/mealPlan.model.js';
import { CollectionBatch, setCollectionPin, readCollectionPin } from '../delivery/collectionBatch.model.js';
import { FoodRestaurant } from '../../food/restaurant/models/restaurant.model.js';
import { FoodDeliveryPartner } from '../../food/delivery/models/deliveryPartner.model.js';
import { getIO } from '../../../config/socket.js';
import { logger } from '../../../utils/logger.js';
import crypto from 'crypto';

/**
 * DMB Daily Orders Service
 * Handles creation and management of per-day delivery instances
 */

// ─── Helpers ──────────────────────────────────────────────────────────────────
const toDateOnly = (date) => {
    const d = new Date(date);
    d.setUTCHours(0, 0, 0, 0);
    return d;
};

const dateStr = (date) => new Date(date).toISOString().split('T')[0];

// ─── Helper: Fetch fresh dishName from DMBDailyMenu & update order if needed ──
const refreshMealNameFromDailyMenu = async (order) => {
    try {
        const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
        const dayStart = toDateOnly(new Date(order.deliveryDate));
        let updated = false;

        for (const m of order.meals) {
            const planId = m.mealPlanId?._id || m.mealPlanId;
            if (!planId) continue;
            try {
                let dailyMenuItem = await DMBDailyMenu.findOne({
                    vendorId: order.vendorId,
                    mealPlanId: planId,
                    date: dayStart,
                    slot: order.deliverySlot
                }).lean();
                if (dailyMenuItem?.dishName && m.name !== dailyMenuItem.dishName) {
                    m.name = dailyMenuItem.dishName;
                    updated = true;
                }
            } catch (e) { /* ignore */ }
        }

        if (updated) {
            await DMBDailyOrder.updateOne({ _id: order._id }, { $set: { meals: order.meals } });
        }
    } catch (e) {
        // silently ignore import errors
    }
    return order;
};

// ─── Helper: Fetch and attach custom daily menu details (photo, nutrition) ──
const attachDailyMenuDetails = async (orders) => {
    try {
        const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
        const ordersArray = Array.isArray(orders) ? orders : [orders];
        for (const order of ordersArray) {
            const dayStart = toDateOnly(new Date(order.deliveryDate));
            for (const m of (order.meals || [])) {
                const planId = m.mealPlanId?._id || m.mealPlanId;
                let dailyMenuItem = null;
                if (planId) {
                    dailyMenuItem = await DMBDailyMenu.findOne({
                        vendorId: order.vendorId?._id || order.vendorId,
                        mealPlanId: planId,
                        date: dayStart,
                        slot: order.deliverySlot
                    }).lean();
                }
                if (dailyMenuItem && dailyMenuItem.dishName) {
                    m.name = dailyMenuItem.dishName;
                    if (dailyMenuItem.photo) m.customPhoto = dailyMenuItem.photo;
                    if (dailyMenuItem.nutrition) m.customNutrition = dailyMenuItem.nutrition;
                    if (dailyMenuItem.description) m.customDescription = dailyMenuItem.description;
                } else if (!m.name) {
                    m.name = "No meal set";
                }
            }
        }
    } catch (e) {
        // silently ignore
    }
    return orders;
};


/**
 * Generate DMBDailyOrder records for all active subscriptions on a given date.
 * Delegates to orderGeneration.js (schedule-driven: end dates, custom days, per-day slots & addresses, Family Box,
 * Smart Rotation, fortnightly weeks and platform holidays are all respected).
 */
export const generateDailyOrdersForDate = async (targetDate = new Date()) => {
    const { generateForDate } = await import('./orderGeneration.js');
    const res = await generateForDate(targetDate);
    logger.info(`Daily orders for ${res.date}: created=${res.created} across ${res.subscriptions} subscriptions`);
    return { created: res.created, skipped: 0, date: res.date };
};

/**
 * Ensure the customer's upcoming orders exist for the calendar preview window (ACM-171, default 10 days).
 */
export const ensureOrdersForUser = async (userId) => {
    const { generateForUser } = await import('./orderGeneration.js');
    let days = 10;
    try {
        const { getControl } = await import('../platform/platformConfig.service.js');
        days = Number((await getControl('calendarPreviewDays')).days) || 10;
    } catch { /* default */ }
    return generateForUser(userId, { days });
};

/**
 * Get today's and tomorrow's meal info for a customer (HomeScreen card)
 */
export const getTodayAndTomorrowMeals = async (userId) => {
    await ensureOrdersForUser(userId);

    const today = localToday();
    const tomorrow = addLocalDays(today, 1);
    const dayAfterTomorrow = addLocalDays(today, 2);

    const orderDocs = await DMBDailyOrder.find({
        userId,
        deliveryDate: { $gte: today, $lt: dayAfterTomorrow },
        status: { $nin: ['failed'] }
    }).sort({ deliveryDate: 1 });

    for (const order of orderDocs) {
        let dirty = false;
        if (!order.deliveryPin) {
            order.deliveryPin = String(Math.floor(1000 + Math.random() * 9000));
            dirty = true;
        }
        await refreshMealNameFromDailyMenu(order);
        if (dirty) {
            await order.save().catch(err => logger.error(`Error saving generated deliveryPin: ${err.message}`));
        }
    }

    const orders = await DMBDailyOrder.find({
        userId,
        deliveryDate: { $gte: today, $lt: dayAfterTomorrow },
        status: { $nin: ['failed'] }
    })
        .populate('vendorId', 'restaurantName profileImage city location')
        .populate('dispatch.deliveryPartnerId', 'name profilePhoto vehicleType phone')
        .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
        .populate('subscriptionId', 'source companyName')
        .lean();

    const slotPriority = await getSlotPriorityMap();
    orders.sort((a, b) => {
        const dateA = new Date(a.deliveryDate).getTime();
        const dateB = new Date(b.deliveryDate).getTime();
        if (dateA !== dateB) return dateA - dateB;
        const priorityA = slotPriority[a.deliverySlot] || 99;
        const priorityB = slotPriority[b.deliverySlot] || 99;
        return priorityA - priorityB;
    });

    await attachDailyMenuDetails(orders);

    const todayOrders = orders.filter(o =>
        new Date(o.deliveryDate).getTime() === today.getTime()
    );
    const tomorrowOrders = orders.filter(o =>
        new Date(o.deliveryDate).getTime() === tomorrow.getTime()
    );

    const vis = await customerVisibility(userId);
    const card = (o) => applyCustomerOrderVisibility(formatOrderCard(o), vis);
    return {
        today: todayOrders.length > 0 ? card(todayOrders.find(o => !['delivered', 'skipped', 'failed'].includes(o.status)) || todayOrders[todayOrders.length - 1]) : null,
        tomorrow: tomorrowOrders.length > 0 ? card(tomorrowOrders.find(o => !['delivered', 'skipped', 'failed'].includes(o.status)) || tomorrowOrders[0]) : null
    };
};

/**
 * Get upcoming + past orders for a customer (OrdersScreen)
 */
export const getCustomerOrders = async (userId, { type = 'upcoming', date, page, limit } = {}) => {
    await ensureOrdersForUser(userId);

    const today = localToday();

    const filter = { userId };

    if (date) {
        const targetDate = toDateOnly(new Date(date));
        const nextDay = new Date(targetDate);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);

        filter.deliveryDate = { $gte: targetDate, $lt: nextDay };
        // We do not filter by status or 'type' logic here, return all for the requested date.
    } else {
        if (type === 'upcoming') {
            filter.deliveryDate = { $gte: today };
            filter.status = { $nin: ['delivered', 'failed'] };
        } else {
            filter.$or = [
                { deliveryDate: { $lt: today } },
                { status: { $in: ['delivered', 'failed'] } }
            ];
        }
    }

    if (!date && type === 'upcoming') {
        const orderDocs = await DMBDailyOrder.find(filter)
            .sort({ deliveryDate: 1 });
        for (const order of orderDocs) {
            let dirty = false;
            if (!order.deliveryPin) {
                order.deliveryPin = String(Math.floor(1000 + Math.random() * 9000));
                dirty = true;
            }
            await refreshMealNameFromDailyMenu(order);
            if (dirty) {
                await order.save().catch(err => logger.error(`Error saving generated deliveryPin: ${err.message}`));
            }
        }
    } else if (date) {
        const orderDocs = await DMBDailyOrder.find(filter);
        for (const order of orderDocs) {
            let dirty = false;
            if (!order.deliveryPin && order.status !== 'delivered' && order.status !== 'failed' && order.status !== 'skipped') {
                order.deliveryPin = String(Math.floor(1000 + Math.random() * 9000));
                dirty = true;
            }
            await refreshMealNameFromDailyMenu(order);
            if (dirty) {
                await order.save().catch(err => logger.error(`Error saving generated deliveryPin: ${err.message}`));
            }
        }
    }

    let queryObj = DMBDailyOrder.find(filter)
        .populate('vendorId', 'restaurantName profileImage city location')
        .populate('dispatch.deliveryPartnerId', 'name profilePhoto vehicleType phone')
        .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
        .populate('subscriptionId', 'deliveryDays source companyName')
        .sort(type === 'upcoming' ? { deliveryDate: 1 } : { deliveryDate: -1 });

    let totalOrders = 0;
    let totalPages = 1;
    let currentPage = 1;

    if (!date && page && limit) {
        currentPage = parseInt(page, 10) || 1;
        const pageLimit = parseInt(limit, 10) || 9;
        const skip = (currentPage - 1) * pageLimit;

        totalOrders = await DMBDailyOrder.countDocuments(filter);
        totalPages = Math.ceil(totalOrders / pageLimit);

        queryObj = queryObj.skip(skip).limit(pageLimit);
    } else if (!date) {
        queryObj = queryObj.limit(50);
    }

    const orders = await queryObj.lean();

    await attachDailyMenuDetails(orders);

    const mappedOrders = orders.map(order => {
        let status = order.status;
        const deliveryDateOnly = toDateOnly(order.deliveryDate);
        if (deliveryDateOnly < today) {
            if (status !== 'delivered' && status !== 'skipped' && status !== 'failed') {
                status = 'failed';
            }
        }
        return { ...order, status };
    });
    const vis = await customerVisibility(userId);
    const formattedOrders = mappedOrders.map((o) => applyCustomerOrderVisibility(formatOrderCard(o), vis));

    if (!date && page && limit) {
        return {
            orders: formattedOrders,
            pagination: {
                currentPage,
                totalPages,
                totalOrders
            }
        };
    }

    return formattedOrders;
};

/**
 * Get vendor's daily orders (Vendor OrdersManager)
 */
/** The day's dish of an order line, or null when the menu had none ("No meal set" is stored by order generation). */
const dishOf = (m) => (m?.name && m.name !== 'No meal set' ? m.name : null);

export const getVendorDailyOrders = async (vendorId, { date, slot } = {}) => {
    const targetDate = date ? toDateOnly(new Date(date)) : localToday();
    const nextDay = new Date(targetDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const filter = {
        vendorId,
        deliveryDate: { $gte: targetDate, $lt: nextDay }
    };
    if (slot) filter.deliverySlot = slot;

    // What the kitchen may see about each customer (ACM-136/137/138): by default a short name ("Anna K."), no phone.
    const { visibilityFor, vendorCustomerView } = await import('../platform/visibility.js');
    const vendorDoc = await FoodRestaurant.findById(vendorId).select('zoneId').lean();
    const vis = await visibilityFor('vendor', { zoneId: vendorDoc?.zoneId });

    const orders = await DMBDailyOrder.find(filter)
        .populate('userId', 'name phone')
        .populate('meals.mealPlanId', 'name photos pricePerDay nutrition')
        .populate('subscriptionId', 'source companyName')
        .sort({ deliverySlot: 1, createdAt: 1 })
        .lean();

    await attachDailyMenuDetails(orders);

    return orders.map(o => ({
        _id: o._id,
        orderId: o.orderId,
        orderType: o.orderType || (o.subscriptionId ? 'subscription' : 'one_time'),
        status: o.status,
        deliverySlot: o.deliverySlot,
        deliveryDate: o.deliveryDate,
        customer: vendorCustomerView({ name: o.userId?.name, phone: o.userId?.phone }, undefined, vis),
        // Company-paid (office) meal: the kitchen sees which company it goes to.
        office: o.subscriptionId?.source === 'office' ? { companyName: o.subscriptionId.companyName || '' } : null,
        // Only whether a rider holds this order (the vendor's Resend button hides once one does).
        dispatch: o.dispatch?.deliveryPartnerId ? { deliveryPartner: { _id: o.dispatch.deliveryPartnerId } } : null,
        meals: o.meals.map(m => ({
            // null = the vendor has not set this day's dish in the menu calendar (the app says so instead of a fake name).
            name: dishOf(m),
            dishSet: Boolean(dishOf(m)),
            mealPlanName: m.mealPlanId?.name || null,
            quantity: m.quantity,
            photo: m.customPhoto || m.mealPlanId?.photos?.[0] || null,
            nutrition: m.customNutrition || m.mealPlanId?.nutrition || null,
            description: m.customDescription || m.mealPlanId?.description || ''
        })),
        pricing: o.pricing,
        deliveryAddress: vis.visVendorCustomerAddress ? o.deliveryAddress : null,
        collectionPin: o.collectionPin,
        specialInstructions: o.specialInstructions || '',
        specialInstructionsAllergen: Boolean(o.specialInstructionsAllergen),
        specialInstructionsAckAt: o.specialInstructionsAckAt || null
    }));
};

// ─── Prep Window Validation Helpers ─────────────────────────────────────────
// Converts "HH:MM" string to minutes-since-midnight
const hhmmToMinutes = (str) => {
    if (!str) return null;
    const [h, m] = str.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

/**
 * Checks whether the current server time falls inside the admin-configured
 * prep window for the given slot.  Returns { allowed: bool, message: string }.
 */
export const checkAdminTimingWindow = async (slot) => {
    try {
        const { getVendorTimingSettings } = await import('../../food/admin/services/admin.service.js');
        const timing = await getVendorTimingSettings();

        // ── Developer / QA Testing Override ──
        if (timing?.bypassPrepTimingRestrictions === true) {
            return { allowed: true };
        }

        const slotCfg = timing[slot];

        // A slot the settings do not know (deleted or never created) is refused: nothing can be prepared for it.
        if (!slotCfg) return { allowed: false, message: 'This delivery slot no longer exists, so it cannot be prepared.' };
        if (slotCfg.isEnabled === false) return { allowed: true }; // slot timing disabled → no restriction

        const now = new Date();
        const nowLocal = localParts(now); // slot windows are wall-clock times in the platform's time zone
        const curMinutes = nowLocal.hour * 60 + nowLocal.minute;
        const start = hhmmToMinutes(slotCfg.startTime);
        const end = hhmmToMinutes(slotCfg.endTime);

        if (start === null || end === null) return { allowed: false, message: 'The preparation window of this slot is not set up correctly. Please tell the admin.' };

        if (curMinutes >= start && curMinutes <= end) {
            return { allowed: true };
        }

        // Format human-friendly window
        const fmt = (mins) => {
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            const ampm = h < 12 ? 'AM' : 'PM';
            const h12 = h % 12 || 12;
            return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
        };
        const slotLabel = slot.charAt(0).toUpperCase() + slot.slice(1);
        return {
            allowed: false,
            message: `⏰ ${slotLabel} preparation is only allowed between ${fmt(start)} and ${fmt(end)}. Current time is outside this window.`
        };
    } catch (err) {
        // Not being able to read the rules never means "allowed": the action stops and the cause is logged.
        logger.error(`[TIMING] Failed to fetch vendor timing settings: ${err.message}`);
        throw new Error('The preparation timing rules could not be loaded. Please try again in a moment.');
    }
};

const getLocalDateString = (date) => {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/** Tells the admin a ready pickup has nobody who can take it (no zone on the vendor, or no online driver in the zone). */
const alertNoDriverForPickup = async ({ vendor, batch, slot, reason }) => {
    try {
        const p = await import('../platform/platformConfig.service.js');
        const cityId = vendor?.zoneId ? await p.cityIdForZone(vendor.zoneId) : null;
        await p.raiseAdminAlert({
            type: 'pickup_no_driver', severity: 'critical', cityId,
            title: `No driver for pickup: ${vendor?.restaurantName || 'vendor'} (${slot})`,
            message: `${batch.boxCount} box(es) at ${vendor?.restaurantName || 'a vendor'} for the ${slot} slot are ready but ${reason}. Assign a driver.`,
            entityType: 'CollectionBatch', entityId: batch._id, link: '/admin/food/delivery-partners/assignments',
            dedupeKey: `pickup_no_driver:${batch._id}`
        });
    } catch (err) {
        logger.warn(`[DRIVER-NOTIFY] could not raise the no-driver alert: ${err.message}`);
    }
};

/**
 * Everything of a vendor's slot is ready: place the units on the drivers who accepted the vendor's zone and slot, then give
 * each of those drivers their own pre-assigned pickup (with its PIN) and tell them. Units nobody can take wait in an
 * unassigned batch and the admin is alerted; they are released automatically once a driver accepts the cell.
 * `reminder` re-notifies drivers whose pickup already exists (the vendor's "resend" button).
 */
export const triggerDriverNotificationIfAllReady = async (vendorId, date, slot, { reminder = false } = {}) => {
    const targetDate = toDateOnly(date);
    const nextDay = new Date(targetDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const summary = { drivers: [], batches: 0, unassigned: 0, reason: '' };

    const allOrdersInSlot = await DMBDailyOrder.find({
        vendorId, deliveryDate: { $gte: targetDate, $lt: nextDay }, deliverySlot: slot
    }).populate('userId', 'name phone');
    // A pantry shop's paid bags for the same date and slot travel on the same pickup (one box each).
    const { pantryUnitsFor } = await import('../delivery/pantryPickup.service.js');
    const pantryUnits = await pantryUnitsFor({ vendorId, date: targetDate, slot });
    if (allOrdersInSlot.length === 0 && pantryUnits.length === 0) {
        logger.info(`[DRIVER-NOTIFY] No orders for vendor ${vendorId} slot ${slot} on ${dateStr(targetDate)}`);
        return summary;
    }

    const pendingOrders = [
        ...allOrdersInSlot.filter(o => ['scheduled', 'preparing'].includes(o.status)),
        ...pantryUnits.filter(u => ['scheduled', 'preparing'].includes(u.delivery.status))
    ];
    if (pendingOrders.length > 0) {
        logger.info(`[DRIVER-NOTIFY] ${pendingOrders.length} orders still pending for vendor ${vendorId} slot ${slot} — skipping dispatch`);
        return summary;
    }

    const readyMeals = allOrdersInSlot.filter(o => o.status === 'ready');
    const readyPantry = pantryUnits.filter(u => u.delivery.status === 'ready');
    if (readyMeals.length + readyPantry.length === 0) {
        logger.info(`[DRIVER-NOTIFY] No ready orders for vendor ${vendorId} slot ${slot} — all may be skipped`);
        return summary;
    }

    try {
        const vendor = await FoodRestaurant.findById(vendorId)
            .select('restaurantName location zoneId serviceZone city phone addressLine1');
        const zoneId = vendor?.zoneId || vendor?.serviceZone;
        const { shiftKeyOf } = await import('../delivery/driverAssignment.service.js');
        const { splitCell } = await import('../delivery/cellPlanner.service.js');
        const { DeliverySlot } = await import('../deliverySlot/deliverySlot.model.js');
        const slotDef = await DeliverySlot.findOne({ key: String(slot).toLowerCase() }).select('key linkedShiftKey').lean();

        // 1. Place unplaced units on the accepted drivers of the zone and slot (idempotent; admin moves are kept). Items for a
        // customer in ANOTHER zone are placed (and given their hub transfer) by that customer's zone.
        const slotShiftKey = slotDef ? shiftKeyOf(slotDef) : String(slot);
        if (zoneId) await splitCell({ zoneId, date: targetDate, slotKey: slotShiftKey });
        for (const destZone of new Set([...readyMeals.map((o) => String(o.zoneId || '')), ...readyPantry.map((u) => String(u.order.zoneId || ''))].filter((z) => z && z !== String(zoneId)))) {
            await splitCell({ zoneId: destZone, date: targetDate, slotKey: slotShiftKey });
        }

        // 2. Group what is ready by its driver. Re-read: the split above wrote dispatch.deliveryPartnerId.
        const freshMeals = await DMBDailyOrder.find({ _id: { $in: readyMeals.map((o) => o._id) } }).select('_id dispatch');
        const driverOfMeal = new Map(freshMeals.map((o) => [String(o._id), o.dispatch?.deliveryPartnerId ? String(o.dispatch.deliveryPartnerId) : null]));
        const { PantryOrder } = await import('../../food/restaurant/models/pantryOrder.model.js');
        const bagDrivers = new Map();
        const bagOrders = await PantryOrder.find({ 'dailyDeliveries._id': { $in: readyPantry.map((u) => u.delivery._id) } }).select('dailyDeliveries._id dailyDeliveries.driverId').lean();
        for (const po of bagOrders) for (const dd of po.dailyDeliveries) bagDrivers.set(String(dd._id), dd.driverId ? String(dd.driverId) : null);

        // A hub item is collected by the source driver of its transfer; the zone driver only meets it again at the hub.
        const { transfersByUnit } = await import('../delivery/hub.service.js');
        const hubTransfers = await transfersByUnit([...readyMeals.map((o) => String(o._id)), ...readyPantry.map((u) => String(u.delivery._id))]);
        const groups = new Map(); // driverId | '' -> { ids, meals, bags }
        const put = (driverId, id, kind, item) => {
            const g = groups.get(driverId) || { ids: [], meals: [], bags: [] };
            g.ids.push(id); g[kind].push(item);
            groups.set(driverId, g);
        };
        for (const o of readyMeals) {
            const t = hubTransfers.get(String(o._id));
            put(t ? String(t.sourceDriverId || '') : (driverOfMeal.get(String(o._id)) || ''), o._id, 'meals', o);
        }
        for (const u of readyPantry) {
            const t = hubTransfers.get(String(u.delivery._id));
            put(t ? String(t.sourceDriverId || '') : (bagDrivers.get(String(u.delivery._id)) || ''), u.delivery._id, 'bags', u);
        }

        const { visibilityFor, driverCustomerView } = await import('../platform/visibility.js');
        const driverVis = await visibilityFor('driver', { zoneId });
        const { notify } = await import('../notifications/notify.js');
        const { msg } = await import('../../i18n/i18n.service.js');
        const io = getIO();

        // 3. One pre-assigned pickup per driver.
        for (const [driverId, g] of groups) {
            if (!driverId) continue;
            let batch = await CollectionBatch.findOne({
                vendorId, deliveryDate: targetDate, deliverySlot: slot, driverId, status: { $in: ['driver_assigned', 'driver_en_route'] }
            });
            let isNew = false;
            if (!batch) {
                const pin = String(Math.floor(1000 + crypto.randomInt(9000))).padStart(4, '0');
                batch = new CollectionBatch({
                    vendorId, deliveryDate: targetDate, deliverySlot: slot, driverId, status: 'driver_assigned', assignedAt: new Date(),
                    boxCount: g.ids.length, orderIds: g.ids
                });
                setCollectionPin(batch, pin);
                await batch.save();
                isNew = true;
            } else {
                const before = batch.orderIds.length;
                batch.orderIds = [...new Set([...batch.orderIds.map(String), ...g.ids.map(String)])];
                batch.boxCount = batch.orderIds.length;
                await batch.save();
                isNew = batch.orderIds.length !== before;
            }
            summary.drivers.push(driverId);
            summary.batches += 1;

            const driver = await FoodDeliveryPartner.findById(driverId).select('name phone vehicleNumber profilePhoto');
            const batchPayload = {
                batchId: batch.batchId,
                driver: driver ? { _id: driver._id, name: driver.name, phone: driver.phone, vehicleNumber: driver.vehicleNumber, profilePhoto: driver.profilePhoto } : null,
                driverName: driver?.name, driverPhone: driver?.phone, driverPhoto: driver?.profilePhoto, driverVehicle: driver?.vehicleNumber,
                otp: readCollectionPin(batch), boxCount: batch.boxCount, totalOrders: batch.boxCount, slot, status: 'driver_assigned'
            };
            io?.to(`vendor_${vendorId}`).emit('batch_accepted', batchPayload);
            io?.to(`restaurant:${String(vendorId)}`).emit('batch_accepted', batchPayload);
            notifyDriverOfRouteUpdate(driverId);

            if (isNew || reminder) {
                await notify({
                    to: 'driver', id: driverId, event: 'pickup_assigned',
                    title: msg('Pickup ready'),
                    body: msg('{{count}} boxes to collect from {{vendor}} ({{slot}}). Open your route.', { count: batch.boxCount, vendor: vendor?.restaurantName || '', slot }),
                    link: `/food/delivery?batch=${encodeURIComponent(batch.batchId)}`, data: { batchId: batch.batchId, screen: 'pickup_detail' }
                });
            }
            logger.info(`[DRIVER-NOTIFY] Batch ${batch.batchId}: ${batch.boxCount} box(es) for driver ${driverId} from vendor ${vendorId} (${slot})`);
        }

        // 4. Units nobody can take: one unassigned batch + an admin alert. Released automatically when a driver accepts.
        const orphan = groups.get('');
        let pending = await CollectionBatch.findOne({ vendorId, deliveryDate: targetDate, deliverySlot: slot, driverId: null, status: 'pending' });
        if (orphan?.ids.length) {
            summary.unassigned = orphan.ids.length;
            if (!pending) {
                const pin = String(Math.floor(1000 + crypto.randomInt(9000))).padStart(4, '0');
                pending = new CollectionBatch({ vendorId, deliveryDate: targetDate, deliverySlot: slot, boxCount: orphan.ids.length, orderIds: orphan.ids, status: 'pending' });
                setCollectionPin(pending, pin);
                await pending.save();
            } else {
                pending.boxCount = orphan.ids.length; pending.orderIds = orphan.ids;
                await pending.save();
            }
            const { driversForPickup } = await import('../delivery/driverAssignment.service.js');
            summary.reason = (await driversForPickup({ vendor, date: targetDate, slotKey: slot })).reason || 'the orders could not be placed on a driver';
            logger.warn(`[DRIVER-NOTIFY] Pickup ${pending.batchId} not assigned: ${summary.reason}`);
            await alertNoDriverForPickup({ vendor, batch: pending, slot, reason: summary.reason });
        } else if (pending) {
            await pending.deleteOne();
        }
    } catch (err) {
        logger.error(`[DRIVER-NOTIFY] Error in triggerDriverNotificationIfAllReady: ${err.message}`, err);
    }
    return summary;
};

export const notifyDriverOfRouteUpdate = (driverId) => {
    try {
        const io = getIO();
        if (io && driverId) {
            io.to(`delivery:${driverId.toString()}`).emit('order_status_update', {
                timestamp: Date.now(),
                message: 'Route updated'
            });
            logger.info(`Socket emitted order_status_update to driver ${driverId}`);
        }
    } catch (err) {
        logger.warn(`Failed to notify driver of route update: ${err.message}`);
    }
};

/**
 * Vendor updates order status → broadcasts via Socket.IO to customer
 */
/**
 * Food is prepared and handed to drivers on its delivery day only. The admin testing override lifts the time-of-day
 * windows, never the day: otherwise tomorrow's orders would be cooked, collected and delivered today.
 */
const assertDeliveryDayIsToday = (deliveryDate) => {
    if (dateStr(toDateOnly(deliveryDate)) !== dateStr(localToday())) {
        throw new Error(`This order is for ${dateStr(toDateOnly(deliveryDate))}. It can only be prepared and handed over on its delivery day.`);
    }
};

export const updateDailyOrderStatus = async (orderId, status, vendorId) => {
    const validTransitions = {
        scheduled: ['preparing', 'skipped'],
        preparing: ['ready'],
        ready: ['out_for_delivery'],
        out_for_delivery: ['delivered'],
        delivered: [],
        skipped: [],
        failed: []
    };

    const order = await DMBDailyOrder.findOne({ _id: orderId, vendorId });
    if (!order) throw new Error('Order not found or not authorized');

    const allowed = validTransitions[order.status] || [];
    if (!allowed.includes(status)) {
        throw new Error(`Cannot transition from ${order.status} to ${status}`);
    }

    // Amendment 1 #7: a customer's note to the kitchen must be acknowledged before the order is prepared.
    if ((status === 'preparing' || status === 'ready') && order.specialInstructions && !order.specialInstructionsAckAt) {
        throw new Error("Acknowledge the customer's special instructions before preparing this order");
    }

    // ─── Enforce admin-configured timing window ───────────────────────────────
    if (status === 'preparing' || status === 'ready') {
        assertDeliveryDayIsToday(order.deliveryDate);
        const timingCheck = await checkAdminTimingWindow(order.deliverySlot);
        if (!timingCheck.allowed) {
            throw new Error(timingCheck.message);
        }
    }

    if (status === 'preparing') order.preparingAt = new Date();
    if (status === 'ready') order.readyAt = new Date();
    if (status === 'out_for_delivery') order.pickedUpAt = new Date();
    if (status === 'delivered') order.deliveredAt = new Date();

    order.status = status;
    await order.save();

    const io = getIO();
    if (io) {
        const roomName = `sub_${order.subscriptionId}`;
        io.to(roomName).emit('order_status_updated', {
            orderId: order.orderId,
            _id: order._id,
            status: order.status,
            deliveryDate: order.deliveryDate,
            deliverySlot: order.deliverySlot,
            updatedAt: new Date().toISOString()
        });
        logger.info(`Socket emitted order_status_updated to room ${roomName}: ${status}`);

        // ─── NEW: Broadcast vendor preparation status to all drivers in zone ──
        if (status === 'preparing' || status === 'ready') {
            try {
                const vendor = await FoodRestaurant.findById(order.vendorId).select('zoneId city').lean();
                const zoneId = vendor?.zoneId ? String(vendor.zoneId) : null;
                const city = vendor?.city || '';
                const zoneRoom = zoneId ? `delivery_zone:${zoneId}` : (city ? `delivery_zone:${city.toLowerCase()}` : null);
                if (zoneRoom) {
                    io.to(zoneRoom).emit('vendor_order_status_changed', {
                        vendorId: String(order.vendorId),
                        slot: order.deliverySlot,
                        vendorStatus: status,
                        deliveryDate: order.deliveryDate
                    });
                    logger.info(`Socket emitted vendor_order_status_changed to ${zoneRoom}: ${status}`);
                }
            } catch (zoneErr) {
                logger.warn(`Failed to emit vendor_order_status_changed: ${zoneErr.message}`);
            }
        }
    }

    if (status === 'ready') {
        await triggerDriverNotificationIfAllReady(order.vendorId, order.deliveryDate, order.deliverySlot);
    }

    if (order.dispatch?.deliveryPartnerId) {
        notifyDriverOfRouteUpdate(order.dispatch.deliveryPartnerId);
    }

    logger.info(`DMB order ${order.orderId} status → ${status} by vendor ${vendorId}`);
    return order;
};


/**
 * Batch: Vendor marks all orders for a slot as "ready"
 */
export const markAllOrdersReady = async (vendorId, { date, slot }) => {
    const targetDate = toDateOnly(date ? new Date(date) : localToday());
    assertDeliveryDayIsToday(targetDate);
    const nextDay = new Date(targetDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const filter = {
        vendorId,
        deliveryDate: { $gte: targetDate, $lt: nextDay },
        status: { $in: ['scheduled', 'preparing'] }
    };
    if (slot) filter.deliverySlot = slot;

    const orders = await DMBDailyOrder.find(filter);
    const unacknowledged = orders.filter((o) => o.specialInstructions && !o.specialInstructionsAckAt);
    if (unacknowledged.length) {
        throw new Error(`${unacknowledged.length} order(s) have customer special instructions you have not acknowledged yet. Open them and tap "Acknowledged" first.`);
    }
    if (orders.length === 0) {
        // Orders may already be in 'ready' status from a previous call.
        // Still trigger batch creation in case the OTP/batch was never generated.
        if (slot) {
            await triggerDriverNotificationIfAllReady(vendorId, targetDate, slot);
        }
        return { count: 0, date: dateStr(targetDate), slot, message: 'No pending orders found (may already be ready)' };
    }


    const io = getIO();
    const readyAt = new Date();
    const orderIds = orders.map((o) => o._id);
    await DMBDailyOrder.updateMany(
        { _id: { $in: orderIds } },
        { $set: { status: 'ready', readyAt } }
    );
    const count = orders.length;

    for (const order of orders) {
        if (io) {
            io.to(`sub_${order.subscriptionId}`).emit('order_status_updated', {
                orderId: order.orderId,
                _id: order._id,
                status: 'ready',
                deliveryDate: order.deliveryDate,
                deliverySlot: order.deliverySlot,
                updatedAt: readyAt.toISOString()
            });
        }

        if (order.dispatch?.deliveryPartnerId) {
            notifyDriverOfRouteUpdate(order.dispatch.deliveryPartnerId);
        }
    }

    // With no slot filter every slot was marked ready, so each one needs its own batch check.
    for (const readySlot of slot ? [slot] : [...new Set(orders.map((o) => o.deliverySlot))]) {
        await triggerDriverNotificationIfAllReady(vendorId, targetDate, readySlot);
    }

    // ─── NEW: Broadcast "ready" status to all drivers in this vendor's zone ──
    if (io && count > 0) {
        try {
            const vendor = await FoodRestaurant.findById(vendorId).select('zoneId city').lean();
            const zoneId = vendor?.zoneId ? String(vendor.zoneId) : null;
            const city = vendor?.city || '';
            const zoneRoom = zoneId ? `delivery_zone:${zoneId}` : (city ? `delivery_zone:${city.toLowerCase()}` : null);
            if (zoneRoom) {
                io.to(zoneRoom).emit('vendor_order_status_changed', {
                    vendorId: String(vendorId),
                    slot: slot || 'unknown',
                    vendorStatus: 'ready',
                    deliveryDate: targetDate
                });
                logger.info(`markAllOrdersReady: emitted vendor_order_status_changed to ${zoneRoom}`);
            }
        } catch (zoneErr) {
            logger.warn(`markAllOrdersReady zone emit failed: ${zoneErr.message}`);
        }
    }

    logger.info(`Vendor ${vendorId} marked ${count} orders as ready for ${dateStr(targetDate)} / ${slot}`);
    return { count, date: dateStr(targetDate), slot };
};


// ─── Internal Formatter ────────────────────────────────────────────────────
/** Visibility switches (Gap O) for a customer, resolved for the zone of their latest subscription. */
const customerVisibility = async (userId) => {
    const { visibilityFor } = await import('../platform/visibility.js');
    const sub = await DMBSubscription.findOne({ userId }).sort({ createdAt: -1 }).select('zoneId').lean();
    return visibilityFor('customer', { zoneId: sub?.zoneId });
};

const formatOrderCard = (order) => ({
    _id: order._id,
    orderId: order.orderId,
    orderType: order.orderType || 'subscription',
    isFamilyBox: Boolean(order.isFamilyBox),
    setCount: order.setCount || 1,
    hasColdMeal: Boolean(order.hasColdMeal),
    addressOverridden: Boolean(order.addressOverridden),
    ratings: order.ratings || null,
    ratedAt: order.ratedAt || null,
    deliveredAt: order.deliveredAt || null,
    // A reply hidden by an admin is not shown to the customer (Gap T).
    vendorResponse: order.vendorResponse?.createdAt && !order.vendorResponse.hidden
        ? { text: order.vendorResponse.text, createdAt: order.vendorResponse.createdAt, editedAt: order.vendorResponse.editedAt }
        : null,
    failure: order.failure?.reportedAt ? { reason: order.failure.reason, reportedAt: order.failure.reportedAt } : null,
    vendorId: order.vendorId?._id || order.vendorId || null,
    status: order.status,
    deliveryDate: order.deliveryDate,
    deliverySlot: order.deliverySlot,
    vendor: {
        name: order.vendorId?.restaurantName || '',
        image: order.vendorId?.profileImage || null,
        city: order.vendorId?.city || '',
        location: order.vendorId?.location || null
    },
    meals: (order.meals || []).map(m => ({
        mealPlanId: m.mealPlanId?._id || m.mealPlanId || null,
        name: m.name || 'No meal set',
        mealPlanName: m.mealPlanId?.name || null,
        photo: m.customPhoto || m.mealPlanId?.photos?.[0] || null,
        nutrition: m.customNutrition || m.mealPlanId?.nutrition || null,
        description: m.customDescription || m.mealPlanId?.description || '',
        quantity: m.quantity,
        memberLabel: m.memberLabel || '',
        temperatureType: m.temperatureType || null
    })),
    pricing: order.pricing,
    /**
     * Cash on delivery ("Pay at door"): amountDue is what to hand the driver (incl. the one-time platform fee on the first
     * delivery). The final price to pay is never hidden by the visibility controls (EU law).
     */
    payment: order.paymentMode === 'cod'
        ? { mode: 'cod', amountDue: Math.round((order.cod?.amountDue || 0) * 100) / 100, platformFee: order.cod?.platformFee || 0, collected: Boolean(order.cod?.collected), currency: order.pricing?.currency || platformCurrencySync() }
        : { mode: 'prepaid' },
    subscriptionId: order.subscriptionId?._id || order.subscriptionId,
    /** Set when the employee's company paid for this meal (skipping it credits nothing to the employee's wallet). */
    paidBy: order.subscriptionId?.source === 'office' ? { companyName: order.subscriptionId.companyName || '' } : null,
    deliveryPin: order.deliveryPin || '',
    deliveryAddress: order.deliveryAddress,
    isRated: order.isRated || false,
    deliveryRating: order.deliveryRating || null,
    ratingFeedback: order.ratingFeedback || '',
    driverTip: order.driverTip || 0,
    dispatch: order.dispatch ? {
        deliveryPartner: order.dispatch.deliveryPartnerId ? {
            _id: order.dispatch.deliveryPartnerId._id,
            name: order.dispatch.deliveryPartnerId.name,
            profilePhoto: order.dispatch.deliveryPartnerId.profilePhoto,
            vehicleType: order.dispatch.deliveryPartnerId.vehicleType,
            phone: order.dispatch.deliveryPartnerId.phone
        } : null
    } : null
});

export async function notifyVendorsOfDriverUpdate(driver) {
    if (!driver || !driver.zoneIds || driver.zoneIds.length === 0) return;

    try {
        const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
        const { CollectionBatch, readCollectionPin } = await import('../delivery/collectionBatch.model.js');
        const { getIO } = await import('../../../config/socket.js');
        const io = getIO();
        if (!io) return;

        // Find all vendors in the driver's zones
        const vendors = await FoodRestaurant.find({
            $or: [
                { zoneId: { $in: driver.zoneIds } },
                { serviceZone: { $in: driver.zoneIds } }
            ]
        }).select('_id');

        for (const vendor of vendors) {
            const vendorId = vendor._id.toString();

            // Check for any active/pending batch for this vendor today
            const today = new Date();
            today.setUTCHours(0, 0, 0, 0);
            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);

            const batch = await CollectionBatch.findOne({
                vendorId: vendor._id,
                deliveryDate: { $gte: today, $lt: tomorrow },
                status: { $in: ['pending', 'driver_assigned', 'driver_en_route'] }
            });

            // Emit batch_accepted event so vendor dashboard reflects the driver change in real-time
            io.to(`vendor_${vendorId}`).emit('batch_accepted', {
                batchId: batch ? batch.batchId : null,
                driver: {
                    _id: driver._id,
                    name: driver.name,
                    phone: driver.phone,
                    vehicleNumber: driver.vehicleNumber,
                    profilePhoto: driver.profilePhoto
                },
                otp: batch ? readCollectionPin(batch) : null,
                boxCount: batch ? batch.boxCount : 0,
                slot: batch ? batch.deliverySlot : null
            });
            logger.info(`[REALTIME-DRIVER-ASSIGN] Notified vendor_${vendorId} of driver ${driver.name} zone assignment`);
        }
    } catch (err) {
        logger.error(`[REALTIME-DRIVER-ASSIGN] Error notifying vendors of driver update: ${err.message}`);
    }
}
/** Vendor acknowledges the customer's note (logged with time and vendor id for the complaint audit trail). */
export const acknowledgeSpecialInstructions = async (vendorId, orderId) => {
    const order = await DMBDailyOrder.findOne({ _id: orderId, vendorId });
    if (!order) throw new Error('Order not found or not authorized');
    if (!order.specialInstructions) return order;
    if (!order.specialInstructionsAckAt) {
        order.specialInstructionsAckAt = new Date();
        order.specialInstructionsAckBy = vendorId;
        await order.save();
    }
    return order;
};
