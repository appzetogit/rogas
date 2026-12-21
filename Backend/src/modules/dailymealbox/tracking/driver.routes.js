import express from 'express';
import { authMiddleware } from '../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../core/roles/role.middleware.js';
import { markVendorReady, verifyCollectionPin, verifyDeliveryPin } from '../delivery/collectionPin.service.js';
import { handleDriverLocationUpdate, driverGoOnline, driverGoOffline } from '../tracking/tracking.service.js';
import { getIO } from '../../../config/socket.js';
import { logger } from '../../../utils/logger.js';
import { FoodDeliveryPartner } from '../../food/delivery/models/deliveryPartner.model.js';
import { FoodOrder } from '../../food/orders/models/order.model.js';
import { CollectionBatch } from '../delivery/collectionBatch.model.js';
import { DMBDailyOrder } from '../subscription/dmb.dailyOrder.model.js';
import { PantryOrder } from '../../food/restaurant/models/pantryOrder.model.js';
import { notifyDriverOfRouteUpdate } from '../subscription/dmb.dailyOrder.service.js';
import { listShiftsForDriver, confirmShift } from '../../food/delivery/services/attendance.service.js';
import crypto from 'crypto';
import { assignPantryDriver, markPantryCollected, findPantryDelivery } from '../delivery/pantryPickup.service.js';
import { localToday, localParts, addDays } from '../../../utils/platformTime.js';
import { PICKUP_REASONS, PickupProblemError, reportPickupProblem, openBlockingIssue } from './pickupProblem.service.js';

const router = express.Router();

/** Meal boxes in one order: every meal counts by its quantity (2 meals = 2 boxes); a pantry bag counts as one. */
/** Pantry items in one bag (the driver app says "3 items" for a bag, "2 meal boxes" for meals). */
const pantryItemsOf = (o) => (Array.isArray(o?.items) && o.items.length ? o.items.reduce((acc, i) => acc + (Number(i.quantity) || 1), 0) : 1);
const mealBoxesOf = (o) => {
    const sum = Array.isArray(o?.meals) && o.meals.length ? o.meals.reduce((acc, m) => acc + (Number(m.quantity) || 1), 0) : 1;
    return o?.isFamilyBox ? Math.max(Number(o?.setCount) || 1, sum) : sum;
};
const formatVendorAddress = (v) => {
    if (!v) return '';
    return v.addressLine1
        || v.location?.formattedAddress
        || v.location?.addressLine1
        || [v.location?.street, v.location?.city || v.city, v.location?.state, v.location?.zipCode].filter(Boolean).join(', ')
        || v.city
        || '';
};
const formatCustomerAddress = (a) => {
    if (!a) return '';
    const parts = [a.addressLine1, a.street, a.city, a.state, a.pincode || a.zipCode]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean);
    return [...new Set(parts)].join(', ');
};

/** The delivery fee admin set in Fee Settings (what a driver earns per delivery), or null when none is set. Never invented. */
const configuredDriverFee = async () => {
    const { DeliveryOrderFeeSettings } = await import('../../food/admin/models/deliveryOrderFeeSettings.model.js');
    const cfg = await DeliveryOrderFeeSettings.findOne({ isActive: true }).lean();
    const fee = Number(cfg?.feePerOrder);
    return Number.isFinite(fee) && fee > 0 ? fee : null;
};

/**
 * DailyMealBox Driver Routes
 * PRD Reference: DA-03 to DA-09
 */

