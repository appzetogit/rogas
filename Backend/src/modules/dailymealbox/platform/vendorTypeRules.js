import mongoose from 'mongoose';
import { VENDOR_TYPE_CONTROL } from './acm.registry.js';
import { getControl } from './platformConfig.service.js';
import { addDays, dateOnlyFromStr, localTimeHHMM, localToday, storageDateStr, zonedInstant } from '../../../utils/platformTime.js';
import { logger } from '../../../utils/logger.js';

/**
 * What makes the vendor types different (PRD §13.6, §13.7, §13.10, §21.1, §21.8). Everything else — plans, menus, orders,
 * PINs, drivers, payouts — is the same for every type.
 *
 *   registration   a type can be switched off per city (ACM-191) or have new applications paused (ACM-192)
 *   order cutoff   when a delivery locks: the vendor picks within the type's limits (ACM-193…196). Catering locks
 *                  days ahead (default 2 days before, 18:00) because it cooks in bulk and buys ingredients early.
 *                  It only ever tightens the platform's own locks (today, the slot cut-off, tomorrow after the
 *                  meal-change cut-off), so a short cutoff never opens a delivery the driver plan already counts on.
 *   capacity       total portions per day, ≤ the type's maximum (catering 1000); new orders stop when it is full.
 *   evening digest tomorrow's forecast to the vendor and tomorrow's menu to its subscribers, at the type's time.
 *   commission     per type in Fee Management (fees.service.js commissionPctFor).
 */

export class VendorTypeError extends Error {
    constructor(message, statusCode = 400, code = 'INVALID', details) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

export const VENDOR_TYPE_LABELS = { home_cook: 'Home cook', cloud_kitchen: 'Cloud kitchen', restaurant: 'Restaurant', catering: 'Catering', pantry_shop: 'Pantry shop' };
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const VENDOR_FIELDS = 'restaurantName vendorType zoneId orderCutoff dailyCapacity status';

const vendorCache = new Map(); // id → { at, doc }
const VENDOR_CACHE_MS = 15_000;
export const invalidateVendorRules = (vendorId) => (vendorId ? vendorCache.delete(String(vendorId)) : vendorCache.clear());

/** Accepts a vendor document (with vendorType) or an id. */
const loadVendor = async (vendorOrId) => {
    if (!vendorOrId) return null;
    if (typeof vendorOrId === 'object' && vendorOrId.vendorType !== undefined) return vendorOrId;
    const id = String(vendorOrId._id || vendorOrId);
    if (!mongoose.Types.ObjectId.isValid(id)) return null;
    const hit = vendorCache.get(id);
    if (hit && Date.now() - hit.at < VENDOR_CACHE_MS) return hit.doc;
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const doc = await FoodRestaurant.findById(id).select(VENDOR_FIELDS).lean();
    vendorCache.set(id, { at: Date.now(), doc });
    return doc;
};

const ctxOf = (vendor, ctx) => ctx || (vendor?.zoneId ? { zoneId: vendor.zoneId } : {});

/** The admin's limits for a vendor type (min ≤ max and earliest ≤ latest even if they were typed the wrong way round), or null for a type without them. */
export const typeRules = async (vendorType, ctx = {}) => {
    const key = VENDOR_TYPE_CONTROL[vendorType];
    if (!key) return null;
    const r = await getControl(key, ctx);
    const minDays = Math.min(Number(r.cutoffMinDaysBefore) || 0, Number(r.cutoffMaxDaysBefore) || 0);
    const maxDays = Math.max(Number(r.cutoffMinDaysBefore) || 0, Number(r.cutoffMaxDaysBefore) || 0);
    const [earliestTime, latestTime] = [r.cutoffEarliestTime || '00:00', r.cutoffLatestTime || '23:59'].sort();
    const rules = { vendorType, minDays, maxDays, earliestTime, latestTime, maxDailyCapacity: Math.max(1, Number(r.maxDailyCapacity) || 1), eveningDigestTime: HHMM.test(r.eveningDigestTime) ? r.eveningDigestTime : '20:00' };
    rules.defaultCutoff = clampCutoff(rules, { daysBefore: r.cutoffDefaultDaysBefore, time: r.cutoffDefaultTime });
    return rules;
};

const isSet = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/** A cutoff pulled inside the type's limits; missing parts come from the type's default. */
const clampCutoff = (rules, { daysBefore, time } = {}) => {
    let d = isSet(daysBefore) ? Math.round(Number(daysBefore)) : rules.defaultCutoff?.daysBefore ?? rules.minDays;
    d = Math.min(rules.maxDays, Math.max(rules.minDays, d));
    let t = HHMM.test(time || '') ? time : rules.defaultCutoff?.time || rules.latestTime;
    if (t < rules.earliestTime) t = rules.earliestTime;
    if (t > rules.latestTime) t = rules.latestTime;
    return { daysBefore: d, time: t };
};

/** Minutes between the cutoff and the start of the delivery day — larger = locks earlier (stricter). */
const leadMinutes = ({ daysBefore, time }) => daysBefore * 1440 - (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)));
const stricter = (a, b) => (leadMinutes(a) >= leadMinutes(b) ? a : b);

