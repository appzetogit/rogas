import mongoose from 'mongoose';
import { ValidationError } from '../../../core/auth/errors.js';
import { DMBPlatformControl } from './platform.models.js';
import { cityIdForZone } from './platformConfig.service.js';
import { DMBZoneDeliveryFee } from './zoneFee.js';
import { logger } from '../../../utils/logger.js';

/**
 * Fee Management — the one place every customer charge and the vendor commission come from (admin page "Fee Management"):
 *   deliveryFee                  per delivery (one day + one slot), unless the delivery zone has its own fee
 *   singleMealDeliveryMultiplier a single meal (Select mode) pays deliveryFee × this
 *   crossZoneSurcharge           once per delivery slot when the food comes from a vendor in another zone (through a hub)
 *   pantryDeliveryFee            per pantry bag delivery
 *   platformFee                  once per new subscription and once per pantry order (0 = none; never on single meals)
 *   commissionPct                platform share of the food price, unless the vendor has its own % (FoodRestaurantCommission)
 * VAT is per city (AdminCity.vat: foodRestaurant = meals, foodBasic = pantry items, delivery = all delivery charges).
 *
 * The settings document is created on first read from the values the older pages had stored, so prices do not jump.
 */
const feeSettingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'platform', unique: true },
        deliveryFee: { type: Number, default: 0, min: 0 },
        singleMealDeliveryMultiplier: { type: Number, default: 1.5, min: 1, max: 5 },
        crossZoneSurcharge: { type: Number, default: 0, min: 0 },
        pantryDeliveryFee: { type: Number, default: 0, min: 0 },
        platformFee: { type: Number, default: 0, min: 0 },
        commissionPct: { type: Number, default: 15, min: 0, max: 100 },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_fee_settings', timestamps: true }
);

export const DMBFeeSettings = mongoose.models.DMBFeeSettings || mongoose.model('DMBFeeSettings', feeSettingsSchema);

export const FEE_FIELDS = {
    deliveryFee: { min: 0, max: 1000 },
    singleMealDeliveryMultiplier: { min: 1, max: 5 },
    crossZoneSurcharge: { min: 0, max: 1000 },
    pantryDeliveryFee: { min: 0, max: 1000 },
    platformFee: { min: 0, max: 1000 },
    commissionPct: { min: 0, max: 100 }
};

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const CACHE_MS = 15_000;
let cache = { at: 0, doc: null };
const invalidate = () => { cache = { at: 0, doc: null }; };

const rawControl = async (key) => {
    const docs = await DMBPlatformControl.find({ key }).lean();
    return { platform: docs.find((d) => !d.cityId)?.value || {}, byCity: new Map(docs.filter((d) => d.cityId).map((d) => [String(d.cityId), d.value || {}])) };
};

/** The values the older pages and controls held, read once when the settings document is first created. */
const legacyValues = async () => {
    const { DeliveryOrderFeeSettings } = await import('../../food/admin/models/deliveryOrderFeeSettings.model.js');
    const { PantryFeeSettings } = await import('./pantryFee.js');
    const { VendorSubscriptionPlan } = await import('../subscription/vendorSubscriptionPlan.model.js');
    const [delivery, pantry, template, platformFeeCtl, selectCtl, crossCtl] = await Promise.all([
        DeliveryOrderFeeSettings.findOne({ isActive: true }).lean(),
        PantryFeeSettings.findOne({ isActive: true }).lean(),
        VendorSubscriptionPlan.findOne({ vendorId: null, status: 'active', duration: 'week' }).sort({ createdAt: 1 }).lean(),
        rawControl('subscriptionPlatformFee'),
        rawControl('selectMode'),
        rawControl('crossZoneDelivery')
    ]);
    const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback);
    return {
        deliveryFee: r2(num(delivery?.feePerOrder, 0)),
        singleMealDeliveryMultiplier: num(selectCtl.platform.oneTimeFeeMultiplier, 1.5),
        crossZoneSurcharge: r2(num(crossCtl.platform.surchargePln, 3)),
        pantryDeliveryFee: r2(num(pantry?.deliveryFeePerDelivery, 0)),
        platformFee: r2(platformFeeCtl.platform.enabled ? num(platformFeeCtl.platform.amount, 0) : num(template?.platformFee, 0)),
        commissionPct: 15,
        template
    };
};

/**
 * One-time move to the single fee model: zone fees that were switched off (ACM-157 off for their city) stay off, and a
 * city with no VAT yet gets the rates that were being charged (meals/delivery from the platform plan, pantry items from
 * the shops' old per-shop rate), so checkout keeps working with the same numbers.
 */