// ─── Go Online ────────────────────────────────────────────────────────────
router.patch('/go-online', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const io = getIO();
        await driverGoOnline((req.user.userId || req.user._id), io);
        res.json({ success: true, message: 'You are now online' });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Go Offline ────────────────────────────────────────────────────────────
router.patch('/go-offline', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const io = getIO();
        await driverGoOffline((req.user.userId || req.user._id), io);
        res.json({ success: true, message: 'You are now offline' });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Update GPS Location (every 5s from driver app) ───────────────────────
router.post('/location', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { lat, lng } = req.body;
        if (lat === undefined || lng === undefined) {
            return res.status(400).json({ success: false, message: 'lat and lng required' });
        }
        // Non-blocking — don't await to keep response fast
        handleDriverLocationUpdate({ driverId: (req.user.userId || req.user._id), lat, lng, timestamp: Date.now() });
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── NEW: Get Slot-Based Route (no CollectionBatch required) ─────────────
router.get('/slot-route', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { checkAdminTimingWindow } = await import('../subscription/dmb.dailyOrder.service.js');
        const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');

        // ─── 1. Determine active slot and next upcoming slot ─────────────────
        let activeSlot = null;
        let nextSlot = null;
        let slotWindow = null;
        let nextSlotWindow = null;

        const { getVendorTimingSettings } = await import('../../food/admin/services/admin.service.js');
        const timingSettings = await getVendorTimingSettings();
        const SLOTS = timingSettings.slots.map(sl => sl.key);
        const todayDow = new Date(localToday()).getUTCDay(); // weekday in the platform's time zone
        const slotRunsToday = (key) => {
            const sl = timingSettings.slots.find(x => x.key === key);
            return !sl?.availableDays?.length || sl.availableDays.includes(todayDow);
        };

        const nowMins = (() => { const p = localParts(); return p.hour * 60 + p.minute; })(); // slot times are wall-clock in the platform's time zone
        const hhmmToMins = (str) => {
            if (!str) return null;
            const [h, m] = str.split(':').map(Number);
            return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
        };
        const fmtTime = (mins) => {
            if (mins === null) return '';
            const h = Math.floor(mins / 60);
            const m = mins % 60;
            const ampm = h < 12 ? 'AM' : 'PM';
            const h12 = h % 12 || 12;
            return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
        };

        for (const slot of SLOTS) {
            const cfg = timingSettings[slot];
            if (!cfg || cfg.isEnabled === false || !slotRunsToday(slot)) continue;
            const start = hhmmToMins(cfg.startTime);
            const end = hhmmToMins(cfg.endTime);
            if (start === null || end === null) continue;
            if (nowMins >= start && nowMins <= end) {
                activeSlot = slot;
                slotWindow = { start: cfg.startTime, end: cfg.endTime, startMins: start, endMins: end };
                break;
            }
        }

        // If no active slot, find the next upcoming slot
        if (!activeSlot) {
            if (timingSettings?.bypassPrepTimingRestrictions) {
                activeSlot = SLOTS.find(slotRunsToday);
                slotWindow = { start: '00:00', end: '23:59', startMins: 0, endMins: 1440 };
            }

            if (!activeSlot) {
                for (const slot of SLOTS) {
                    const cfg = timingSettings[slot];
                    if (!cfg || cfg.isEnabled === false || !slotRunsToday(slot)) continue;
                    const start = hhmmToMins(cfg.startTime);
                    const end = hhmmToMins(cfg.endTime);
                    if (start === null) continue;
                    if (start > nowMins) {
                        nextSlot = slot;
                        nextSlotWindow = { start: cfg.startTime, end: cfg.endTime, startMins: start, endMins: end };
                        break;
                    }
                }

                // STRICT SLOT ENFORCEMENT: Do not show future slots if the current slot is not active
                return res.json({
                    success: true,
                    isSlotActive: false,
                    activeSlot: null,
                    slotWindow: null,
                    nextSlot: nextSlot,
                    nextSlotWindow: nextSlotWindow,
                    stops: [],
                    totalOrders: 0,
                    message: nextSlot
                        ? `Next slot: ${timingSettings[nextSlot].name} starts at ${fmtTime(nextSlotWindow.startMins)}`
                        : 'No further delivery slots today'
                });
            }
        }

        const targetSlot = activeSlot;
        const isSlotActive = true;

        // Fetch driver profile to check assigned slots and vendors
        const { FoodDeliveryPartner } = await import('../../food/delivery/models/deliveryPartner.model.js');
        const driver = await FoodDeliveryPartner.findById(req.user.userId || req.user._id).lean();
        
        // Ensure driver is allowed to work in the active slot. A slot can be covered by another slot's driver shift
        // (DeliverySlot.linkedShiftKey, e.g. "late_dinner" driven by the "dinner" shift).
        const { shiftKeyOf } = await import('../delivery/driverAssignment.service.js');
        const slotDef = timingSettings.slots.find((sl) => sl.key === targetSlot);
        const shiftKey = slotDef ? shiftKeyOf(slotDef) : targetSlot;
        if (!driver || !driver.allowedShifts?.includes(shiftKey)) {
            const slotName = timingSettings[targetSlot]?.name || slotDef?.name || targetSlot;
            const myShifts = (driver?.allowedShifts || []).map((k) => timingSettings.slots.find((sl) => sl.key === k)?.name || k);
            // The slot that is running is still sent (name and window), so the app can say which slot it is instead of
            // an empty preview; notOnShift tells it why there are no stops.
            return res.json({
                success: true,
                isSlotActive: false,
                notOnShift: true,
                activeSlot: targetSlot,
                slotLabel: slotName,
                slotWindow,
                myShifts,
                nextSlot: null,
                nextSlotWindow: null,
                stops: [],
                totalOrders: 0,
                message: myShifts.length
                    ? `${slotName} is running now, but you are not on the ${slotName} shift. Your shifts: ${myShifts.join(', ')}.`
                    : `${slotName} is running now, but you have no shifts yet. Ask your city manager to add you to a shift.`
            });
        }

        let assignedVendors = driver.assignedVendors || [];

        // ─── 2. Build today's date range ─────────────────────────────────────
        // Dates are stored as UTC midnight of the platform's calendar day.
        const today = localToday();
        const tomorrow = addDays(today, 1);

        // ─── 2.5 Resolve Effective Vendors based on Transfers ────────────────
        const { ServiceRequest } = await import('../serviceManagement/serviceRequest.model.js');
        const { RideTransfer } = await import('../serviceManagement/rideTransfer.model.js');

        // Check if current driver requested unavailability and it was approved
        const unavailability = await ServiceRequest.findOne({
            requesterId: driver._id,
            requestType: 'delivery_unavailable',
            status: 'approved',
            date: { $gte: today, $lt: tomorrow },
            slot: targetSlot
        }).lean();

        if (unavailability) {
            assignedVendors = []; // Driver is skipping this slot
        }

        // Check if current driver was assigned to cover someone else's ride
        const acceptedTransfers = await RideTransfer.find({
            assignedDriverId: driver._id,
            status: 'accepted',
            date: { $gte: today, $lt: tomorrow },
            slot: targetSlot
        }).populate('originalDriverId', 'assignedVendors').lean();

        let effectiveVendorsSet = new Set(assignedVendors.map(v => v.toString()));

        for (const transfer of acceptedTransfers) {
            const origDriver = transfer.originalDriverId;
            if (origDriver && origDriver.assignedVendors) {
                origDriver.assignedVendors.forEach(vId => effectiveVendorsSet.add(vId.toString()));
            }
        }

        // Vendors whose pickup this driver already accepted for this slot today count too (a pantry shop that is not on the
        // driver's usual list still has to show up once the driver took its request).
        const heldBatches = await CollectionBatch.find({
            driverId: driver._id, deliveryDate: { $gte: today, $lt: tomorrow }, deliverySlot: targetSlot,
            status: { $in: ['driver_assigned', 'driver_en_route', 'collected'] }
        }).select('vendorId').lean();
        heldBatches.forEach((b) => effectiveVendorsSet.add(String(b.vendorId)));

        const effectiveVendors = Array.from(effectiveVendorsSet);

        // Deliveries the zone x slot split (or an admin move) placed on THIS driver count too, whatever their vendor —
        // that is how meals and pantry bags reach drivers in the zone/slot model (unless the driver is off this slot).
        const placedOnMe = unavailability ? { meals: false, bags: false } : {
            meals: await DMBDailyOrder.exists({ 'dispatch.deliveryPartnerId': driver._id, deliveryDate: { $gte: today, $lt: tomorrow }, deliverySlot: targetSlot, status: { $nin: ['delivered', 'skipped', 'failed'] } }),
            bags: await PantryOrder.exists({ status: 'paid', dailyDeliveries: { $elemMatch: { driverId: driver._id, date: { $gte: today, $lt: tomorrow }, slot: targetSlot, status: { $nin: ['delivered', 'failed'] } } } })
        };

        // If driver has no vendors assigned for this slot and nothing placed on them, return early
        if (effectiveVendors.length === 0 && !placedOnMe.meals && !placedOnMe.bags) {
            return res.json({
                success: true,
                isSlotActive,
                activeSlot: targetSlot,
                slotLabel: targetSlot ? (targetSlot.charAt(0).toUpperCase() + targetSlot.slice(1)) : '',
                slotWindow: slotWindow,
                nextSlot: null,
                nextSlotWindow: null,
                stops: [],
                totalOrders: 0,
                noVendors: true,
                message: `No vendors assigned to you for ${targetSlot} today.`
            });
        }

        // ─── 3. Fetch DMBDailyOrders for the target slot ─────────────────────
        const orders = await DMBDailyOrder.find({
            $or: [{ vendorId: { $in: effectiveVendors } }, ...(placedOnMe.meals ? [{ 'dispatch.deliveryPartnerId': driver._id }] : [])],
            deliveryDate: { $gte: today, $lt: tomorrow },
            deliverySlot: targetSlot,
            status: { $nin: ['delivered', 'skipped', 'failed'] }
        })
            .populate('vendorId', 'restaurantName addressLine1 location phone city zoneId')
            .populate('userId', 'name phone')
            .lean();

        // ─── 3.1 Fetch PantryOrders for the target slot today ────────────────
        const startOfDay = today;
        const endOfDay = new Date(tomorrow.getTime() - 1);

        const pantryOrders = await PantryOrder.find({
            $or: [
                { vendorId: { $in: effectiveVendors } },
                ...(placedOnMe.bags ? [{ 'dailyDeliveries.driverId': driver._id }] : [])
            ],
            dailyDeliveries: {
                $elemMatch: {
                    date: { $gte: startOfDay, $lte: endOfDay },
                    slot: targetSlot,
                    status: { $nin: ['delivered', 'failed'] }
                }
            },
            status: { $nin: ['pending_payment', 'cancelled'] } // overall order status paid
        })
            .populate('vendorId', 'restaurantName addressLine1 location phone city zoneId')
            .populate('userId', 'firstName lastName name phone')
            .lean();
        
        // Map pantry orders to match DMBDailyOrder structure for the driver view
        for (const po of pantryOrders) {
            const dailyDelivery = po.dailyDeliveries.find(d => 
                new Date(d.date).getTime() >= startOfDay.getTime() && 
                new Date(d.date).getTime() <= endOfDay.getTime() &&
                d.slot === targetSlot
            );
            
            if (dailyDelivery && !['delivered', 'failed'].includes(dailyDelivery.status)) {
                orders.push({
                    _id: dailyDelivery._id, // use delivery subdoc id to uniquely identify this stop
                    orderId: po.orderId,
                    type: 'pantry',
                    vendorId: po.vendorId,
                    userId: po.userId,
                    status: dailyDelivery.status,
                    deliveryAddress: po.deliveryAddress,
                    deliverySlot: dailyDelivery.slot,
                    deliveryPin: dailyDelivery.deliveryPin || po.deliveryPin || null,
                    bundleId: dailyDelivery.bundleId || '',
                    items: po.items, // optional, for driver details
                    // We can store a reference back to the parent order
                    parentOrderId: po._id
                });
            }
        }

        if (orders.length === 0) {
            return res.json({
                success: true,
                isSlotActive,
                activeSlot: targetSlot,
                slotWindow: slotWindow,
                nextSlot: null,
                nextSlotWindow: null,
                stops: [],
                totalOrders: 0,
                message: `No ${targetSlot} orders found for today.`
            });
        }

        // ─── 4. Group orders by vendor ───────────────────────────────────────
        const vendorMap = new Map();
        for (const order of orders) {
            const vendorId = String(order.vendorId?._id || order.vendorId);
            if (!vendorMap.has(vendorId)) {
                vendorMap.set(vendorId, { vendor: order.vendorId, orders: [] });
            }
            vendorMap.get(vendorId).orders.push(order);
        }

        // ─── 5. Build stops list ─────────────────────────────────────────────
        const stops = [];
        let stopIdx = 1;

        for (const [vendorId, { vendor, orders: vendorOrders }] of vendorMap) {
            // Determine vendor's preparation status from orders
            const statuses = vendorOrders.map(o => o.status);
            
            // Check if all orders from this vendor have been picked up (out_for_delivery or delivered)
            const allPickedUp = statuses.every(s => s === 'out_for_delivery' || s === 'delivered');

            let vendorStatus = 'scheduled';
            if (allPickedUp) {
                vendorStatus = 'picked'; // All orders collected from vendor
            } else if (statuses.every(s => s === 'ready' || s === 'out_for_delivery')) {
                vendorStatus = 'ready';
            } else if (statuses.some(s => s === 'preparing' || s === 'ready')) {
                vendorStatus = 'preparing';
            }

            const vendorLat = vendor?.location?.latitude
                || (vendor?.location?.coordinates && vendor.location.coordinates[1])
                || null;
            const vendorLng = vendor?.location?.longitude
                || (vendor?.location?.coordinates && vendor.location.coordinates[0])
                || null;

            // Collection PIN: only reveal when ready (not when already picked)
            let collectionPin = null;
            if (vendorStatus === 'ready') {
                // Use the collectionPin stored on first order, or from CollectionBatch
                const existingBatch = await CollectionBatch.findOne({
                    vendorId: vendor?._id || vendorId,
                    deliveryDate: today,
                    deliverySlot: targetSlot
                }).lean();
                collectionPin = (await import('../delivery/collectionBatch.model.js')).readCollectionPin(existingBatch) || vendorOrders[0]?.collectionPin || null;
            }

            // Pickup stop status: 'completed' if all orders are picked up, else 'pending'
            const pickupStopStatus = allPickedUp ? 'completed' : 'pending';

            // An open problem reported at this vendor (so the app keeps showing it after a reload).
            const issueBatch = await CollectionBatch.findOne({
                vendorId: vendor?._id || vendorId, deliveryDate: today, deliverySlot: targetSlot, status: { $nin: ['collected', 'failed'] }
            }).select('pickupIssues').lean();
            const openIssue = (issueBatch?.pickupIssues || []).find((i) => i.status === 'open');

            stops.push({
                stopIndex: stopIdx++,
                id: `pickup_${vendorId}_${targetSlot}`,
                type: 'pickup',
                name: vendor?.restaurantName || '',
                address: vendor?.addressLine1 || '',
                phone: vendor?.phone || '',
                lat: vendorLat,
                lng: vendorLng,
                vendorId,
                slot: targetSlot,
                vendorStatus,  // scheduled | preparing | ready | picked
                collectionPin,
                pickupIssue: openIssue ? { reason: openIssue.reason, blocking: Boolean(openIssue.blocking) } : null,
                orderCount: vendorOrders.length,
                boxCount: vendorOrders.reduce((sum, o) => sum + mealBoxesOf(o), 0),
                status: pickupStopStatus,  // 'completed' when all orders picked up
                isSlotActive
            });

            // Add customer delivery stops for this vendor
            for (const order of vendorOrders) {
                if (order.status === 'out_for_delivery' || order.status === 'delivered') {
                    // Already collected — show delivery stop
                    const custLat = order.deliveryAddress?.location?.latitude
                        || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[1])
                        || null;
                    const custLng = order.deliveryAddress?.location?.longitude
                        || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[0])
                        || null;

                    stops.push({
                        stopIndex: stopIdx++,
                        id: `delivery_${order._id}`,
                        type: 'delivery',
                        name: order.userId?.name || '',
                        address: order.deliveryAddress?.street || order.deliveryAddress?.city || '',
                        phone: order.userId?.phone || '',
                        lat: custLat,
                        lng: custLng,
                        orderId: order._id,
                        boxCount: mealBoxesOf(order),
                        deliveryPin: order.deliveryPin || '',
                        bundleId: order.bundleId || '',
                        status: order.status === 'delivered' ? 'completed' : 'pending',
                        isSlotActive,
                        vendorId,
                        slot: targetSlot
                    });
                } else {
                    // Not yet collected — still show customer stop (greyed until pickup done)
                    const custLat = order.deliveryAddress?.location?.latitude
                        || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[1])
                        || null;
                    const custLng = order.deliveryAddress?.location?.longitude
                        || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[0])
                        || null;

                    stops.push({
                        stopIndex: stopIdx++,
                        id: `delivery_${order._id}`,
                        type: 'delivery',
                        name: order.userId?.name || '',
                        address: order.deliveryAddress?.street || order.deliveryAddress?.city || '',
                        phone: order.userId?.phone || '',
                        lat: custLat,
                        lng: custLng,
                        orderId: order._id,
                        boxCount: mealBoxesOf(order),
                        deliveryPin: order.deliveryPin || '',
                        bundleId: order.bundleId || '',
                        status: 'pending',
                        awaitingPickup: true,  // customer stop locked until vendor pickup done
                        isSlotActive,
                        vendorId,
                        slot: targetSlot
                    });
                }
            }
        }

        // Slot window display labels
        const activeWindow = isSlotActive ? slotWindow : null;
        const upcomingWindow = !isSlotActive ? nextSlotWindow : null;

        // Amendment v2 Extra: cold-bag banner (AL), family set counts (AF), customer data per visibility controls (O).
        const { enrichDriverRoute } = await import('./driverRouteEnrich.js');
        const enriched = await enrichDriverRoute({ stops, orders, zoneId: driver?.zoneIds?.[0] });

        return res.json({
            success: true,
            isSlotActive,
            activeSlot: targetSlot,
            slotLabel: targetSlot ? (targetSlot.charAt(0).toUpperCase() + targetSlot.slice(1)) : '',
            slotWindow: activeWindow,
            nextSlot: isSlotActive ? null : nextSlot,
            nextSlotWindow: upcomingWindow,
            nextSlotStartTime: upcomingWindow ? fmtTime(upcomingWindow.startMins) : null,
            stops: enriched.stops,
            hasColdMeals: enriched.hasColdMeals,
            coldBagNotice: enriched.coldBagNotice,
            codTotal: enriched.codTotal,
            totalOrders: orders.length,
            totalVendors: vendorMap.size
        });
    } catch (err) {
        console.error('[SLOT-ROUTE]', err);
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Get Today's Route ────────────────────────────────────────────────────
router.get('/my-route', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        // Dates are stored as UTC midnight of the platform's calendar day.
        const today = localToday();
        const tomorrow = addDays(today, 1);

        // Fetch active collection batches for this driver
        const { CollectionBatch } = await import('../delivery/collectionBatch.model.js');
        const batches = await CollectionBatch.find({
            driverId: (req.user.userId || req.user._id),
            status: { $in: ['driver_assigned', 'driver_en_route', 'collected'] }
        }).populate('vendorId', 'restaurantName location addressLine1 city phone').sort({ createdAt: -1 });

        // Hub hand-overs of this driver (drop an item at a hub / collect one from it): a separate list, so the stops below keep
        // their two familiar types.
        const { driverHubTasks } = await import('../delivery/hub.service.js');
        const hubTasks = await driverHubTasks({ driverId: req.user.userId || req.user._id });

        const { getVendorTimingSettings } = await import('../../food/admin/services/admin.service.js');
        const timingSettings = await getVendorTimingSettings();
        const nowMins = (() => { const p = localParts(); return p.hour * 60 + p.minute; })(); // slot times are wall-clock in the platform's time zone
        const hhmmToMins = (str) => {
            if (!str) return null;
            const [h, m] = str.split(':').map(Number);
            return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
        };

        const allowedSlots = [];
        const SLOTS = timingSettings.slots.map(sl => sl.key);
        if (timingSettings?.bypassPrepTimingRestrictions) {
            allowedSlots.push(...SLOTS);
        } else {
            for (const slot of SLOTS) {
                const cfg = timingSettings[slot];
                if (cfg && cfg.isEnabled !== false) {
                    const start = hhmmToMins(cfg.startTime);
                    // If the slot's start time is now or in the past, it's allowed (active or previous)
                    if (start !== null && start <= nowMins) {
                        allowedSlots.push(slot);
                    }
                }
            }
        }

        // Every unfinished pickup this driver holds, so one driver can collect from several vendors (a kitchen AND a pantry
        // shop for the same customer) in one route.
        const active = [];

        const currentDriverId = (req.user.userId || req.user._id).toString();

        for (const candidate of batches) {
            // STRICT SLOT ENFORCEMENT: Skip future slots UNLESS driver already accepted this batch or testing mode is active
            const isMyAssignedBatch = candidate.driverId && candidate.driverId.toString() === currentDriverId;
            if (!isMyAssignedBatch && !allowedSlots.includes(candidate.deliverySlot)) {
                continue;
            }

            const candidateOrders = await DMBDailyOrder.find({
                _id: { $in: candidate.orderIds }
            })
                .populate('vendorId', 'restaurantName location addressLine1 city phone')
                .populate('userId', 'name phone')
                .sort({ deliverySlot: 1 });

            const candidatePantryOrders = await PantryOrder.find({
                'dailyDeliveries._id': { $in: candidate.orderIds }
            })
                .populate('vendorId', 'restaurantName location addressLine1 city phone')
                .populate('userId', 'name phone');

            const mappedPantryOrders = [];
            for (const po of candidatePantryOrders) {
                // One order can hold several bags in this pickup (e.g. two days): each bag is its own stop.
                for (const delivery of po.dailyDeliveries.filter(d => candidate.orderIds.some(id => id.toString() === d._id.toString()))) {
                    mappedPantryOrders.push({
                        _id: delivery._id,
                        orderId: po.orderId,
                        type: 'pantry',
                        vendorId: po.vendorId,
                        userId: po.userId,
                        status: delivery.status,
                        deliveryAddress: po.deliveryAddress,
                        deliverySlot: delivery.slot,
                        deliveryPin: delivery.deliveryPin,
                        bundleId: delivery.bundleId || '',
                        driverId: delivery.driverId || null,
                        customerNote: po.customerNote || '',
                        items: po.items || [],
                        itemCount: pantryItemsOf(po),
                        parentOrderId: po._id
                    });
                }
            }

            const allCandidateOrders = [...candidateOrders, ...mappedPantryOrders];

            // An item on its way to a hub is no longer this driver's delivery to wait for.
            const isCompleted = allCandidateOrders.length > 0 && allCandidateOrders.every(o => ['delivered', 'skipped', 'failed', 'hub_transit'].includes(o.status));
            if (!isCompleted && allCandidateOrders.length > 0) {
                active.push({ batch: candidate, orders: candidateOrders, pOrders: mappedPantryOrders });
            }
        }

        if (!active.length) {
            return res.json({ success: true, stops: [], orders: [], totalBoxes: 0, hubTasks });
        }

        // Today's pickups together; when none is for today (a leftover), the newest one as before.
        // (Food is only handed over on its delivery day: vendors cannot mark a later day ready, so no later pickup is collected early.)
        const todays = active.filter(a => a.batch.deliveryDate >= today && a.batch.deliveryDate < tomorrow);
        const chosen = (todays.length ? todays : [active[0]]).sort((x, y) => new Date(x.batch.createdAt) - new Date(y.batch.createdAt));
        const batch = chosen[0].batch;

        // What each stop pays: the rate table's most specific rate for its zone, slot and day, plus running rate boosts.
        const { previewDeliveryEarning } = await import('../delivery/driverEarnings.service.js');
        const { FoodRestaurant: RouteVendor } = await import('../../food/restaurant/models/restaurant.model.js');
        const vendorZones = new Map((await RouteVendor.find({ _id: { $in: chosen.flatMap((c) => [c.batch.vendorId, ...c.pOrders.map((o) => o.vendorId?._id || o.vendorId)]) } }).select('zoneId').lean()).map((v) => [String(v._id), v.zoneId]));
        const earningOf = async (order) => {
            if (Number(order.riderEarning) > 0) return Number(order.riderEarning);
            const zoneId = order.zoneId || vendorZones.get(String(order.vendorId?._id || order.vendorId)) || null;
            return (await previewDeliveryEarning({ zoneId, slotKey: order.deliverySlot, date: order.deliveryDate || chosen[0].batch.deliveryDate }))?.amount || 0;
        };

        // Orders of each pickup, with pins and earnings.
        // Door details (flat, floor, door code). Deliveries made before the order kept them read them from their subscription.
        const { DMBSubscription: RouteSubs } = await import('../subscription/subscription.model.js');
        const subIds = [...new Set(chosen.flatMap((e) => e.orders).filter((o) => !o.deliveryAddress?.additionalDetails && o.subscriptionId).map((o) => String(o.subscriptionId)))];
        const subAddress = new Map((subIds.length ? await RouteSubs.find({ _id: { $in: subIds } }).select('deliveryAddress dayAddresses').lean() : [])
            .map((sub) => [String(sub._id), sub]));
        const doorDetailsOf = (order) => {
            if (order.deliveryAddress?.additionalDetails) return order.deliveryAddress.additionalDetails;
            const sub = subAddress.get(String(order.subscriptionId || ''));
            if (!sub) return '';
            const day = new Date(order.deliveryDate).getUTCDay();
            const perDay = (sub.dayAddresses || []).map((d) => ({ day: d.day, address: d.address }));
            const candidates = [perDay.find((d) => d.day === day)?.address, sub.deliveryAddress, ...perDay.map((d) => d.address)].filter(Boolean);
            const match = candidates.find((a) => a?.street && a.street === order.deliveryAddress?.street) || null;
            return match?.additionalDetails || '';
        };

        for (const entry of chosen) {
            const batchOtpMap = new Map();
            const batchPin = (await import('../delivery/collectionBatch.model.js')).readCollectionPin(entry.batch);
            if (entry.batch.orderIds && batchPin) {
                for (const oId of entry.batch.orderIds) batchOtpMap.set(oId.toString(), batchPin);
            }
            entry.withPins = [];
            entry.pickupLoad = [];
            for (const order of [...entry.orders, ...entry.pOrders]) {
                const orderObj = order.toObject ? order.toObject() : order;
                orderObj.pin = batchOtpMap.get(orderObj._id.toString()) || '';
                orderObj.boxCount = mealBoxesOf(orderObj);
                // A bag: the address's door details, then the customer's own note for the shop and driver.
                orderObj.deliveryInstructions = orderObj.type === 'pantry'
                    ? [orderObj.deliveryAddress?.additionalDetails, orderObj.customerNote].map((s) => String(s || '').trim()).filter(Boolean).join(' · ')
                    : doorDetailsOf(orderObj);

                orderObj.riderEarning = await earningOf(orderObj);

                if (!orderObj.deliveryPin) {
                    const randomPin = String(Math.floor(1000 + Math.random() * 9000));
                    orderObj.deliveryPin = randomPin;
                    // Save it asynchronously in the database
                    if (orderObj.type === 'pantry') {
                        PantryOrder.updateOne(
                            { 'dailyDeliveries._id': orderObj._id },
                            { $set: { 'dailyDeliveries.$.deliveryPin': randomPin } }
                        ).catch(err => console.error(`Error background updating pantry deliveryPin: ${err.message}`));
                    } else {
                        DMBDailyOrder.updateOne({ _id: orderObj._id }, { $set: { deliveryPin: randomPin } })
                            .catch(err => console.error(`Error background updating deliveryPin: ${err.message}`));
                    }
                }
                // What the pickup carries includes items bound for a hub; only the driver who delivers an item gets its stop.
                entry.pickupLoad.push(orderObj);
                const dropDriver = orderObj.type === 'pantry' ? orderObj.driverId : orderObj.dispatch?.deliveryPartnerId;
                const someoneElsesDrop = orderObj.status === 'hub_transit' || (dropDriver && String(dropDriver) !== currentDriverId);
                if (someoneElsesDrop) continue;
                entry.withPins.push(orderObj);
            }
        }
        const ordersWithPins = chosen.flatMap(e => e.withPins);

        const vendorName = [...new Set(chosen.map(e => e.batch.vendorId?.restaurantName).filter(Boolean))].join(' + ');
        const vendorAddress = formatVendorAddress(batch.vendorId);
        const vendorPhone = batch.vendorId?.phone || '';
        const vendorLocation = batch.vendorId?.location || null;
        const { listSlots: _listSlots, getSlotLabel: _getSlotLabel } = await import('../deliverySlot/deliverySlot.service.js');
        const slotType = _getSlotLabel(await _listSlots(), batch.deliverySlot);
        // Meal boxes the driver carries (a 2-meal order is 2 boxes), not the number of orders.
        // Meals are counted in boxes, pantry bags in items: two totals, so the driver never reads "meal boxes" for groceries.
        const totalMealBoxCount = ordersWithPins.filter((o) => o.type !== 'pantry').reduce((sum, o) => sum + mealBoxesOf(o), 0);
        const totalPantryItemCount = ordersWithPins.filter((o) => o.type === 'pantry').reduce((sum, o) => sum + (Number(o.itemCount) || 1), 0);
        const stopsCount = ordersWithPins.length;

        // Delivery timer: 3 hours countdown from the earliest collection (when vendor pickup is verified)
        const collectedTimes = chosen.filter(e => e.batch.collectedAt).map(e => new Date(e.batch.collectedAt).getTime());
        const deliveryDeadline = collectedTimes.length
            ? new Date(Math.min(...collectedTimes) + 3 * 60 * 60 * 1000).toISOString()
            : null;

        const coordsOf = (loc) => ({
            lat: loc?.latitude || (loc?.coordinates && loc.coordinates[1]),
            lng: loc?.longitude || (loc?.coordinates && loc.coordinates[0])
        });
        const isDoneStatus = (st) => ['delivered', 'skipped', 'failed'].includes(st);
        const deliveryStop = (order, idx, status, extra = {}) => ({
            id: 'delivery_' + order._id,
            type: 'D',
            name: order.userId?.name || '',
            address: formatCustomerAddress(order.deliveryAddress),
            status,
            orderId: order._id,
            customerLat: order.deliveryAddress?.location?.latitude || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[1]),
            customerLng: order.deliveryAddress?.location?.longitude || (order.deliveryAddress?.location?.coordinates && order.deliveryAddress.location.coordinates[0]),
            boxNumber: idx + 1,
            vendorId: order.vendorId?._id || order.vendorId,
            slot: order.deliverySlot,
            bundleId: order.bundleId || '',
            isPantry: order.type === 'pantry',
            itemCount: order.type === 'pantry' ? (Number(order.itemCount) || 1) : 0,
            ...extra
        });

        // Stops: first every pickup not yet collected (one per vendor), then the customer drops: boxes already in the bag
        // (pending first, finished last), then the ones still waiting at a vendor.
        const stops = [];
        for (const entry of chosen) {
            if (entry.batch.status === 'collected') continue;
            const { lat, lng } = coordsOf(entry.batch.vendorId?.location);
            stops.push({
                id: 'pickup_' + entry.batch._id,
                type: 'P',
                name: entry.batch.vendorId?.restaurantName || '',
                address: formatVendorAddress(entry.batch.vendorId),
                status: 'READY',
                orderId: entry.pickupLoad[0]?._id,
                // The pickup is ONE stop for every order in the batch: all customers of this vendor and slot.
                orderCount: entry.pickupLoad.length,
                boxCount: entry.pickupLoad.reduce((sum, o) => sum + mealBoxesOf(o), 0),
                isPantry: entry.pickupLoad.length > 0 && entry.pickupLoad.every((o) => o.type === 'pantry'),
                itemCount: entry.pickupLoad.filter((o) => o.type === 'pantry').reduce((sum, o) => sum + (Number(o.itemCount) || 1), 0),
                vendorLat: lat,
                vendorLng: lng,
                vendorId: entry.batch.vendorId?._id || entry.batch.vendorId,
                slot: entry.batch.deliverySlot
            });
        }
        let boxNo = 0;
        let firstPendingFound = false;
        const inBag = chosen.filter(e => e.batch.status === 'collected').flatMap(e => e.withPins)
            .sort((a, b) => Number(isDoneStatus(a.status)) - Number(isDoneStatus(b.status)));
        for (const order of inBag) {
            let stopStatus = 'WAITING';
            if (isDoneStatus(order.status)) stopStatus = order.status === 'delivered' ? 'COMPLETED' : 'FAILED';
            else if (!firstPendingFound) { stopStatus = 'READY'; firstPendingFound = true; }
            stops.push(deliveryStop(order, boxNo++, stopStatus));
        }
        for (const entry of chosen.filter(e => e.batch.status !== 'collected')) {
            for (const order of entry.withPins) {
                stops.push(deliveryStop(order, boxNo++, 'WAITING', { boxCount: mealBoxesOf(order), riderEarning: order.riderEarning }));
            }
        }

        const { enrichDriverRoute } = await import('./driverRouteEnrich.js');
        const enriched = await enrichDriverRoute({ stops, orders: ordersWithPins, zoneId: batch.vendorId?.zoneId });

        res.json({
            success: true,
            stops: enriched.stops,
            orders: enriched.orders,
            hasColdMeals: enriched.hasColdMeals,
            coldBagNotice: enriched.coldBagNotice,
            codTotal: enriched.codTotal,
            totalBoxes: ordersWithPins.length,
            vendorName,
            vendorAddress,
            vendorPhone,
            vendorLocation,
            slotType,
            totalMealBoxCount,
            totalPantryItemCount,
            stopsCount,
            deliveryDeadline,
            hubTasks
        });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Driver Stats (today) ─────────────────────────────────────────────────
router.get('/stats', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const driverId = req.user.userId || req.user._id;
        const driver = await FoodDeliveryPartner.findById(driverId)
            .select('earningsToday deliveriesToday rating isOnline currentShift').lean();
        // Cash held = the driver's cash-on-delivery ledger (the old stored counter was never maintained).
        const { driverCashBalance, cashLimitSetting } = await import('../cod/codCash.service.js');
        const [cashBalance, cashLimit] = await Promise.all([driverCashBalance(driverId), cashLimitSetting()]);
        res.json({ success: true, stats: driver ? { ...driver, cashBalance, cashLimit } : driver });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Shift Schedule + Attendance (DA-11) ───────────────────────────────────
router.get('/shifts', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const driverId = req.user.userId || req.user._id;
        const { from, to } = req.query;
        const shifts = await listShiftsForDriver(driverId, { fromDate: from, toDate: to });
        res.json({ success: true, data: { shifts } });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post('/shifts/:id/confirm', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const driverId = req.user.userId || req.user._id;
        const shift = await confirmShift(driverId, req.params.id);
        res.json({ success: true, data: { shift } });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Verify Collection PIN (at vendor) ────────────────────────────────────
// NEW FLOW: No longer requires CollectionBatch with driver_assigned status.
// Driver can go directly to vendor and verify the PIN from the CollectionBatch
// or from the vendor's slot-based batch. Orders move to out_for_delivery on success.
router.post('/verify-collection-pin', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { pin, collectionGps, vendorId, slot } = req.body;
        const driverId = (req.user.userId || req.user._id);

        if (!pin) {
            return res.status(400).json({ success: false, message: 'PIN is required' });
        }

        // Dates are stored as UTC midnight of the platform's calendar day.
        const today = localToday();
        const tomorrow = addDays(today, 1);

        // ─── Strategy 1: CollectionBatch lookup (old flow / if batch exists) ───
        let batch = null;

        if (vendorId && slot) {
            // Find by vendor + slot (new flow — driver comes directly)
            batch = await CollectionBatch.findOne({
                vendorId,
                deliveryDate: { $gte: today, $lt: tomorrow },
                deliverySlot: slot,
                status: { $nin: ['collected', 'failed'] }
            });
        }

        if (!batch) {
            // Fallback: find any batch assigned to this driver
            batch = await CollectionBatch.findOne({
                driverId,
                status: { $in: ['driver_assigned', 'pending'] }
            });
        }

        if (batch) {
            // A problem the driver reported at the vendor blocks the collection until an admin clears it.
            const blocking = openBlockingIssue(batch);
            if (blocking) {
                return res.status(423).json({ success: false, code: 'PICKUP_BLOCKED', reason: blocking.reason, message: 'A problem was reported for this pickup. Please wait: support will contact you and clear it or release you from this pickup.' });
            }
            // Amendment 1 #9: after 3 wrong attempts the PIN is locked until the vendor generates a new one.
            const MAX_PIN_ATTEMPTS = 3;
            if ((batch.pinAttempts || 0) >= MAX_PIN_ATTEMPTS) {
                return res.status(423).json({ success: false, code: 'PIN_LOCKED', message: 'Too many wrong PIN attempts. Ask the vendor to generate a new PIN.' });
            }

            // Verify PIN against batch
            if (!(await import('../delivery/collectionBatch.model.js')).checkCollectionPin(batch, pin)) {
                batch.pinAttempts = (batch.pinAttempts || 0) + 1;
                const locked = batch.pinAttempts >= MAX_PIN_ATTEMPTS;
                if (locked) batch.pinAlertSent = true;
                await batch.save();
                if (locked) {
                    try {
                        const { raiseAdminAlert } = await import('../platform/platformConfig.service.js');
                        await raiseAdminAlert({
                            type: 'collection_pin_locked', severity: 'warning',
                            title: `Collection PIN locked (${batch.batchId})`,
                            message: `A driver entered a wrong collection PIN ${MAX_PIN_ATTEMPTS} times. The vendor must generate a new PIN.`,
                            entityType: 'CollectionBatch', entityId: batch._id, link: '/admin/food/dmb/alerts', dedupeKey: `pinlock:${batch._id}:${batch.pinAttempts}`
                        });
                        const io = getIO();
                        io?.to(`vendor_${batch.vendorId}`).emit('batch_pin_locked', { batchId: batch.batchId });
                    } catch (alertErr) {
                        logger.warn(`PIN-lock alert failed: ${alertErr.message}`);
                    }
                    return res.status(423).json({ success: false, code: 'PIN_LOCKED', message: 'Too many wrong PIN attempts. Ask the vendor to generate a new PIN.' });
                }
                return res.status(400).json({ success: false, message: `Invalid Collection PIN. ${MAX_PIN_ATTEMPTS - batch.pinAttempts} attempt(s) left.` });
            }

            // Mark batch collected
            batch.status = 'collected';
            batch.collectedAt = new Date();
            batch.collectionGps = collectionGps || {};
            if (!batch.driverId) batch.driverId = driverId;
            await batch.save();

            // Items bound for a hub go into transit to it (another driver delivers them); the rest go out for delivery.
            const { markCollectedForHub } = await import('../delivery/hub.service.js');
            const toHub = new Set(await markCollectedForHub({ unitIds: batch.orderIds, driverId }));
            await DMBDailyOrder.updateMany(
                { _id: { $in: batch.orderIds.filter((id) => !toHub.has(String(id))) } },
                { $set: { status: 'out_for_delivery', pickedUpAt: new Date(), 'dispatch.deliveryPartnerId': driverId } }
            );
            // Pantry bags in the same pickup go out for delivery too, and the driver is recorded on each bag.
            await markPantryCollected(batch.orderIds, driverId);
            // Cash on delivery: remind those customers of the amount to have ready.
            import('../cod/cod.service.js').then((m) => m.remindCashOnTheWay(batch.orderIds.filter((id) => !toHub.has(String(id))))).catch(() => {});

            // Notify Vendor
            const io = getIO();
            if (io) {
                io.to(`vendor_${batch.vendorId}`).emit('batch_collected_success', {
                    batchId: batch.batchId,
                    message: 'Driver collected the batch successfully'
                });
            }

            notifyDriverOfRouteUpdate(driverId);
            return res.json({ success: true, message: 'Collection verified. Orders are now out for delivery.' });
        }

        // No batch means the vendor has not marked the orders ready (that is when the collection PIN is created), so there is
        // nothing to collect yet. There is no built-in PIN.
        return res.status(404).json({ success: false, message: 'There is nothing to collect yet: the vendor has not marked the orders ready.' });

    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});


// ─── Problem at the vendor (before pickup) ───────────────────────────────
router.get('/pickup-problem-options', authMiddleware, requireRoles('DELIVERY_PARTNER'), (req, res) => {
    res.json({ success: true, reasons: Object.entries(PICKUP_REASONS).map(([key, v]) => ({ key, blocking: v.blocking, photoRequired: v.photoRequired, noteRequired: v.noteRequired })) });
});

router.post('/report-pickup-problem', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { vendorId, slot, reason, note, photoUrl } = req.body;
        const result = await reportPickupProblem({ driverId: (req.user.userId || req.user._id), vendorId, slot, reason, note, photoUrl });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err instanceof PickupProblemError ? err.statusCode : 400).json({ success: false, code: err.code, message: err.message });
    }
});