export const describeCutoff = ({ daysBefore, time }) =>
    daysBefore === 0 ? `on the day at ${time}` : daysBefore === 1 ? `the day before at ${time}` : `${daysBefore} days before at ${time}`;

/**
 * The cutoff in force for a vendor (and, for 24 h after the vendor changed it, the stricter of the old and new one),
 * or null for a vendor type without cutoff rules (pantry shops).
 */
export const vendorCutoff = async (vendorOrId, { ctx, now = new Date() } = {}) => {
    const vendor = await loadVendor(vendorOrId);
    if (!vendor) return null;
    const rules = await typeRules(vendor.vendorType, ctxOf(vendor, ctx));
    if (!rules) return null;
    const own = vendor.orderCutoff || {};
    const current = clampCutoff(rules, own);
    const pending = own.effectiveFrom && new Date(own.effectiveFrom) > now;
    return pending && own.previous ? stricter(current, clampCutoff(rules, own.previous)) : current;
};

/** The moment a delivery on `date` (YYYY-MM-DD or Date) locks under a cutoff. */
export const cutoffInstant = (date, { daysBefore, time }) => {
    const day = typeof date === 'string' ? dateOnlyFromStr(date) : new Date(storageDateStr(date));
    return zonedInstant(storageDateStr(addDays(day, -daysBefore)), time);
};

/** When a vendor's delivery on `date` locks, or null when its type has no cutoff of its own. */
export const vendorCutoffAt = async (vendorOrId, date, opts = {}) => {
    const cutoff = await vendorCutoff(vendorOrId, opts);
    return cutoff ? cutoffInstant(date, cutoff) : null;
};

/** Why a vendor's delivery on `date` can no longer change (its vendor-type cutoff passed), or null. */
export const vendorLockReason = async (vendorOrId, date, { now = new Date() } = {}) => {
    const vendor = await loadVendor(vendorOrId);
    const cutoff = vendor ? await vendorCutoff(vendor, { now }) : null;
    if (!cutoff || now < cutoffInstant(date, cutoff)) return null;
    return `${vendor.restaurantName || 'This kitchen'} closes orders ${describeCutoff(cutoff)} — this delivery is locked`;
};

/** The first day whose delivery from this vendor is still open (today when the vendor has no cutoff of its own). */
export const earliestOpenDate = async (vendorOrId, { now = new Date() } = {}) => {
    const today = localToday(now);
    const cutoff = await vendorCutoff(vendorOrId, { now });
    if (!cutoff) return today;
    let day = today;
    for (let i = 0; i < 10 && now >= cutoffInstant(day, cutoff); i++) day = addDays(day, 1);
    return day;
};

// ─── Capacity ───────────────────────────────────────────────────────────────────────────────────────────

/** Portions per day the vendor can take: its own number, never above the type's maximum. Null = no limit (pantry). */
export const vendorDailyCapacity = async (vendorOrId, { ctx } = {}) => {
    const vendor = await loadVendor(vendorOrId);
    const rules = vendor ? await typeRules(vendor.vendorType, ctxOf(vendor, ctx)) : null;
    if (!rules) return null;
    const own = Number(vendor.dailyCapacity);
    return own > 0 ? Math.min(own, rules.maxDailyCapacity) : rules.maxDailyCapacity;
};

const ACTIVE_ORDER = { $nin: ['skipped', 'failed'] };
const qtyOf = (meals) => (meals || []).reduce((s, m) => s + (Number(m.quantity) || 1), 0);

/**
 * Portions a vendor has promised per day: orders already created (subscriptions, Select, pre-orders) plus the
 * deliveries of active subscriptions that have no order yet (orders are only generated a day ahead).
 */
