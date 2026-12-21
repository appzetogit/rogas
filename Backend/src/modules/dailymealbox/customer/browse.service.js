import mongoose from 'mongoose';
import { FoodRestaurant } from '../../food/restaurant/models/restaurant.model.js';
import { getControl, isEnabled, cityIdForZone } from '../platform/platformConfig.service.js';
import { servedZoneIds } from '../subscription/pricing.service.js';
import { ecoBadgeVisible, activeSpecialisms, SPECIALISMS } from '../vendor/vendorAmendment.service.js';
import { localToday, storageDateStr } from '../../../utils/platformTime.js';

/**
 * CA-09 Plans browse (Gap X): only makers that deliver to the customer's zone are ever returned — the filter is on the
 * server, not the app. Badges and filters from the addenda:
 *   AI  🌿 eco packaging (verified, or self-declared while ACM-176 is off) + ranking boost for eco-preferring customers
 *   AJ  Sat ✓ / Sun ✓ / 7 days; filters saturday / sunday
 *   AH  "Dietitian Certified" + specialism filter
 *   AL  🔥 Hot / ❄ Cold labels per ACM-182 + temperature filter
 *   AK  rotation=true → makers that can be part of a Smart Rotation (ACM-178/180)
 *   M   pre-order meals
 */

const oid = (v) => (v && mongoose.Types.ObjectId.isValid(String(v)) ? String(v) : null);
const truthy = (v) => v === true || v === 'true' || v === '1';

const temperatureVisible = (display, t) => display === 'both' || (display === 'hot_only' && t === 'hot') || (display === 'cold_only' && t === 'cold');