// ─── Verify Delivery PIN (at customer) ────────────────────────────────────
router.post('/verify-delivery-pin', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { orderId, pin, deliveryGps, cashCollected } = req.body;
        const result = await verifyDeliveryPin({
            orderId,
            pinEntered: pin,
            driverId: (req.user.userId || req.user._id),
            deliveryGps,
            cashCollected
        });
        notifyDriverOfRouteUpdate((req.user.userId || req.user._id));
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err.statusCode === 409 ? 409 : 400).json({ success: false, code: err.code, message: err.message, details: err.details });
    }
});

// ─── Delivery Photo Upload ────────────────────────────────────────────────
router.post('/delivery-photo', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { orderId, photoUrl, deliveryGps, cashCollected } = req.body;
        const { confirmDelivery } = await import('../delivery/collectionPin.service.js');
        const order = await confirmDelivery({
            orderId,
            driverId: (req.user.userId || req.user._id),
            method: 'photo',
            deliveryGps,
            proofPhotoUrl: photoUrl,
            cashCollected
        });
        notifyDriverOfRouteUpdate((req.user.userId || req.user._id));
        res.json({ success: true, order });
    } catch (err) {
        res.status(err.statusCode === 409 ? 409 : 400).json({ success: false, code: err.code, message: err.message, details: err.details });
    }
});