export const portionsByDate = async (vendorId, dates) => {
    const keys = [...new Set(dates.map((d) => (typeof d === 'string' ? d : storageDateStr(d))))];
    const out = new Map(keys.map((k) => [k, 0]));
    if (!keys.length) return out;
    const { DMBDailyOrder } = await import('../subscription/dmb.dailyOrder.model.js');
    const { DMBSubscription } = await import('../subscription/subscription.model.js');
    const { deliveriesOn } = await import('../subscription/schedule.js');
    const vid = new mongoose.Types.ObjectId(String(vendorId));
    const orders = await DMBDailyOrder.find({ vendorId: vid, deliveryDate: { $in: keys.map(dateOnlyFromStr) } }).select('subscriptionId deliveryDate deliverySlot status meals').lean();
    const generated = new Set();
    for (const o of orders) {
        const day = storageDateStr(o.deliveryDate);
        if (o.subscriptionId) generated.add(`${o.subscriptionId}|${day}|${o.deliverySlot}`);
        if (!ACTIVE_ORDER.$nin.includes(o.status)) out.set(day, out.get(day) + qtyOf(o.meals));
    }
    const subs = await DMBSubscription.find({ status: 'active', $or: [{ vendorId: vid }, { 'rotation.vendorId': vid }] }).lean();
    for (const sub of subs) {
        for (const day of keys) {
            for (const dv of deliveriesOn(sub, dateOnlyFromStr(day))) {
                if (String(dv.vendorId) !== String(vendorId) || generated.has(`${sub._id}|${day}|${dv.slot}`)) continue;
                out.set(day, out.get(day) + qtyOf(dv.meals));
            }
        }
    }
    return out;
};

/** Throws "fully booked" when adding `need` (Map day → portions) would take the vendor over its daily capacity. */
export const assertCapacity = async (vendorOrId, need) => {
    const vendor = await loadVendor(vendorOrId);
    const cap = vendor ? await vendorDailyCapacity(vendor) : null;
    if (!cap || !need?.size) return;
    const used = await portionsByDate(vendor._id, [...need.keys()]);
    for (const day of [...need.keys()].sort()) {
        if ((used.get(day) || 0) + need.get(day) > cap) {
            throw new VendorTypeError(`${vendor.restaurantName || 'This kitchen'} is fully booked on ${day} — choose another day or maker`, 409, 'VENDOR_FULLY_BOOKED', { date: day, capacity: cap });
        }
    }
};

// ─── Registration (ACM-191 / ACM-192) ───────────────────────────────────────────────────────────────────

export const enabledVendorTypes = async (ctx = {}) => (await getControl('vendorTypesEnabled', ctx)).types || [];

/** Whether a new vendor of this type may register in this city: { ok, code, message }. */
export const registrationStatus = async (vendorType, ctx = {}) => {
    const label = VENDOR_TYPE_LABELS[vendorType] || vendorType;
    const [enabled, paused] = await Promise.all([enabledVendorTypes(ctx), getControl('vendorRegistrationPaused', ctx)]);
    if (!enabled.includes(vendorType)) return { ok: false, code: 'VENDOR_TYPE_DISABLED', message: `${label} vendors are not available in this city` };
    if ((paused.types || []).includes(vendorType)) return { ok: false, code: 'REGISTRATION_PAUSED', message: `Applications are currently paused for ${label} vendors in this city` };
    return { ok: true };
};

/** Every registrable type with whether it can be chosen in this city (vendor register page). */
export const registrationOptions = async (ctx = {}) => {
    const { REGISTRABLE_VENDOR_TYPES } = await import('./acm.registry.js');
    const rows = [];
    for (const type of REGISTRABLE_VENDOR_TYPES) rows.push({ type, label: VENDOR_TYPE_LABELS[type], ...(await registrationStatus(type, ctx)) });
    return rows.filter((r) => r.code !== 'VENDOR_TYPE_DISABLED');
};

// ─── Vendor panel: Settings → Cutoffs & Capacity ────────────────────────────────────────────────────────

