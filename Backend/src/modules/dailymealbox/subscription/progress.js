import { deliveriesOn } from './schedule.js';
import { DMBDailyOrder } from './dmb.dailyOrder.model.js';
import { listSlots } from '../deliverySlot/deliverySlot.service.js';
import { holidaySetForZone } from '../platform/holiday.service.js';
import { addDays, localToday, storageDateStr } from '../../../utils/platformTime.js';

/** A delivery that has happened (or will not happen any more) is not "left". */
const DONE = ['delivered', 'skipped', 'failed', 'cancelled'];
const LIVE = ['active', 'paused'];

const mealsIn = (dv) => (dv.meals || []).reduce((sum, m) => sum + (Number(m.quantity) || 1), 0);

/**
 * Where a subscription stands, counted in DELIVERIES (not calendar days): the paid period's delivery days from the same
 * schedule the orders are made from (holidays and non-delivery weekdays left out), how many are still to come from today
 * (not yet delivered / skipped / failed), the meals in them, and the last delivery date. `endDate` is the day after the
 * last delivery, so it is never shown as the last day itself.
 */
export const subscriptionProgress = async (sub, { slotDefs = null, now = new Date() } = {}) => {
    const empty = { totalDeliveries: 0, deliveriesLeft: 0, totalMeals: 0, mealsLeft: 0, lastDeliveryDate: null };
    if (!sub?.startDate || !sub?.endDate) return empty;
    const defs = slotDefs || (await listSlots());
    const holidays = await holidaySetForZone(sub.zoneId);
    const today = storageDateStr(localToday(now));
    const orders = await DMBDailyOrder.find({ subscriptionId: sub._id }).select('deliveryDate deliverySlot status').lean();
    const statusAt = new Map(orders.map((o) => [`${storageDateStr(o.deliveryDate)}|${o.deliverySlot}`, o.status]));
    const live = LIVE.includes(sub.status);

    // A pause is applied by removing that window's orders and moving the end date: past days count only where an order
    // really existed, and from today on the current pause window (if any) is left out.
    const pausedUntil = sub.status === 'paused' && sub.pausedUntil ? storageDateStr(sub.pausedUntil) : null;

    const out = { ...empty };
    const end = new Date(storageDateStr(sub.endDate));
    for (let day = new Date(storageDateStr(sub.startDate)), guard = 0; day < end && guard < 400; day = addDays(day, 1), guard++) {
        const key = storageDateStr(day);
        for (const dv of deliveriesOn(sub, day, { slotDefs: defs, holidays })) {
            const status = statusAt.get(`${key}|${dv.slot}`);
            if (key < today ? !status || status === 'cancelled' : pausedUntil && key < pausedUntil) continue;
            const meals = mealsIn(dv);
            out.totalDeliveries += 1;
            out.totalMeals += meals;
            out.lastDeliveryDate = key;
            if (live && key >= today && !DONE.includes(status)) {
                out.deliveriesLeft += 1;
                out.mealsLeft += meals;
            }
        }
    }
    return out;
};

/** The same for a pantry order: its bag deliveries still to come and the last one. */
export const pantryProgress = (po, { now = new Date() } = {}) => {
    const today = storageDateStr(localToday(now));
    const bags = po?.dailyDeliveries || [];
    const days = bags.map((d) => storageDateStr(d.date)).sort();
    return {
        totalDeliveries: bags.length,
        deliveriesLeft: bags.filter((d) => storageDateStr(d.date) >= today && !['delivered', 'failed'].includes(d.status)).length,
        lastDeliveryDate: days.length ? days[days.length - 1] : null
    };
};
