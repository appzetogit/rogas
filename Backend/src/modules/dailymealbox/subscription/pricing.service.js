import mongoose from 'mongoose';
import { vendorHasValidLocation } from '../zones/zoneGeo.service.js';
import { platformFee as currentPlatformFee, vatForZone } from '../platform/fees.service.js';
import { VendorSubscriptionPlan } from './vendorSubscriptionPlan.model.js';
import { DMBSubscription } from './subscription.model.js';
import { DMBMealPlan } from '../mealplan/mealPlan.model.js';
import { FoodRestaurant } from '../../food/restaurant/models/restaurant.model.js';
import { buildPeriod, cycleFromPlanDuration, cleanDaySlots, cleanWeekdays, DAY_PRESETS, deliveriesOn, deliveryWeekdays, planWeekdays } from './schedule.js';
import { getControl, cityIdForZone } from '../platform/platformConfig.service.js';
import { holidaySetForCity } from '../platform/holiday.service.js';
import { deliveryFeeFor } from '../platform/zoneFee.js';
import { coveredDeliveryKeys, coveredCrossZoneKeys, deliveryKey } from './deliveryBundling.js';
import { crossZoneFeasibility } from '../delivery/hub.service.js';
import { offeredSlots } from '../deliverySlot/deliverySlot.service.js';
import { assertCapacity, describeCutoff, earliestOpenDate, enabledVendorTypes, vendorCutoff, VendorTypeError } from '../platform/vendorTypeRules.js';
import { addDays, dateOnlyFromStr, localToday, storageDateStr, zonedInstant } from '../../../utils/platformTime.js';
import { platformCurrencySync } from '../../payments/payments.settings.js';

/**
 * Authoritative subscription pricing (server-side quote).
 *
 * The browser shows this quote and the checkout charges exactly this amount — the client never computes the price.
 * Covers every plan shape in the amendment: weekly / fortnightly (alternate weeks) / monthly / annual (ACM-149),
 * custom delivery days (ACM-146), per-day slots (ACM-147), max slots per day (ACM-148), trial week (ACM-150),
 * Family Box (ACM-172), Smart Rotation (ACM-178–181), zone delivery fee (ACM-157) and platform holidays.
 */

export class QuoteError extends Error {
    constructor(message, code = 'QUOTE_INVALID', statusCode = 400, details = undefined) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
        this.details = details;
    }
}

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const oid = (v) => (v && mongoose.Types.ObjectId.isValid(String(v)) ? String(v) : null);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ROTATION_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444'];

/** The zones a vendor delivers to (Gap X): its own zone plus any extra delivery zones ("Zones served"). */
export const servedZoneIds = (vendor) => {
    const list = (vendor?.deliveryZoneIds || []).map(String).filter(Boolean);
    const own = vendor?.zoneId ? String(vendor.zoneId?._id || vendor.zoneId) : null;
    return [...new Set([...(own ? [own] : []), ...list])];
};
export const vendorServesZone = (vendor, zoneId) => !zoneId || servedZoneIds(vendor).includes(String(zoneId));

/** Never had an activated subscription and never had a trial → eligible for the first-week offer (ACM-150). */
export const isTrialEligible = async (userId) => {
    if (!userId) return false;
    const prior = await DMBSubscription.exists({
        userId,
        $or: [{ status: { $in: ['active', 'paused', 'cancelled', 'expired'] } }, { isTrial: true, status: { $ne: 'pending_payment' } }]
    });
    if (prior) return false;
    try {
        const { PaymentTransaction } = await import('../../payments/payments.models.js');
        const paid = await PaymentTransaction.exists({ ownerId: userId, purpose: 'subscription', status: { $in: ['paid', 'partially_refunded', 'refunded'] } });
        return !paid;
    } catch {
        return true;
    }
};

/** Slots the customer already holds on each weekday (other live subscriptions), for the ACM-148 limit. */
const existingSlotsByDay = async (userId, { excludeIds = [], from }) => {
    if (!userId) return {};
    const subs = await DMBSubscription.find({
        userId,
        _id: { $nin: excludeIds.filter(Boolean) },
        status: { $in: ['active', 'paused', 'pending_payment'] },
        $or: [{ endDate: null }, { endDate: { $gt: from } }]
    }).lean();
    const byDay = {};
    for (const sub of subs) {
        if (sub.status === 'pending_payment' && Date.now() - new Date(sub.createdAt).getTime() > 60 * 60_000) continue; // abandoned checkout
        for (const day of deliveryWeekdays(sub)) {
            const probe = { ...sub, startDate: null, endDate: null };
            const keys = new Set();
            // Look at one concrete date of that weekday to resolve per-day / family slots.
            const date = addDays(from, (day - from.getUTCDay() + 7) % 7);
            for (const d of deliveriesOn({ ...probe, deliveryPattern: 'every_week' }, date, { ignoreBounds: true })) keys.add(d.slot);
            byDay[day] = new Set([...(byDay[day] || []), ...keys]);
        }
    }
    return byDay;
};

const loadMeals = async (ids) => {
    const docs = await DMBMealPlan.find({ _id: { $in: ids } }).lean();
    return new Map(docs.map((d) => [String(d._id), d]));
};