export const browseVendors = async ({ zoneId, filters = {}, userId = null }) => {
    const zone = oid(zoneId);
    if (!zone) {
        const err = new Error('Choose your delivery zone first');
        err.statusCode = 400;
        err.code = 'ZONE_REQUIRED';
        throw err;
    }
    const cityId = await cityIdForZone(zone);
    const ctx = { cityId };
    const [tempCfg, rotationOn, rotationTypes, weekend] = await Promise.all([
        getControl('temperatureLabels', ctx), isEnabled('smartRotation', ctx), getControl('rotationVendorTypes', ctx), getControl('weekendDelivery', ctx)
    ]);
    const display = tempCfg.display || 'both';
    // ACM-191: a vendor type switched off in this city leaves the Plans filters and rotations (its vendors stay listed
    // until the city manager decides what to do with them, PRD §21.1).
    const { enabledVendorTypes, vendorCutoff, describeCutoff, earliestOpenDate, VENDOR_TYPE_LABELS } = await import('../platform/vendorTypeRules.js');
    const enabledTypes = await enabledVendorTypes(ctx);

    let vendors = (await FoodRestaurant.find({ status: 'approved', vendorType: { $ne: 'pantry_shop' } })
        .select('restaurantName ownerName profileImage coverImages cuisines city vendorType zoneId location deliveryZoneIds deliveryWeekdays ecoPackaging specialisms mealRating rating totalRatings vacationMode isAcceptingOrders rotationAvailable cookTrack track1Paused orderCutoff dailyCapacity')
        .lean());
    // Makers of the customer's own sub-zone, plus those of the other sub-zones of the SAME city when the city's hub can carry them.
    const { crossZoneReach } = await import('../delivery/hub.service.js');
    const reach = await crossZoneReach(zone);
    const crossIds = new Set();
    vendors = vendors.filter((v) => {
        if (servedZoneIds(v).includes(zone)) return true;
        if (reach.available && v.zoneId && reach.zoneIds.includes(String(v.zoneId))) { crossIds.add(String(v._id)); return true; }
        return false;
    });
    // A kitchen whose saved pin is missing or outside its zone (e.g. a default location) must not be offered: its distance,
    // ETA and driver matching would all be wrong.
    {
        const { vendorHasValidLocation } = await import('../zones/zoneGeo.service.js');
        const ok = await Promise.all(vendors.map((v) => vendorHasValidLocation(v)));
        vendors = vendors.filter((_, i) => ok[i]);
    }
    const { blockedCookIds } = await import('../legal/legal.service.js');
    const blocked = await blockedCookIds(vendors);
    if (blocked.size) vendors = vendors.filter((v) => !blocked.has(String(v._id)));

    const { DMBMealPlan } = await import('../mealplan/mealPlan.model.js');
    const meals = await DMBMealPlan.find({ vendorId: { $in: vendors.map((v) => v._id) }, status: { $in: ['active', 'pre_order'] } })
        .select('vendorId name temperatureType planCategory status launchDate pricePerDay dietTags').lean();
    const byVendor = new Map();
    for (const m of meals) {
        const k = String(m.vendorId);
        if (!byVendor.has(k)) byVendor.set(k, []);
        byVendor.get(k).push(m);
    }

    // Weekend badges come from the days the maker's own plans deliver on (the vendor chooses them per plan).
    const { VendorSubscriptionPlan } = await import('../subscription/vendorSubscriptionPlan.model.js');
    const { planWeekdays } = await import('../subscription/schedule.js');
    const plans = await VendorSubscriptionPlan.find({ vendorId: { $in: vendors.map((v) => v._id) }, status: 'active' })
        .select('vendorId deliveryDays deliveryDaysList').lean();
    const planDaysByVendor = new Map();
    for (const p of plans) {
        const k = String(p.vendorId);
        if (!planDaysByVendor.has(k)) planDaysByVendor.set(k, new Set());
        planWeekdays(p).forEach((d) => planDaysByVendor.get(k).add(d));
    }

    let ecoPref = false;
    if (userId) {
        const { FoodUser } = await import('../../../core/users/user.model.js');
        ecoPref = Boolean((await FoodUser.findById(userId).select('ecoPreference').lean())?.ecoPreference);
    }
    const search = String(filters.search || '').trim().toLowerCase();
    const out = [];
    for (const v of vendors) {
        const vm = byVendor.get(String(v._id)) || [];
        const activeMeals = vm.filter((m) => m.status === 'active');
        if (!activeMeals.length && !vm.some((m) => m.status === 'pre_order')) continue;
        const days = planDaysByVendor.has(String(v._id)) ? [...planDaysByVendor.get(String(v._id))]
            : Array.isArray(v.deliveryWeekdays) && v.deliveryWeekdays.length ? v.deliveryWeekdays : [1, 2, 3, 4, 5];
        const sat = days.includes(6) && weekend.saturday;
        const sun = days.includes(0) && weekend.sunday;
        const eco = await ecoBadgeVisible(v);
        const specialisms = activeSpecialisms(v);
        const temps = [...new Set(activeMeals.map((m) => m.temperatureType).filter((t) => t && temperatureVisible(display, t)))];
        const rotationCapable = rotationOn && v.rotationAvailable !== false && (rotationTypes.allowed || []).includes(v.vendorType) && enabledTypes.includes(v.vendorType) && activeMeals.length > 0;

        if (truthy(filters.eco) && !eco) continue;
        if (truthy(filters.saturday) && !sat) continue;
        if (truthy(filters.sunday) && !sun) continue;
        if (filters.specialism && !specialisms.some((s) => s.specialism === filters.specialism)) continue;
        if (filters.temperature && (!temperatureVisible(display, filters.temperature) || !activeMeals.some((m) => m.temperatureType === filters.temperature))) continue;
        if (truthy(filters.rotation) && !rotationCapable) continue;
        if (filters.vendorType && v.vendorType !== filters.vendorType) continue;
        if (filters.diet && !activeMeals.some((m) => (m.dietTags || []).includes(String(filters.diet).toLowerCase()) || m.planCategory === filters.diet)) continue;
        if (search && !`${v.restaurantName} ${v.ownerName} ${v.city || ''} ${(v.cuisines || []).join(' ')} ${vm.map((m) => m.name).join(' ')}`.toLowerCase().includes(search)) continue;

        const rating = v.mealRating?.count ? v.mealRating.average : (v.rating || 0);
        const cutoff = await vendorCutoff(v, { ctx });
        out.push({
            _id: v._id,
            name: v.restaurantName,
            chefName: v.ownerName,
            vendorType: v.vendorType,
            // PRD §13.7: when this maker's orders close (catering: "2 days before at 18:00") and its first open day.
            orderCutoff: cutoff ? { ...cutoff, text: describeCutoff(cutoff) } : null,
            earliestDeliveryDate: cutoff ? storageDateStr(await earliestOpenDate(v)) : null,
            image: v.coverImages?.[0] || v.profileImage || '',
            profileImage: v.profileImage || '',
            cuisines: v.cuisines || [],
            // Names of the meals on offer, so the app's search can find a kitchen by its dishes.
            mealNames: [...new Set(vm.map((m) => m.name).filter(Boolean))],
            city: v.city,
            rating: rating ? Math.round(rating * 10) / 10 : null,
            ratingCount: v.mealRating?.count || v.totalRatings || 0,
            fromPrice: activeMeals.length ? Math.min(...activeMeals.map((m) => m.pricePerDay)) : null,
            badges: {
                eco: eco ? { type: v.ecoPackaging.type } : null,
                weekend: sat && sun ? '7_days' : sat ? 'sat' : sun ? 'sun' : null,
                dietitianCertified: specialisms.length ? specialisms : null,
                temperatures: temps,
                preOrder: vm.some((m) => m.status === 'pre_order' && m.launchDate && new Date(m.launchDate) > localToday())
            },
            deliveryWeekdays: days,
            crossZone: crossIds.has(String(v._id)),
            crossZoneSurchargePln: crossIds.has(String(v._id)) ? reach.surchargePln : 0,
            rotationCapable,
            onVacation: Boolean(v.vacationMode),
            // AI: eco packaging lifts the vendor for customers who prefer it (+0.2), it never hides anyone.
            score: rating + (ecoPref && eco ? 0.2 : 0)
        });
    }
    out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return {
        zoneId: zone,
        filtersAvailable: {
            eco: true,
            saturday: Boolean(weekend.saturday),
            sunday: Boolean(weekend.sunday),
            specialisms: (await isEnabled('medicalSpecialisms', ctx)) ? SPECIALISMS : [],
            temperatures: display === 'hidden' ? [] : display === 'both' ? ['hot', 'cold'] : [display === 'hot_only' ? 'hot' : 'cold'],
            rotation: rotationOn,
            vendorTypes: enabledTypes.filter((t) => t !== 'pantry_shop').map((t) => ({ type: t, label: VENDOR_TYPE_LABELS[t] }))
        },
        vendors: out
    };
};