const migrateLegacy = async (template) => {
    try {
        const zoneCtl = await rawControl('zoneDeliveryPricing');
        for (const fee of await DMBZoneDeliveryFee.find({ isActive: true }).lean()) {
            const cityId = await cityIdForZone(fee.zoneId);
            const cityVal = cityId ? zoneCtl.byCity.get(String(cityId)) : null;
            const enabled = cityVal && cityVal.enabled !== undefined ? cityVal.enabled : Boolean(zoneCtl.platform.enabled);
            if (!enabled) await DMBZoneDeliveryFee.updateOne({ _id: fee._id }, { $set: { isActive: false } });
        }
        const { AdminCity } = await import('../../food/admin/models/adminCity.model.js');
        const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
        const { FoodRestaurantCommission } = await import('../../food/admin/models/restaurantCommission.model.js');
        for (const city of await AdminCity.find({}).select('name vat zoneIds').lean()) {
            const set = {};
            if (template && city.vat?.foodRestaurant == null) set['vat.foodRestaurant'] = Number(template.foodVat) || 0;
            if (template && city.vat?.delivery == null) set['vat.delivery'] = Number(template.deliveryVat) || 0;
            if (city.vat?.foodBasic == null) {
                // Pantry VAT used to be typed per shop on the commission record (0 when none): keep what the city's shops charged.
                const shops = await FoodRestaurant.find({ vendorType: 'pantry_shop', $or: [{ zoneId: { $in: city.zoneIds || [] } }, { city: city.name }] }).select('_id').lean();
                const rows = shops.length ? await FoodRestaurantCommission.find({ restaurantId: { $in: shops.map((x) => x._id) } }).select('foodVatPercent').lean() : [];
                set['vat.foodBasic'] = Math.max(0, ...rows.map((r) => Number(r.foodVatPercent) || 0));
            }
            if (Object.keys(set).length) await AdminCity.updateOne({ _id: city._id }, { $set: set });
        }
    } catch (err) {
        logger.warn(`Fee settings migration: ${err.message}`);
    }
};

export const getFeeSettings = async () => {
    if (cache.doc && Date.now() - cache.at < CACHE_MS) return cache.doc;
    let doc = await DMBFeeSettings.findOne({ key: 'platform' }).lean();
    if (!doc) {
        const { template, ...values } = await legacyValues();
        try {
            doc = (await DMBFeeSettings.create({ key: 'platform', ...values })).toObject();
            await migrateLegacy(template);
        } catch (err) {
            if (err?.code !== 11000) throw err; // another request created it first
            doc = await DMBFeeSettings.findOne({ key: 'platform' }).lean();
        }
    }
    cache = { at: Date.now(), doc };
    return doc;
};