/**
 * Earliest allowed start date: TODAY while the order cut-off of every chosen slot is still ahead (cut-off = slot start
 * minus its order-cut-off hours, at least 1 h — the same rule single-meal orders use), otherwise TOMORROW.
 */
export const earliestStartDate = (slotKeys, offeredMap, now = new Date()) => {
    const today = localToday(now);
    const tomorrow = addDays(today, 1);
    if (!slotKeys.length) return tomorrow;
    const todayStr = storageDateStr(today);
    const open = slotKeys.every((key) => {
        const slot = offeredMap.get(key);
        if (!slot?.startTime) return false;
        const deadline = zonedInstant(todayStr, slot.startTime).getTime() - Math.max(1, Number(slot.orderCutoffHours) || 0) * 3600_000;
        return now.getTime() < deadline;
    });
    return open ? today : tomorrow;
};

/*
 * input: { subscriptionPlanId, vendorId, zoneId, startDate, subscriptionType ('dedicated'|'rotation'),
 *          meals: [{ mealPlanId, quantity }], deliverySlots: [...], deliveryDays ('custom' to use deliveryDaysList),
 *          deliveryDaysList: [0..6], daySlots: { "1": ["lunch"] }, familyBox: { members: [{ label, meals, slots }] },
 *          rotation: [{ vendorId, mealPlanId, quantity, days }], replacesSubscriptionId }
 */