export const vendorTypeSettings = async (vendorId, { now = new Date() } = {}) => {
    invalidateVendorRules(vendorId);
    const vendor = await loadVendor(vendorId);
    if (!vendor) throw new VendorTypeError('Vendor not found', 404, 'NOT_FOUND');
    const rules = await typeRules(vendor.vendorType, ctxOf(vendor));
    const { commissionPctFor } = await import('./fees.service.js');
    const base = { vendorType: vendor.vendorType, typeLabel: VENDOR_TYPE_LABELS[vendor.vendorType] || vendor.vendorType, commissionPct: await commissionPctFor(vendor._id) };
    if (!rules) return { ...base, rules: null };
    const own = vendor.orderCutoff || {};
    const chosen = clampCutoff(rules, own);
    const inForce = await vendorCutoff(vendor, { now });
    const tomorrow = storageDateStr(addDays(localToday(now), 1));
    return {
        ...base,
        rules,
        cutoff: chosen,
        cutoffInForce: inForce,
        cutoffText: describeCutoff(inForce),
        pendingUntil: own.effectiveFrom && new Date(own.effectiveFrom) > now ? own.effectiveFrom : null,
        usesDefaultCutoff: !isSet(own.daysBefore) && !own.time,
        dailyCapacity: Number(vendor.dailyCapacity) > 0 ? Number(vendor.dailyCapacity) : null,
        effectiveCapacity: await vendorDailyCapacity(vendor),
        eveningDigestTime: rules.eveningDigestTime,
        earliestOpenDate: storageDateStr(await earliestOpenDate(vendor, { now })),
        tomorrowLocksAt: cutoffInstant(tomorrow, inForce)
    };
};

/**
 * The vendor changes its cutoff (within the type's limits) and/or its daily capacity (≤ the type maximum).
 * A cutoff change counts after 24 h; until then the stricter of the old and the new cutoff applies (PRD §13.7).
 */
export const updateVendorTypeSettings = async (vendorId, body = {}, { now = new Date() } = {}) => {
    invalidateVendorRules(vendorId);
    const vendor = await loadVendor(vendorId);
    if (!vendor) throw new VendorTypeError('Vendor not found', 404, 'NOT_FOUND');
    const rules = await typeRules(vendor.vendorType, ctxOf(vendor));
    if (!rules) throw new VendorTypeError('Cutoffs and capacity do not apply to pantry shops');
    const set = {};

    if (body.cutoff !== undefined) {
        const reset = body.cutoff === null;
        const days = reset ? null : Math.round(Number(body.cutoff?.daysBefore));
        const time = reset ? '' : String(body.cutoff?.time || '');
        if (!reset) {
            if (!Number.isFinite(days) || days < rules.minDays || days > rules.maxDays) {
                const dayText = (n) => (n === 0 ? 'on the delivery day' : n === 1 ? 'the day before' : `${n} days before`);
                throw new VendorTypeError(rules.minDays === rules.maxDays
                    ? `For ${VENDOR_TYPE_LABELS[vendor.vendorType]} vendors the cutoff is always ${dayText(rules.minDays)}`
                    : `Choose between ${rules.minDays} and ${rules.maxDays} days before the delivery`, 400, 'CUTOFF_OUT_OF_RANGE');
            }
            if (!HHMM.test(time) || time < rules.earliestTime || time > rules.latestTime) {
                throw new VendorTypeError(`Choose a cutoff time between ${rules.earliestTime} and ${rules.latestTime}`, 400, 'CUTOFF_OUT_OF_RANGE');
            }
        }
        const chosen = clampCutoff(rules, vendor.orderCutoff || {});
        const next = reset ? rules.defaultCutoff : { daysBefore: days, time };
        set['orderCutoff.daysBefore'] = reset ? null : days;
        set['orderCutoff.time'] = time;
        if (next.daysBefore !== chosen.daysBefore || next.time !== chosen.time) {
            set['orderCutoff.previous'] = await vendorCutoff(vendor, { now }); // what is in force right now
            set['orderCutoff.effectiveFrom'] = new Date(now.getTime() + 24 * 3600_000);
        }
    }

    if (body.dailyCapacity !== undefined) {
        if (body.dailyCapacity === null || body.dailyCapacity === '') set.dailyCapacity = null;
        else {
            const n = Math.floor(Number(body.dailyCapacity));
            if (!Number.isFinite(n) || n < 1 || n > rules.maxDailyCapacity) {
                throw new VendorTypeError(`Daily capacity must be between 1 and ${rules.maxDailyCapacity} portions for ${VENDOR_TYPE_LABELS[vendor.vendorType]} vendors`, 400, 'CAPACITY_OUT_OF_RANGE');
            }
            set.dailyCapacity = n;
        }
    }

    if (Object.keys(set).length) {
        const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
        await FoodRestaurant.updateOne({ _id: vendor._id }, { $set: set });
        invalidateVendorRules(vendorId);
    }
    return vendorTypeSettings(vendorId, { now });
};