export const updateFeeSettings = async (body = {}, adminId = null) => {
    const set = {};
    for (const [key, { min, max }] of Object.entries(FEE_FIELDS)) {
        if (body[key] === undefined) continue;
        const n = Number(body[key]);
        if (body[key] === '' || body[key] === null || !Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${key} must be between ${min} and ${max}`);
        set[key] = key === 'singleMealDeliveryMultiplier' ? Math.round(n * 100) / 100 : r2(n);
    }
    await getFeeSettings();
    const doc = await DMBFeeSettings.findOneAndUpdate({ key: 'platform' }, { $set: { ...set, updatedBy: adminId } }, { new: true }).lean();
    invalidate();
    return doc;
};

// ─── Readers used by the price calculations ─────────────────────────────────────────────────────────────────

/** Customer delivery fee for one delivery in a zone: the zone's own fee when set, else the platform delivery fee. */
export const deliveryFeeForZone = async (zoneId) => {
    const { deliveryFee } = await getFeeSettings();
    if (zoneId && mongoose.Types.ObjectId.isValid(String(zoneId))) {
        const override = await DMBZoneDeliveryFee.findOne({ zoneId, isActive: true }).lean();
        if (override) return { fee: Number(override.feePerOrder) || 0, source: 'zone' };
    }
    return { fee: Number(deliveryFee) || 0, source: 'platform' };
};

export const platformFee = async () => Number((await getFeeSettings()).platformFee) || 0;

/** Commission % for a vendor: their own rate when admin set one, else the platform rate. */
export const commissionPctFor = async (vendorId) => {
    const { FoodRestaurantCommission } = await import('../../food/admin/models/restaurantCommission.model.js');
    const own = vendorId && mongoose.Types.ObjectId.isValid(String(vendorId))
        ? await FoodRestaurantCommission.findOne({ restaurantId: vendorId, status: { $ne: false } }).select('defaultCommission').lean()
        : null;
    const value = Number(own?.defaultCommission?.value);
    if (own && Number.isFinite(value)) return value;
    return Number((await getFeeSettings()).commissionPct) || 0;
};

/** VAT % for meals and delivery in the city of a delivery zone (throws with a clear message when admin has not set it). */
export const vatForZone = async ({ zoneId, cityName } = {}) => {
    const { getCityVatRates } = await import('../../food/admin/services/cityVat.service.js');
    const { rates } = await getCityVatRates({ zoneId, cityName }, ['foodRestaurant', 'delivery']);
    return { foodVat: rates.foodRestaurant, deliveryVat: rates.delivery };
};

/** VAT % for pantry items in a city. */
export const pantryVatForZone = async ({ zoneId, cityName } = {}) => {
    const { getCityVatRates } = await import('../../food/admin/services/cityVat.service.js');
    const { rates } = await getCityVatRates({ zoneId, cityName }, ['foodBasic']);
    return rates.foodBasic;
};

// ─── Admin page data ────────────────────────────────────────────────────────────────────────────────────────

export const feeOverview = async () => {
    const settings = await getFeeSettings();
    const { AdminCity } = await import('../../food/admin/models/adminCity.model.js');
    const { FoodZone } = await import('../../food/admin/models/zone.model.js');
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const { FoodRestaurantCommission } = await import('../../food/admin/models/restaurantCommission.model.js');
    const [cities, zones, zoneFees, vendors, commissions] = await Promise.all([
        AdminCity.find({}).select('name country currency vat zoneIds status').sort({ name: 1 }).lean(),
        FoodZone.find({}).select('name zoneName isActive').sort({ name: 1 }).lean(),
        DMBZoneDeliveryFee.find({ isActive: true }).lean(),
        FoodRestaurant.find({ isHub: { $ne: true } }).select('restaurantName vendorType status city zoneId').sort({ restaurantName: 1 }).limit(2000).lean(),
        FoodRestaurantCommission.find({ status: { $ne: false } }).select('restaurantId defaultCommission').lean()
    ]);
    // The currency customers of each city are really charged in (same rule as checkout). Every fee amount is in PLN.
    const { resolvePaymentContext } = await import('../../payments/payments.settings.js');
    const chargeCurrency = new Map();
    for (const c of cities) chargeCurrency.set(String(c._id), (await resolvePaymentContext({ country: c.country }).catch(() => ({}))).currency || null);
    const cityOfZone = new Map();
    for (const c of cities) for (const z of c.zoneIds || []) cityOfZone.set(String(z), c.name);
    const feeOfZone = new Map(zoneFees.map((f) => [String(f.zoneId), Number(f.feePerOrder) || 0]));
    const pctOfVendor = new Map(commissions.filter((c) => Number.isFinite(Number(c.defaultCommission?.value))).map((c) => [String(c.restaurantId), Number(c.defaultCommission.value)]));
    return {
        settings,
        cities: cities.map((c) => ({ _id: c._id, name: c.name, currency: c.currency, chargeCurrency: chargeCurrency.get(String(c._id)), status: c.status, vat: { foodRestaurant: c.vat?.foodRestaurant ?? null, foodBasic: c.vat?.foodBasic ?? null, delivery: c.vat?.delivery ?? null } })),
        zones: zones.map((z) => ({ _id: z._id, name: z.name || z.zoneName || String(z._id), cityName: cityOfZone.get(String(z._id)) || '', isActive: z.isActive !== false, fee: feeOfZone.has(String(z._id)) ? feeOfZone.get(String(z._id)) : null })),
        vendors: vendors.map((v) => ({ _id: v._id, name: v.restaurantName, vendorType: v.vendorType, status: v.status, city: v.city || cityOfZone.get(String(v.zoneId)) || '', commissionPct: pctOfVendor.has(String(v._id)) ? pctOfVendor.get(String(v._id)) : null }))
    };
};

const VAT_KEYS = ['foodRestaurant', 'foodBasic', 'delivery'];

export const setCityVat = async (cityId, body = {}) => {
    if (!mongoose.Types.ObjectId.isValid(String(cityId))) throw new ValidationError('Invalid city');
    const set = {};
    for (const key of VAT_KEYS) {
        if (body[key] === undefined) continue;
        if (body[key] === '' || body[key] === null) { set[`vat.${key}`] = null; continue; }
        const n = Number(body[key]);
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new ValidationError('VAT must be between 0 and 100');
        set[`vat.${key}`] = n;
    }
    const { AdminCity } = await import('../../food/admin/models/adminCity.model.js');
    const city = await AdminCity.findByIdAndUpdate(cityId, { $set: set }, { new: true }).select('name vat').lean();
    if (!city) throw new ValidationError('City not found');
    return city;
};

export const setZoneDeliveryFee = async (zoneId, fee, adminId = null) => {
    if (!mongoose.Types.ObjectId.isValid(String(zoneId))) throw new ValidationError('Invalid zone');
    if (fee === null || fee === '' || fee === undefined) {
        await DMBZoneDeliveryFee.deleteOne({ zoneId });
        return null;
    }
    const n = Number(fee);
    if (!Number.isFinite(n) || n < 0 || n > 1000) throw new ValidationError('Fee must be between 0 and 1000');
    return DMBZoneDeliveryFee.findOneAndUpdate({ zoneId }, { $set: { feePerOrder: r2(n), isActive: true, updatedBy: adminId } }, { upsert: true, new: true }).lean();
};

export const setVendorCommission = async (vendorId, pct) => {
    if (!mongoose.Types.ObjectId.isValid(String(vendorId))) throw new ValidationError('Invalid vendor');
    const { FoodRestaurantCommission } = await import('../../food/admin/models/restaurantCommission.model.js');
    if (pct === null || pct === '' || pct === undefined) {
        await FoodRestaurantCommission.deleteOne({ restaurantId: vendorId });
        return null;
    }
    const n = Number(pct);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new ValidationError('Commission must be between 0 and 100');
    return FoodRestaurantCommission.findOneAndUpdate(
        { restaurantId: vendorId },
        { $set: { 'defaultCommission.type': 'percentage', 'defaultCommission.value': r2(n), status: true } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
};