export const quoteSubscription = async (input = {}, { userId = null, coupon: couponCtx = null } = {}) => {
    const plan = oid(input.subscriptionPlanId) ? await VendorSubscriptionPlan.findById(input.subscriptionPlanId).lean() : null;
    if (!plan || plan.status !== 'active') throw new QuoteError('This subscription plan is no longer available', 'PLAN_UNAVAILABLE');
    const cycle = cycleFromPlanDuration(plan.duration);
    const zoneId = oid(input.zoneId);
    if (!zoneId) throw new QuoteError('Choose your delivery zone first', 'ZONE_REQUIRED');
    const cityId = await cityIdForZone(zoneId);
    const ctx = { cityId };
    const [customDays, perDay, maxPerDay, annual, trial, fortnight, family, rotationCfg, rotMax, rotTypes, rotMinDays, weekend] = await Promise.all([
        getControl('customDaySelection', ctx), getControl('perDaySlots', ctx), getControl('maxSlotsPerDay', ctx),
        getControl('annualPlan', ctx), getControl('trialOffer', ctx), getControl('fortnightlyPlan', ctx),
        getControl('familyBox', ctx), getControl('smartRotation', ctx), getControl('rotationMaxMakers', ctx),
        getControl('rotationVendorTypes', ctx), getControl('rotationMinDaysPerMaker', ctx), getControl('weekendDelivery', ctx)
    ]);
    if (cycle === 'annual' && !annual.enabled) throw new QuoteError('Annual plans are not available in your area', 'FEATURE_DISABLED');
    if (cycle === 'fortnightly' && !fortnight.enabled) throw new QuoteError('Fortnightly plans are not available in your area', 'FEATURE_DISABLED');

    const isRotation = input.subscriptionType === 'rotation';
    const isFamily = Boolean(input.familyBox?.members?.length);
    if (isRotation && !rotationCfg.enabled) throw new QuoteError('Smart Rotation is not available in your area', 'FEATURE_DISABLED');
    if (isFamily && !family.enabled) throw new QuoteError('Family Box is not available in your area', 'FEATURE_DISABLED');
    if (isRotation && isFamily) throw new QuoteError('A Family Box cannot be combined with Smart Rotation');

    // ── Days ──────────────────────────────────────────────────────────────────────────────────────────
    // The vendor chose the plan's weekdays; a customer picking their own days can only pick among those.
    const planDays = planWeekdays(plan);
    let deliveryDays = plan.deliveryDays === 'custom' ? 'custom' : plan.deliveryDays === 'full_week' ? 'full_week' : 'mon_fri';
    let deliveryDaysList = deliveryDays === 'custom' ? planDays : undefined;
    if (input.deliveryDays === 'custom' || isRotation) {
        deliveryDaysList = cleanWeekdays(input.deliveryDaysList);
        if (!deliveryDaysList.length) throw new QuoteError('Select at least one delivery day');
        // Exactly the plan's own days (e.g. a renewal of a custom-days plan) is not the customer choosing days.
        const samePlanDays = deliveryDaysList.join(',') === planDays.join(',');
        if (!isRotation && !customDays.enabled && !samePlanDays) throw new QuoteError('Choosing individual delivery days is not available in your area', 'FEATURE_DISABLED');
        if (!isRotation) {
            const outside = deliveryDaysList.filter((d) => !planDays.includes(d));
            if (outside.length) throw new QuoteError(`This plan does not deliver on ${outside.map((d) => DAY_NAMES[d]).join(', ')}`, 'PLAN_DAYS');
        }
        deliveryDays = 'custom';
    }
    const weekdays = deliveryDays === 'custom' ? deliveryDaysList : DAY_PRESETS[deliveryDays];

    // ── Slots ─────────────────────────────────────────────────────────────────────────────────────────
    const offered = await offeredSlots({ cityId, weekend });
    const offeredMap = new Map(offered.map((s) => [s.key, s]));
    const assertOffered = (key) => {
        if (!offeredMap.has(key)) throw new QuoteError(`The "${key}" delivery slot is not available in your area`, 'SLOT_UNAVAILABLE');
    };
    let deliverySlots = [...new Set((input.deliverySlots || []).map(String).filter(Boolean))];
    let daySlots;
    if (input.daySlots && Object.keys(input.daySlots).length) {
        if (!perDay.enabled) throw new QuoteError('Different slots per day are not available in your area', 'FEATURE_DISABLED');
        daySlots = cleanDaySlots(input.daySlots);
        for (const day of weekdays) {
            if (!daySlots?.[String(day)]?.length) throw new QuoteError(`Choose a delivery slot for ${DAY_NAMES[day]}`);
        }
        for (const key of Object.keys(daySlots)) if (!weekdays.includes(Number(key))) delete daySlots[key];
        Object.values(daySlots).flat().forEach(assertOffered);
        deliverySlots = [...new Set(Object.values(daySlots).flat())];
    }
    let familyMembers;
    if (isFamily) {
        const max = Number(family.maxMembers) || 4;
        familyMembers = input.familyBox.members.map((m, i) => ({
            label: String(m.label || `Person ${i + 1}`).trim().slice(0, 40),
            meals: (m.meals || []).filter((x) => oid(x.mealPlanId)).map((x) => ({ mealPlanId: String(x.mealPlanId), quantity: Math.max(1, Math.min(5, Number(x.quantity) || 1)) })),
            slots: [...new Set((m.slots || []).map(String))]
        }));
        if (familyMembers.length < 2 || familyMembers.length > max) throw new QuoteError(`A Family Box is for 2 to ${max} people`);
        familyMembers.forEach((m) => {
            if (!m.meals.length) throw new QuoteError(`Choose a meal for ${m.label}`);
            if (!m.slots.length) throw new QuoteError(`Choose at least one slot for ${m.label}`);
            m.slots.forEach(assertOffered);
        });
        deliverySlots = [...new Set(familyMembers.flatMap((m) => m.slots))];
    }
    if (!deliverySlots.length) throw new QuoteError('Choose at least one delivery slot');
    deliverySlots.forEach(assertOffered);

    // ── Start date ────────────────────────────────────────────────────────────────────────────────────
    let earliest = earliestStartDate(deliverySlots, offeredMap);
    let startDate = input.startDate ? dateOnlyFromStr(String(input.startDate)) : earliest;
    if (!startDate) throw new QuoteError('Invalid start date');
    if (startDate < earliest) {
        throw new QuoteError(
            storageDateStr(earliest) === storageDateStr(localToday())
                ? 'The start date cannot be in the past'
                : "Today's order cut-off for your delivery slot has passed. The earliest start date is tomorrow.",
            'START_TOO_EARLY', 400, { earliestStartDate: storageDateStr(earliest) }
        );
    }
    if (startDate > addDays(localToday(), 120)) throw new QuoteError('The start date can be at most 120 days ahead');

    // ── Makers & meals ────────────────────────────────────────────────────────────────────────────────
    let rotation;
    let vendorId = oid(input.vendorId);
    let meals = (input.meals || []).filter((m) => oid(m.mealPlanId)).map((m) => ({ mealPlanId: String(m.mealPlanId), quantity: Math.max(1, Math.min(10, Number(m.quantity) || 1)) }));
    if (isRotation) {
        rotation = (input.rotation || []).map((r) => ({
            vendorId: oid(r.vendorId), mealPlanId: oid(r.mealPlanId), quantity: Math.max(1, Math.min(5, Number(r.quantity) || 1)), days: cleanWeekdays(r.days)
        }));
        const maxMakers = Math.max(2, Number(rotMax.value) || 5);
        if (rotation.length < 2) throw new QuoteError('A rotation needs at least 2 makers');
        if (rotation.length > maxMakers) throw new QuoteError(`A rotation can include at most ${maxMakers} makers`);
        if (rotation.some((r) => !r.vendorId || !r.mealPlanId)) throw new QuoteError('Choose a meal for every maker in your rotation');
        if (new Set(rotation.map((r) => r.vendorId)).size !== rotation.length) throw new QuoteError('Each maker can appear only once in a rotation');
        const minDays = Math.max(1, Number(rotMinDays.value) || 1);
        const seen = new Set();
        for (const r of rotation) {
            if (r.days.length < minDays) throw new QuoteError(`Each maker needs at least ${minDays} day(s) in your rotation`);
            for (const d of r.days) {
                if (seen.has(d)) throw new QuoteError(`${DAY_NAMES[d]} is assigned to two makers`);
                seen.add(d);
            }
        }
        const union = [...seen].sort((a, b) => a - b);
        if (union.join(',') !== weekdays.join(',')) throw new QuoteError('Every delivery day must be assigned to exactly one maker');
        vendorId = rotation[0].vendorId;
        meals = [{ mealPlanId: rotation[0].mealPlanId, quantity: rotation[0].quantity }];
    }
    if (!vendorId) throw new QuoteError('Choose a maker');

    const mealIds = [...new Set([
        ...meals.map((m) => m.mealPlanId),
        ...(familyMembers || []).flatMap((m) => m.meals.map((x) => x.mealPlanId)),
        ...(rotation || []).map((r) => r.mealPlanId)
    ])];
    if (!mealIds.length) throw new QuoteError('Choose a meal');
    const mealMap = await loadMeals(mealIds);
    const vendorIds = [...new Set([vendorId, ...(rotation || []).map((r) => r.vendorId)])];
    // A plan a vendor created belongs to that vendor's menu (in a rotation: to one of its makers). Old platform plans
    // (no vendorId) can still be used by everybody.
    if (plan.vendorId && !vendorIds.includes(String(plan.vendorId))) throw new QuoteError('This plan belongs to another maker. Choose one of the plans this maker offers.', 'PLAN_VENDOR_MISMATCH');
    const vendors = await FoodRestaurant.find({ _id: { $in: vendorIds } }).select('restaurantName status vendorType zoneId location deliveryZoneIds vacationMode isAcceptingOrders deliveryWeekdays cookTrack track1Paused orderCutoff dailyCapacity').lean();
    const vendorMap = new Map(vendors.map((v) => [String(v._id), v]));
    const crossZone = { vendors: new Set(), surchargePln: 0 };
    // ACM-180 rotation types, minus any type switched off in this city (ACM-191).
    const enabledTypes = await enabledVendorTypes(ctx);
    const allowedTypes = (rotTypes.allowed || []).filter((t) => enabledTypes.includes(t));
    const { blockedCookIds } = await import('../legal/legal.service.js');
    const blockedCooks = await blockedCookIds(vendors);
    for (const id of vendorIds) {
        const v = vendorMap.get(id);
        if (!v || v.status !== 'approved' || blockedCooks.has(id)) throw new QuoteError('This maker is not available', 'VENDOR_UNAVAILABLE');
        if (!vendorServesZone(v, zoneId)) {
            // Another zone: only through a hub, and only if the food can get there in time for every slot the customer chose.
            for (const key of deliverySlots) {
                const f = await crossZoneFeasibility({ vendor: v, customerZoneId: zoneId, slotKey: key });
                // No switch, no hub, or another city: for the customer the maker simply does not deliver to them.
                const plain = ['CROSS_ZONE_DISABLED', 'NO_HUB', 'DIFFERENT_CITY'].includes(f.code);
                if (!f.ok) throw new QuoteError(plain ? `${v.restaurantName} does not deliver to your zone` : `${v.restaurantName}: ${f.reason}`, plain ? 'ZONE_MISMATCH' : `CROSS_ZONE_${f.code}`);
                crossZone.surchargePln = f.surchargePln;
            }
            crossZone.vendors.add(id);
        }
        if (!(await vendorHasValidLocation(v))) throw new QuoteError(`${v.restaurantName} is not available right now (its kitchen location is not set up correctly).`, 'VENDOR_LOCATION_INVALID');
        if (isRotation && v.vendorType && !allowedTypes.includes(v.vendorType)) throw new QuoteError(`${v.restaurantName} cannot be part of a rotation`, 'ROTATION_TYPE');
        // A vendor's own plan already says which days it delivers; the vendor-wide weekdays only limit rotations and
        // the old platform plans.
        const vendorDays = (isRotation || !plan.vendorId) && Array.isArray(v.deliveryWeekdays) && v.deliveryWeekdays.length ? v.deliveryWeekdays : null;
        const mustCover = isRotation ? rotation.find((r) => r.vendorId === id).days : weekdays;
        if (vendorDays) {
            const missing = mustCover.filter((d) => !vendorDays.includes(d));
            if (missing.length) throw new QuoteError(`${v.restaurantName} does not deliver on ${missing.map((d) => DAY_NAMES[d]).join(', ')}`, 'VENDOR_DAYS');
        }
    }
    // Vendor-type cutoff (PRD §13.7): a maker that closes orders days ahead (catering: 2 days before, 18:00) cannot
    // start delivering before its first open day.
    for (const id of vendorIds) {
        const open = await earliestOpenDate(vendorMap.get(id));
        if (open <= earliest) continue;
        earliest = open;
        if (!input.startDate) startDate = open;
        else if (startDate < open) {
            const v = vendorMap.get(id);
            const cutoff = await vendorCutoff(v);
            throw new QuoteError(
                `${v.restaurantName} closes orders ${describeCutoff(cutoff)}. The earliest start date is ${storageDateStr(open)}.`,
                'START_TOO_EARLY', 400, { earliestStartDate: storageDateStr(open) }
            );
        }
    }
    const mealVendor = (mid) => String(mealMap.get(mid)?.vendorId || '');
    for (const mid of mealIds) {
        const meal = mealMap.get(mid);
        if (!meal || meal.status !== 'active') throw new QuoteError('A selected meal is no longer available', 'MEAL_UNAVAILABLE');
    }
    meals.forEach((m) => { if (mealVendor(m.mealPlanId) !== vendorId) throw new QuoteError('A selected meal belongs to another maker'); });
    (familyMembers || []).forEach((fm) => fm.meals.forEach((m) => { if (mealVendor(m.mealPlanId) !== vendorId) throw new QuoteError('Family Box meals must all come from the same maker'); }));
    (rotation || []).forEach((r) => {
        if (mealVendor(r.mealPlanId) !== r.vendorId) throw new QuoteError('A rotation meal does not belong to its maker');
        r.pricePerDay = mealMap.get(r.mealPlanId).pricePerDay;
    });

    // ── Schedule ──────────────────────────────────────────────────────────────────────────────────────
    const draft = {
        startDate, deliveryDays, deliveryDaysList, daySlots, deliverySlots, deliverySlot: deliverySlots[0],
        deliveryPattern: cycle === 'fortnightly' ? 'alternate_weeks' : 'every_week',
        vendorId, meals, subscriptionType: isRotation ? 'rotation' : 'dedicated', rotation,
        familyBox: isFamily ? { enabled: true, members: familyMembers } : undefined
    };
    const holidays = await holidaySetForCity(cityId);
    let period = buildPeriod(draft, { cycle, slotDefs: offered, holidays });
    // The period counts from the first delivery day (see buildPeriod); rebuild so every later rule (fortnight weeks, trial
    // window, slots already booked) uses that same start.
    if (period.startDate && storageDateStr(period.startDate) !== storageDateStr(draft.startDate)) {
        draft.startDate = period.startDate;
        period = buildPeriod(draft, { cycle, slotDefs: offered, holidays });
    }
    if (!period.dates.length) throw new QuoteError('None of your chosen days and slots deliver in this period — pick other days or slots', 'NO_DELIVERIES');

    // Daily capacity per maker (PRD §13.6, ≤ the vendor type's maximum): "Fully booked" when a day would go over it.
    for (const id of vendorIds) {
        const need = new Map();
        for (const { date, deliveries } of period.dates) {
            for (const dv of deliveries) {
                if (String(dv.vendorId) !== id) continue;
                const key = storageDateStr(date);
                need.set(key, (need.get(key) || 0) + dv.meals.reduce((n, m) => n + (Number(m.quantity) || 1), 0));
            }
        }
        try {
            await assertCapacity(vendorMap.get(id), need);
        } catch (err) {
            if (err instanceof VendorTypeError) throw new QuoteError(err.message, err.code, 409, err.details);
            throw err;
        }
    }

    // ACM-148: max concurrent slots per day across the customer's subscriptions.
    const maxSlots = Math.max(1, Number(maxPerDay.value) || 1);
    const existing = await existingSlotsByDay(userId, { excludeIds: [input.replacesSubscriptionId], from: period.startDate });
    for (const day of weekdays) {
        const newKeys = new Set(period.dates.filter((x) => x.date.getUTCDay() === day).flatMap((x) => x.deliveries.map((dv) => dv.slot)));
        const total = new Set([...(existing[day] || []), ...newKeys]).size;
        if (total > maxSlots) {
            throw new QuoteError(maxSlots === 1
                ? `You can have only one delivery slot per day (${DAY_NAMES[day]} already has one)`
                : `You can have at most ${maxSlots} delivery slots per day (${DAY_NAMES[day]})`, 'MAX_SLOTS_PER_DAY');
        }
    }

    // ── Prices ────────────────────────────────────────────────────────────────────────────────────────
    const feeBySlot = {};
    for (const key of deliverySlots) feeBySlot[key] = await deliveryFeeFor({ zoneId, slotKey: key });
    const deliveryFee = feeBySlot[deliverySlots[0]].fee; // the first slot's fee, for screens that show one number
    const feeSource = feeBySlot[deliverySlots[0]].source;
    // One delivery fee per slot: days and slots the customer already has a delivery for (bought earlier) cost no second fee.
    const replaced = oid(input.replacesSubscriptionId) ? await DMBSubscription.findById(input.replacesSubscriptionId).select('createdAt feeSeniorityAt').lean() : null;
    const feeSeniorityAt = replaced ? new Date(replaced.feeSeniorityAt || replaced.createdAt) : new Date();
    const covered = await coveredDeliveryKeys({
        userId, zoneId, dates: period.dates.map((x) => storageDateStr(x.date)),
        excludeSubscriptionIds: [input.replacesSubscriptionId], before: feeSeniorityAt
    });
    const waived = new Set();
    // Flat cross-zone surcharge: once per slot that has an item coming through a hub, never per vendor, and never discounted.
    const crossKeys = new Set();
    for (const { date, deliveries } of period.dates) for (const dv of deliveries) if (crossZone.vendors.has(String(dv.vendorId))) crossKeys.add(deliveryKey(date, dv.slot));
    const alreadyCross = await coveredCrossZoneKeys({ userId, dates: period.dates.map((x) => storageDateStr(x.date)), excludeSubscriptionIds: [input.replacesSubscriptionId], before: feeSeniorityAt });
    const surchargeKeys = [...crossKeys].filter((k) => !alreadyCross.has(k)).sort();
    const surcharge = r2(surchargeKeys.length * crossZone.surchargePln);
    // VAT comes from the city of the delivery zone (Fee Management), never from the plan.
    let vat;
    try {
        vat = await vatForZone({ zoneId });
    } catch (err) {
        throw new QuoteError(err.message, 'VAT_NOT_SET');
    }
    const foodVatRate = Number(vat.foodVat) || 0;
    const deliveryVatRate = Number(vat.deliveryVat) || 0;
    const familyPct = isFamily ? Math.max(0, Math.min(50, Number(family.discountPct) || 0)) : 0;
    const annualPct = cycle === 'annual' ? Math.max(0, Math.min(50, Number(annual.discountPct) || 0)) : 0;
    const planPct = Math.max(0, Math.min(50, Number(plan.discountPercent) || 0)); // the vendor's own plan discount

    const trialWindowEnd = addDays(period.startDate, 7);
    let trialPct = 0;
    let trialEligible = false;
    if (trial.enabled && cycle !== 'one_day') {
        trialEligible = await isTrialEligible(userId);
        if (trialEligible) trialPct = Math.max(0, Math.min(100, Number(trial.discountPct) || 0));
    }
    const unitPrices = Object.fromEntries(mealIds.map((id) => [id, mealMap.get(id).pricePerDay]));

    const priceOne = (date, dv, pct) => {
        const food = dv.meals.reduce((s, m) => s + (unitPrices[String(m.mealPlanId)] || 0) * (m.quantity || 1), 0);
        const foodAfterFamily = food * (1 - familyPct / 100);
        const foodAfterPlan = foodAfterFamily * (1 - planPct / 100);
        const factor = 1 - pct / 100;
        const foodNet = foodAfterPlan * factor;
        const key = deliveryKey(date, dv.slot);
        const feeGross = covered.has(key) ? 0 : feeBySlot[dv.slot].fee;
        const fee = feeGross * factor;
        return { date: storageDateStr(date), slot: dv.slot, vendorId: String(dv.vendorId), food, foodAfterPlan, foodNet, fee, feeGross, key, foodVat: foodNet * foodVatRate / 100, deliveryVat: fee * deliveryVatRate / 100 };
    };

    // Trial min order check uses the undiscounted first week.
    let firstWeekGross = 0;
    for (const { date, deliveries } of period.dates) {
        if (date >= trialWindowEnd) break;
        for (const dv of deliveries) { const p0 = priceOne(date, dv, 0); firstWeekGross += p0.foodNet + p0.feeGross; }
    }
    const trialApplied = trialPct > 0 && firstWeekGross >= (Number(trial.minOrderAmount) || 0);

    const lines = [];
    let foodGross = 0, foodAfterFamily = 0, foodAfterPlanSum = 0, foodNet = 0, deliveryGross = 0, deliveryNet = 0, foodVat = 0, deliveryVat = 0, orders = 0;
    for (const { date, deliveries } of period.dates) {
        const pct = Math.max(annualPct, trialApplied && date < trialWindowEnd ? trialPct : 0);
        for (const dv of deliveries) {
            const p = priceOne(date, dv, pct);
            orders++;
            foodGross += p.food;
            foodAfterFamily += p.food * (1 - familyPct / 100);
            foodAfterPlanSum += p.foodAfterPlan;
            foodNet += p.foodNet;
            deliveryGross += p.feeGross;
            if (covered.has(p.key)) waived.add(p.key);
            deliveryNet += p.fee;
            foodVat += p.foodVat;
            deliveryVat += p.deliveryVat;
        }
    }
    const { resolvePaymentContext } = await import('../../payments/payments.settings.js');
    const { currency } = await resolvePaymentContext({ zoneId });

    // Coupon (ACM-19): a % off the meals after every other discount, before VAT — the same % on every delivery, so
    // daily orders, cash-on-delivery amounts and credits match. For an office order `quantity` is the number of employees
    // and the coupon is priced on the whole order. An unusable code leaves the price as it is and says why.
    let coupon = null;
    let couponFood = 0;
    const couponCode = String(input.couponCode || '').trim();
    if (couponCode) {
        const { priceCoupon, CouponError, normalizeCode } = await import('../coupons/coupon.service.js');
        const kind = couponCtx?.kind === 'office' ? 'office' : 'customer';
        const quantity = Math.max(1, Number(couponCtx?.quantity) || 1);
        try {
            const priced = await priceCoupon({
                code: couponCode, kind, ownerId: kind === 'office' ? couponCtx?.accountId || null : userId,
                cityId, currency, base: foodNet * quantity, excludeRef: couponCtx?.excludeRef || null
            });
            const c = priced.pct / 100;
            couponFood = foodNet * c;
            foodNet -= couponFood;
            foodVat -= foodVat * c; // VAT on the discounted meals
            coupon = { valid: true, ...priced, discount: r2(couponFood), orderDiscount: r2(couponFood * quantity), quantity };
        } catch (err) {
            if (!(err instanceof CouponError)) throw err;
            coupon = { valid: false, code: normalizeCode(couponCode), message: err.message, errorCode: err.code };
        }
    }

    const platformFee = await currentPlatformFee(zoneId);
    const familyDiscount = foodGross - foodAfterFamily;
    const planDiscount = foodAfterFamily - foodAfterPlanSum;
    const periodDiscount = (foodAfterPlanSum - foodNet) + (deliveryGross - deliveryNet);
    lines.push({ key: 'food', label: 'Meals', amount: r2(foodGross) });
    if (familyDiscount > 0.004) lines.push({ key: 'family_discount', label: 'Family Box discount', amount: -r2(familyDiscount) });
    if (planDiscount > 0.004) lines.push({ key: 'plan_discount', label: `Plan discount (${planPct}%)`, amount: -r2(planDiscount) });
    if (periodDiscount > 0.004) lines.push({ key: annualPct > 0 ? 'annual_discount' : 'trial_discount', label: annualPct > 0 ? 'Annual plan discount' : 'First-week trial discount', amount: -r2(periodDiscount) });
    if (couponFood > 0.004) lines.push({ key: 'coupon_discount', label: `Coupon ${coupon.code}`, code: coupon.code, amount: -r2(couponFood) });
    if (foodVat > 0.004) lines.push({ key: 'food_vat', label: `Food VAT (${foodVatRate}%)`, amount: r2(foodVat), rate: foodVatRate });
    lines.push({ key: 'delivery', label: 'Delivery', amount: r2(deliveryGross) });
    if (surcharge > 0) lines.push({ key: 'cross_zone_surcharge', label: 'Cross-zone delivery surcharge', amount: surcharge });
    if (deliveryVat > 0.004) lines.push({ key: 'delivery_vat', label: `Delivery VAT (${deliveryVatRate}%)`, amount: r2(deliveryVat), rate: deliveryVatRate });
    if (platformFee > 0) lines.push({ key: 'platform_fee', label: 'Platform fee (one-time)', amount: r2(platformFee) });
    const surchargeVat = surcharge * deliveryVatRate / 100;
    deliveryVat += surchargeVat;
    const total = r2(foodNet + foodVat + deliveryNet + surcharge + deliveryVat + platformFee);

    const colorOf= (vid) => ROTATION_COLORS[(rotation || []).findIndex((r) => r.vendorId === vid) % ROTATION_COLORS.length] || ROTATION_COLORS[0];

    const result = {
        currency,
        cycle,
        subscriptionPlanId: String(plan._id),
        planName: plan.name,
        zoneId,
        cityId,
        startDate: storageDateStr(period.startDate),
        endDate: storageDateStr(period.endDate), // exclusive: the day after the last day of the period
        lastDate: storageDateStr(addDays(period.endDate, -1)),
        firstDeliveryDate: storageDateStr(period.dates[0].date),
        lastDeliveryDate: storageDateStr(period.dates[period.dates.length - 1].date),
        earliestStartDate: storageDateStr(earliest),
        deliveryDays,
        deliveryDaysList: deliveryDays === 'custom' ? deliveryDaysList : DAY_PRESETS[deliveryDays],
        deliveryPattern: draft.deliveryPattern,
        deliverySlots,
        daySlots,
        subscriptionType: draft.subscriptionType,
        vendorId,
        meals,
        rotation: rotation?.map((r) => ({ ...r, vendorName: vendorMap.get(r.vendorId)?.restaurantName || '', color: colorOf(r.vendorId), subtotal: r2(period.dates.filter((x) => r.days.includes(x.date.getUTCDay())).reduce((s, x) => s + x.deliveries.length * r.pricePerDay * r.quantity, 0)) })),
        familyBox: isFamily ? { enabled: true, members: familyMembers.map((m) => ({ ...m, perDelivery: r2(m.meals.reduce((s, x) => s + unitPrices[x.mealPlanId] * x.quantity, 0)) })) } : undefined,
        deliveryDates: period.dates.length,
        orders,
        unitPrices,
        deliveryFeePerOrder: r2(deliveryFee),
        deliveryFeeSource: feeSource,
        deliveryFeeBySlot: Object.fromEntries(Object.entries(feeBySlot).map(([k, v]) => [k, r2(v.fee)])),
        deliveryFeeWaived: [...waived].sort(),
        deliveryFeeWaivedCount: waived.size,
        crossZone: crossZone.vendors.size > 0,
        crossZoneSurchargePerSlot: crossZone.surchargePln,
        crossZoneKeys: [...crossKeys].sort(),
        crossZoneSurchargeKeys: surchargeKeys,
        feeSeniorityAt: feeSeniorityAt.toISOString(),
        foodVatRate,
        deliveryVatRate,
        applyFoodVatOnMenu: false,
        discounts: { familyPct, annualPct, planPct, couponPct: coupon?.valid ? coupon.pct : 0, trial:{ eligible: trialEligible, applied: trialApplied, pct: trialApplied ? trialPct : 0, endsAt: trialApplied ? storageDateStr(trialWindowEnd) : null, minOrderAmount: Number(trial.minOrderAmount) || 0 } },
        lines,
        coupon,
        totals: { crossZoneSurcharge: surcharge, food: r2(foodNet), foodGross: r2(foodGross), foodVat: r2(foodVat), delivery: r2(deliveryNet), deliveryVat: r2(deliveryVat), platformFee: r2(platformFee), discount: r2(familyDiscount + planDiscount + periodDiscount + couponFood), coupon: r2(couponFood), total },
        preview: period.dates.slice(0, 14).map((x) => ({ date: storageDateStr(x.date), slots: x.deliveries.map((d) => d.slot), vendorId: String(x.deliveries[0]?.vendorId || '') }))
    };
    // What each delivery will cost on its own — priced by the same function that prices the generated daily orders, so
    // a "pay per delivery" (cash) amount shown at checkout is exactly what the driver later collects. Annual plans can
    // never be paid per delivery, so they skip it.
    if (cycle !== 'annual') {
        const asSubscription = subscriptionFieldsFromQuote(result);
        result.deliveryAmounts = period.dates.flatMap(({ date, deliveries }) =>
            deliveries.map((dv) => ({ date: storageDateStr(date), slot: dv.slot, amount: priceDailyOrder(asSubscription, date, dv).totalPrice })));
    }
    return result;
};