// ─── Evening digest (PRD §13.10, §21.8 vendor.evening_digest_time) ──────────────────────────────────────

/**
 * Job (every 15 min). Once a vendor type's digest time has passed in the vendor's city: the vendor gets tomorrow's
 * forecast ("Tomorrow: 19 deliveries — Rosół ×14, Pierogi ×10") and each subscriber with a confirmed menu for
 * tomorrow gets "Tomorrow from [vendor]: [dish]". Sent once per vendor per day.
 */
export const eveningDigestSweep = async (now = new Date()) => {
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const { DMBDailyOrder } = await import('../subscription/dmb.dailyOrder.model.js');
    const { DMBDailyMenu } = await import('../mealplan/dailyMenu.model.js');
    const { notify } = await import('../notifications/notify.js');
    const { msg } = await import('../../i18n/i18n.service.js');
    const tomorrow = addDays(localToday(now), 1);
    const tomorrowStr = storageDateStr(tomorrow);
    const clock = localTimeHHMM(now);
    const vendors = await FoodRestaurant.find({ status: 'approved', vendorType: { $in: Object.keys(VENDOR_TYPE_CONTROL) }, eveningDigestSentFor: { $ne: tomorrowStr } })
        .select('restaurantName vendorType zoneId').lean();
    const out = { vendors: 0, customers: 0 };
    for (const v of vendors) {
        try {
            const rules = await typeRules(v.vendorType, ctxOf(v));
            if (!rules || clock < rules.eveningDigestTime) continue;
            const claimed = await FoodRestaurant.updateOne({ _id: v._id, eveningDigestSentFor: { $ne: tomorrowStr } }, { $set: { eveningDigestSentFor: tomorrowStr } });
            if (!claimed.modifiedCount) continue; // another worker sent it
            const orders = await DMBDailyOrder.find({ vendorId: v._id, deliveryDate: tomorrow, status: ACTIVE_ORDER }).select('userId subscriptionId deliverySlot meals').lean();
            if (!orders.length) continue;
            const dishes = new Map();
            for (const o of orders) for (const m of o.meals || []) dishes.set(m.name || 'Meal', (dishes.get(m.name || 'Meal') || 0) + (Number(m.quantity) || 1));
            const list = [...dishes.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ×${n}`).join(', ');
            await notify({
                to: 'vendor', id: v._id, event: 'evening_digest',
                title: msg('Tomorrow: {{count}} deliveries', { count: orders.length }),
                body: list,
                link: '/vendor/forecast', data: { date: tomorrowStr }
            });
            out.vendors++;
            const menus = await DMBDailyMenu.find({ vendorId: v._id, date: tomorrow }).select('mealPlanId slot dishName').lean();
            const told = new Set();
            for (const o of orders) {
                if (!o.subscriptionId || told.has(String(o.userId))) continue;
                const menu = menus.find((x) => x.slot === o.deliverySlot && (o.meals || []).some((m) => String(m.mealPlanId) === String(x.mealPlanId)));
                if (!menu?.dishName) continue; // only a confirmed menu is announced
                told.add(String(o.userId));
                await notify({
                    to: 'customer', id: o.userId, event: 'tomorrow_preview',
                    title: msg("Tomorrow's menu"),
                    body: msg('Tomorrow from {{vendor}}: {{dish}}', { vendor: v.restaurantName || '', dish: menu.dishName }),
                    link: '/user/calendar', data: { date: tomorrowStr, vendorId: String(v._id) }
                });
                out.customers++;
            }
        } catch (err) {
            logger.warn(`[evening-digest] ${v.restaurantName}: ${err.message}`);
        }
    }
    return out;
};

/** Plain-text summary used by admin screens ("Catering · orders close 2 days before at 18:00"). */
export const cutoffSummary = async (vendorOrId) => {
    const vendor = await loadVendor(vendorOrId);
    const cutoff = vendor ? await vendorCutoff(vendor) : null;
    return cutoff ? `${VENDOR_TYPE_LABELS[vendor.vendorType]} · orders close ${describeCutoff(cutoff)}` : '';
};