// ─── Cash on delivery: the cash this driver holds (ledger), against the cash limit ─────────────────────────
router.get('/cash', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { driverCashSummary } = await import('../cod/codCash.service.js');
        res.json({ success: true, ...(await driverCashSummary(req.user.userId || req.user._id, { limit: req.query.limit })) });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── The details of one pickup request (shared by the push link, the polling list and the socket pop-up) ──────────
// Same shape the `new_delivery_request` socket event carries.
const batchRequestPayload = async (batch) => {
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const vendor = await FoodRestaurant.findById(batch.vendorId).select('restaurantName location zoneId addressLine1 phone').lean();
    const orders = await DMBDailyOrder.find({ _id: { $in: batch.orderIds } }).populate('userId', 'name phone').lean();
    const bagIds = new Set(batch.orderIds.map(String));
    const pantryBags = (await PantryOrder.find({ 'dailyDeliveries._id': { $in: batch.orderIds } }).populate('userId', 'name phone').lean())
        .flatMap((po) => po.dailyDeliveries.filter((dd) => bagIds.has(String(dd._id))).map((dd) => ({ po, dd })));
    const { visibilityFor, driverCustomerView, driverPricingView } = await import('../platform/visibility.js');
    const vis = await visibilityFor('driver', { zoneId: vendor?.zoneId });
    const { previewDeliveryEarning } = await import('../delivery/driverEarnings.service.js');
    const feePerOrder = (await previewDeliveryEarning({ zoneId: vendor?.zoneId, slotKey: batch.deliverySlot, date: batch.deliveryDate }))?.amount || 0;
    return {
        batchId: batch.batchId,
        slotType: batch.deliverySlot,
        totalMealBoxCount: batch.boxCount,
        vendorInfo: {
            vendorId: vendor?._id,
            vendorName: vendor?.restaurantName || '',
            vendorLocation: vendor?.location,
            vendorAddress: vendor?.addressLine1 || '',
            vendorPhone: vendor?.phone || ''
        },
        pickupStatus: batch.status,
        orders: [
            ...orders.map((o) => ({
                _id: o._id,
                orderId: o.orderId,
                status: o.status,
                deliveryAddress: o.deliveryAddress,
                meals: o.meals,
                customer: driverCustomerView({ name: o.userId?.name || '', phone: o.userId?.phone || '' }, vis),
                pricing: driverPricingView(o.pricing || {}, vis)
            })),
            // Pantry bags in the same pickup (their id is the bag's delivery id).
            ...pantryBags.map(({ po, dd }) => ({
                _id: dd._id,
                orderId: po.orderId,
                type: 'pantry',
                status: dd.status,
                deliveryAddress: po.deliveryAddress,
                meals: (po.items || []).map((i) => ({ name: i.title, quantity: i.quantity })),
                customer: driverCustomerView({ name: po.userId?.name || '', phone: po.userId?.phone || '' }, vis),
                pricing: driverPricingView({}, vis)
            }))
        ],
        totalEarnings: feePerOrder * batch.boxCount,
        vendorId: vendor?._id,
        vendorName: vendor?.restaurantName || '',
        vendorLocation: vendor?.location,
        boxCount: batch.boxCount,
        slot: batch.deliverySlot,
        totalOrders: batch.boxCount
    };
};

// ─── Pickup request details (opened from the FCM push) ───────────────────────────────────────────────────
// Only while the batch is still unclaimed.
router.get('/batch-request/:batchId', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const batch = await CollectionBatch.findOne({ batchId: req.params.batchId });
        if (!batch) return res.status(404).json({ success: false, message: 'This pickup request no longer exists.' });
        if (batch.driverId || batch.status !== 'pending') {
            return res.status(409).json({ success: false, code: 'TAKEN', message: 'Another delivery partner already accepted this pickup.' });
        }
        res.json({ success: true, batch: await batchRequestPayload(batch) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Pending pickup requests this driver can still accept (the app polls this on every page) ─────────────────────
// Push and socket can be missed (app closed, socket dropped, another request on screen), so the app also asks. Returns
// today's unclaimed pickups from vendors in the driver's zone or city, not rejected by this driver, not blocked by a
// problem report. Same pop-up payload as the socket event.
router.get('/pending-requests', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const driverId = req.user.userId || req.user._id;
        const driver = await FoodDeliveryPartner.findById(driverId).select('status').lean();
        if (!driver || driver.status !== 'approved') return res.json({ success: true, requests: [] });

        // Pickups are assigned to drivers by the admin's Zone x Slot plan. The only batches a driver can still see here are
        // unassigned ones in a cell the driver accepted (they are normally placed automatically); never other zones.
        const today = localToday();
        const pending = await CollectionBatch.find({
            status: 'pending', driverId: null, deliveryDate: { $gte: today, $lt: addDays(today, 1) }, rejectedBy: { $ne: driverId }
        }).sort({ createdAt: 1 }).limit(20);
        if (!pending.length) return res.json({ success: true, requests: [] });

        const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
        const { driversForPickup } = await import('../delivery/driverAssignment.service.js');
        const vendors = new Map((await FoodRestaurant.find({ _id: { $in: pending.map((b) => b.vendorId) } }).select('zoneId serviceZone').lean()).map((v) => [String(v._id), v]));

        const requests = [];
        for (const batch of pending) {
            const v = vendors.get(String(batch.vendorId));
            if (!v || openBlockingIssue(batch)) continue;
            const eligible = await driversForPickup({ vendor: v, date: batch.deliveryDate, slotKey: batch.deliverySlot });
            if (!eligible.driverIds.some((id) => String(id) === String(driverId))) continue;
            requests.push(await batchRequestPayload(batch));
        }
        res.json({ success: true, requests });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Reject a pickup request: it is not offered to this driver again (others still see it) ────────────────────────
router.post('/reject-batch', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { batchId } = req.body || {};
        if (!batchId) return res.status(400).json({ success: false, message: 'batchId is required' });
        await CollectionBatch.updateOne({ batchId, driverId: null, status: 'pending' }, { $addToSet: { rejectedBy: req.user.userId || req.user._id } });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post('/accept-batch', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { batchId } = req.body;
        if (!batchId) return res.status(400).json({ success: false, message: 'batchId is required' });

        const driver = await FoodDeliveryPartner.findById((req.user.userId || req.user._id));
        if (!driver) return res.status(404).json({ success: false, message: 'Driver profile not found' });

        // Only a driver who accepted this vendor's zone and slot may take an unassigned pickup.
        const target = await CollectionBatch.findOne({ batchId }).select('vendorId deliveryDate deliverySlot').lean();
        if (target) {
            const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
            const { driversForPickup } = await import('../delivery/driverAssignment.service.js');
            const vendor = await FoodRestaurant.findById(target.vendorId).select('zoneId serviceZone').lean();
            const eligible = await driversForPickup({ vendor, date: target.deliveryDate, slotKey: target.deliverySlot });
            if (!eligible.driverIds.some((id) => String(id) === String(driver._id))) {
                return res.status(403).json({ success: false, code: 'NOT_ASSIGNED', message: 'This pickup is not in a zone and slot you are assigned to' });
            }
        }

        // Generate 4-digit OTP for the vendor to verify this driver
        const otp = String(Math.floor(1000 + crypto.randomInt(9000))).padStart(4, '0');

        // Claimed in ONE step: with several drivers seeing the same request (push, pop-up and polling), exactly one wins.
        const batch = await CollectionBatch.findOneAndUpdate(
            { batchId, driverId: null, status: 'pending' },
            { $set: { driverId: (req.user.userId || req.user._id), status: 'driver_assigned', assignedAt: new Date(), pinAttempts: 0 } },
            { new: true }
        );
        if (batch) {
            const { setCollectionPin } = await import('../delivery/collectionBatch.model.js');
            setCollectionPin(batch, otp);
            await batch.save();
        }
        if (!batch) {
            const exists = await CollectionBatch.exists({ batchId });
            return res.status(exists ? 400 : 404).json({ success: false, code: exists ? 'TAKEN' : undefined, message: exists ? 'Batch already assigned to another driver' : 'Batch not found' });
        }

        // Update orders inside the batch (if needed, assign driverId)
        await DMBDailyOrder.updateMany(
            { _id: { $in: batch.orderIds } },
            { $set: { 'dispatch.deliveryPartnerId': (req.user.userId || req.user._id) } }
        );
        await assignPantryDriver(batch.orderIds, (req.user.userId || req.user._id));

        const io = getIO();
        if (io) {
            const batchPayload = {
                batchId: batch.batchId,
                driver: {
                    _id: driver._id,
                    name: driver.name,
                    phone: driver.phone,
                    vehicleNumber: driver.vehicleNumber,
                    profilePhoto: driver.profilePhoto
                },
                driverName: driver.name,
                driverPhone: driver.phone,
                driverPhoto: driver.profilePhoto,
                driverVehicle: driver.vehicleNumber,
                otp,
                boxCount: batch.boxCount || batch.orderIds.length,
                totalOrders: batch.boxCount || batch.orderIds.length,
                slot: batch.deliverySlot,
                status: 'driver_assigned'
            };

            // Notify vendor on both rooms (vendor_${vendorId} and restaurant:${vendorId})
            io.to(`vendor_${batch.vendorId}`).emit('batch_accepted', batchPayload);
            io.to(`restaurant:${String(batch.vendorId)}`).emit('batch_accepted', batchPayload);

            // Clear modal from other drivers
            io.emit('remove_delivery_request', { batchId: batch.batchId });
        }

        notifyDriverOfRouteUpdate((req.user.userId || req.user._id));

        res.json({ 
            success: true, 
            message: 'Batch accepted successfully', 
            batch: {
                batchId: batch.batchId,
                vendorId: batch.vendorId,
                boxCount: batch.boxCount,
                otp
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Confirm Payment (QR or Cash) ──────────────────────────────────────────
router.post('/confirm-payment', authMiddleware, requireRoles('DELIVERY_PARTNER'), async (req, res) => {
    try {
        const { orderId, method } = req.body;
        const driverId = req.user.userId || req.user._id;

        const { DMBDailyOrder } = await import('../subscription/dmb.dailyOrder.model.js');
        const { FoodOrder } = await import('../../food/orders/models/order.model.js');
        const { FoodDeliveryPartner } = await import('../../food/delivery/models/deliveryPartner.model.js');

        const { settleMealDelivery, settlePantryDelivery, EarningsError } = await import('../delivery/driverEarnings.service.js');
        const earningsReply = (err) => res.status(err.statusCode || 400).json({ success: false, code: err.code, message: err.message });

        // A pantry bag is identified by its delivery id; the driver earns the rate for its zone and slot once per bag.
        const pantry = await findPantryDelivery(orderId);
        if (pantry) {
            const { delivery } = pantry;
            if (!delivery.driverId || String(delivery.driverId) !== String(driverId)) return res.status(403).json({ success: false, message: 'This delivery is not assigned to you' });
            if (delivery.status !== 'delivered') return res.status(409).json({ success: false, message: 'Deliver the bag before confirming payment' });
            try {
                const paid = await settlePantryDelivery({ deliveryId: orderId, driverId });
                return res.json({ success: true, riderEarning: paid.riderEarning, breakdown: paid, message: 'Payment confirmed successfully' });
            } catch (err) {
                if (err instanceof EarningsError) return earningsReply(err);
                throw err;
            }
        }

        // A subscription / single-meal order is paid by the rate table; a legacy food order keeps its own fee.
        const dmbOrder = await DMBDailyOrder.findById(orderId).select('dispatch paymentConfirmed').lean();
        if (dmbOrder) {
            if (!dmbOrder.dispatch?.deliveryPartnerId || String(dmbOrder.dispatch.deliveryPartnerId) !== String(driverId)) return res.status(403).json({ success: false, message: 'This delivery is not assigned to you' });
            try {
                const paid = await settleMealDelivery({ orderId, driverId, method });
                return res.json({ success: true, riderEarning: paid.riderEarning, breakdown: paid, message: 'Payment confirmed successfully' });
            } catch (err) {
                if (err instanceof EarningsError) return earningsReply(err);
                throw err;
            }
        }

        // Check if it has already been paid/confirmed to prevent double earnings
        let order = await DMBDailyOrder.findById(orderId);
        let isFoodOrder = false;
        
        if (!order) {
            order = await FoodOrder.findById(orderId);
            isFoodOrder = true;
        }

        if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
        if (order.paymentConfirmed) {
            return res.status(400).json({ success: false, message: 'Payment already confirmed for this order' });
        }

        // The driver earns the order's own fee when it already has one, otherwise the fee admin configured. There is no
        // built-in default: without a configured fee nothing is credited and admin is told to set it.
        const riderEarning = Number(order.riderEarning) > 0 ? Number(order.riderEarning) : await configuredDriverFee();
        if (!riderEarning) {
            import('../platform/platformConfig.service.js')
                .then((m) => m.raiseAdminAlert({
                    type: 'driver_fee_missing', severity: 'critical',
                    title: 'Driver delivery fee is not configured',
                    message: 'A driver could not be credited for a delivery because no delivery fee per order is set. Set it in Fee Settings.',
                    entityType: 'DMBDailyOrder', entityId: orderId, link: '/admin/food/fee-settings', dedupeKey: 'driver-fee-missing'
                }))
                .catch(() => {});
            return res.status(409).json({ success: false, code: 'DRIVER_FEE_NOT_SET', message: 'The delivery fee for drivers is not configured yet. Admin has been told; please try again later.' });
        }

        // Apply earning to driver
        await FoodDeliveryPartner.findByIdAndUpdate(driverId, {
            $inc: {
                earningsToday: riderEarning,
                deliveriesToday: 1
            }
        });

        // If Cash, update payment status so COD wallet reflects it
        if (isFoodOrder) {
            const updateDoc = { paymentConfirmed: true, riderEarning };
            if (method === 'CASH' && order.payment?.method === 'cash') {
                updateDoc['payment.status'] = 'paid';
            }
            await FoodOrder.findByIdAndUpdate(orderId, { $set: updateDoc });
        } else {
            // For DMB Orders
            await DMBDailyOrder.findByIdAndUpdate(orderId, { $set: { paymentConfirmed: true, riderEarning, paymentMethod: method } });
        }

        res.json({ success: true, riderEarning, message: 'Payment confirmed successfully' });
    } catch (err) {
        console.error("Confirm payment error:", err);
        res.status(400).json({ success: false, message: err.message });
    }
});

export default router;