/** Price of one generated daily order, using the discounts and unit prices frozen on the subscription. */
export const priceDailyOrder = (sub, date, delivery) => {
    const q = sub.quote || {};
    const unit = q.unitPrices || {};
    const fallbackUnit = Number(sub.pricing?.basePricePerDay) || 0;
    const food = delivery.meals.reduce((s, m) => {
        const price = unit[String(m.mealPlanId)];
        return s + (price !== undefined ? price : fallbackUnit / Math.max(1, (sub.meals || []).length || 1)) * (m.quantity || 1);
    }, 0);
    const familyPct = Number(sub.familyDiscountPct) || 0;
    const inTrial = sub.isTrial && sub.trialEndsAt && new Date(date) < new Date(sub.trialEndsAt);
    const pct = Math.max(Number(sub.annualDiscountPct) || 0, inTrial ? Number(sub.trialDiscountPct) || 0 : 0);
    const factor = 1 - pct / 100;
    const planPct = Number(q.discounts?.planPct) || 0;
    const couponPct = Number(q.discounts?.couponPct) || 0; // the coupon frozen on the subscription (ACM-19)
    const foodCost = r2(food * (1 - familyPct / 100) * (1 - planPct / 100) * factor * (1 - couponPct / 100));
    // One fee per slot: a delivery that rides on another order's trip was quoted without a fee. Older subscriptions have
    // no per-slot table, so their frozen per-day fee applies.
    const waived = (q.deliveryFeeWaived || []).includes(deliveryKey(date, delivery.slot));
    const slotFee = q.deliveryFeeBySlot?.[delivery.slot];
    const baseFee = waived ? 0 : (slotFee !== undefined ? slotFee : (Number(sub.pricing?.deliveryFeePerDay) || 0));
    const surcharge = (q.crossZoneSurchargeKeys || []).includes(deliveryKey(date, delivery.slot)) ? Number(q.crossZoneSurchargePerSlot) || 0 : 0;
    const deliveryFee = r2(baseFee * factor + surcharge);
    const foodVat = Number(sub.pricing?.foodVat) || 0;
    const deliveryVat = Number(sub.pricing?.deliveryVat) || 0;
    const foodVatAmount = r2(foodCost * foodVat / 100);
    const deliveryVatAmount = r2(deliveryFee * deliveryVat / 100);
    return {
        foodCost, foodVat, foodVatAmount, deliveryFee, deliveryVat, deliveryVatAmount, platformFee: 0,
        totalPrice: r2(foodCost + foodVatAmount + deliveryFee + deliveryVatAmount),
        currency: sub.pricing?.currency || platformCurrencySync()
    };
};