/** One maker's meals with Gap AL / M / E badges (customer view). */
export const vendorMeals = async ({ vendorId, zoneId }) => {
    const vendor = await FoodRestaurant.findById(vendorId).select('restaurantName zoneId deliveryZoneIds status ecoPackaging specialisms cookTrack track1Paused').lean();
    const { blockedCookIds } = await import('../legal/legal.service.js');
    if (!vendor || vendor.status !== 'approved' || (await blockedCookIds([vendor])).size) {
        const err = new Error('Maker not found');
        err.statusCode = 404;
        throw err;
    }
    const { crossZoneReach } = await import('../delivery/hub.service.js');
    const reachable = zoneId && !servedZoneIds(vendor).includes(String(zoneId)) ? await crossZoneReach(zoneId) : null;
    if (zoneId && !servedZoneIds(vendor).includes(String(zoneId)) && !(reachable?.available && vendor.zoneId && reachable.zoneIds.includes(String(vendor.zoneId)))) {
        const err = new Error(`${vendor.restaurantName} does not deliver to your zone`);
        err.statusCode = 409;
        err.code = 'ZONE_MISMATCH';
        throw err;
    }
    const display = (await getControl('temperatureLabels', { zoneId })).display || 'both';
    const { DMBMealPlan } = await import('../mealplan/mealPlan.model.js');
    const { canSell } = await import('../orders/stock.service.js');
    const meals = await DMBMealPlan.find({ vendorId, status: { $in: ['active', 'pre_order'] } }).lean();
    const today = localToday();
    const out = [];
    for (const m of meals) {
        const stock = m.status === 'active' ? await canSell(m, today, 1) : null;
        out.push({
            _id: m._id, name: m.name, description: m.description, photos: m.photos, pricePerDay: m.pricePerDay, nutrition: m.nutrition,
            allergens: m.allergens, dietTags: m.dietTags, planCategory: m.planCategory, availableSlots: m.availableSlots, rating: m.rating,
            status: m.status, launchDate: m.launchDate, preorderCutoff: m.preorderCutoff,
            temperatureType: m.temperatureType && temperatureVisible(display, m.temperatureType) ? m.temperatureType : null,
            reheatInstructions: m.temperatureType === 'cold' && temperatureVisible(display, 'cold') ? m.reheatInstructions : '',
            soldOutToday: stock ? stock.soldOut : false
        });
    }
    return {
        vendor: { _id: vendor._id, name: vendor.restaurantName, eco: (await ecoBadgeVisible(vendor)) ? vendor.ecoPackaging : null, specialisms: activeSpecialisms(vendor) },
        temperatureDisplay: display,
        meals: out
    };
};