/** Fields to persist on the subscription from an accepted quote. */
export const subscriptionFieldsFromQuote = (q) => ({
    subscriptionPlanId: q.subscriptionPlanId,
    billingCycle: q.cycle,
    duration: q.cycle,
    startDate: dateOnlyFromStr(q.startDate),
    endDate: dateOnlyFromStr(q.endDate),
    nextDeliveryDate: dateOnlyFromStr(q.preview[0]?.date || q.startDate),
    billingCycleStart: dateOnlyFromStr(q.startDate),
    deliveryDays: q.deliveryDays,
    deliveryDaysList: q.deliveryDays === 'custom' ? q.deliveryDaysList : undefined,
    deliveryPattern: q.deliveryPattern,
    deliverySlot: q.deliverySlots[0],
    deliverySlots: q.deliverySlots,
    daySlots: q.daySlots,
    subscriptionType: q.subscriptionType,
    vendorId: q.vendorId,
    meals: q.meals,
    mealPlanId: q.meals[0]?.mealPlanId,
    rotation: q.rotation?.map(({ vendorId, mealPlanId, quantity, days, pricePerDay }) => ({ vendorId, mealPlanId, quantity, days, pricePerDay })),
    familyBox: q.familyBox ? { enabled: true, members: q.familyBox.members.map(({ label, meals, slots }) => ({ label, meals, slots })) } : undefined,
    isTrial: q.discounts.trial.applied,
    trialDiscountPct: q.discounts.trial.pct,
    trialEndsAt: q.discounts.trial.endsAt ? dateOnlyFromStr(q.discounts.trial.endsAt) : null,
    annualDiscountPct: q.discounts.annualPct,
    familyDiscountPct: q.discounts.familyPct,
    quote: { ...q, preview: undefined },
    feeSeniorityAt: new Date(q.feeSeniorityAt),
    pricing: {
        basePricePerDay: r2(q.meals.reduce((s, m) => s + (q.unitPrices[m.mealPlanId] || 0) * m.quantity, 0)),
        deliveryFeePerDay: q.deliveryFeePerOrder,
        foodVat: q.foodVatRate,
        deliveryVat: q.deliveryVatRate,
        platformFee: q.totals.platformFee,
        foodVatAmount: q.totals.foodVat,
        deliveryVatAmount: q.totals.deliveryVat,
        platformFeeAmount: q.totals.platformFee,
        applyFoodVatOnMenu: q.applyFoodVatOnMenu,
        totalPerWeek: q.totals.total,
        totalPrice: q.totals.total,
        currency: q.currency
    }
});
