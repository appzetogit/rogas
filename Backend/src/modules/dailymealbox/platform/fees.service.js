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
 *   commissionPctByType          per vendor type (PRD §21.8: home 15 · restaurant 20 · cloud 18 · catering 18); blank = commissionPct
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
        // Blank (null) = the type pays commissionPct. Not pre-filled with the PRD numbers: a change of commission needs
        // 15 days' notice to vendors (P2B Regulation), so admin sets it deliberately.
        commissionPctByType: {
            home_cook: { type: Number, default: null, min: 0, max: 100 },
            cloud_kitchen: { type: Number, default: null, min: 0, max: 100 },
            restaurant: { type: Number, default: null, min: 0, max: 100 },
            catering: { type: Number, default: null, min: 0, max: 100 },
            pantry_shop: { type: Number, default: null, min: 0, max: 100 }
        },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_fee_settings', timestamps: true }
);

export const DMBFeeSettings = mongoose.models.DMBFeeSettings || mongoose.model('DMBFeeSettings', feeSettingsSchema);

/**
 * A city's own customer charges, in that city's currency (AdminCity.currency). Each amount left null uses the platform
 * value above. Percentages (commission, the single-meal multiplier) are not amounts and stay platform-wide.
 */
const cityFeesSchema = new mongoose.Schema(
    {
        cityId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminCity', required: true, unique: true },
        deliveryFee: { type: Number, default: null, min: 0 },
        crossZoneSurcharge: { type: Number, default: null, min: 0 },
        pantryDeliveryFee: { type: Number, default: null, min: 0 },
        platformFee: { type: Number, default: null, min: 0 },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodAdmin', default: null }
    },
    { collection: 'dmb_city_fees', timestamps: true }
);
export const DMBCityFees = mongoose.models.DMBCityFees || mongoose.model('DMBCityFees', cityFeesSchema);

/** The customer charges a city may set for itself (amounts in its currency). */
export const CITY_FEE_FIELDS = ['deliveryFee', 'crossZoneSurcharge', 'pantryDeliveryFee', 'platformFee'];

export const COMMISSION_TYPES = ['home_cook', 'cloud_kitchen', 'restaurant', 'catering', 'pantry_shop'];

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
let cityCache = { at: 0, byCity: new Map() };
const invalidate = () => { cache = { at: 0, doc: null }; cityCache = { at: 0, byCity: new Map() }; };

const cityFeesMap = async () => {
    if (Date.now() - cityCache.at < CACHE_MS) return cityCache.byCity;
    const rows = await DMBCityFees.find({}).lean();
    cityCache = { at: Date.now(), byCity: new Map(rows.map((r) => [String(r.cityId), r])) };
    return cityCache.byCity;
};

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

/**
 * The fee settings that apply where a charge happens: the platform values, with the city's own amounts (in its currency)
 * laid over them when a zone or city is given. Without one, the platform values alone (admin pages, defaults).
 */
export const getFeeSettings = async ({ zoneId = null, cityId = null } = {}) => {
    const base = await platformFeeSettings();
    const city = cityId || (zoneId ? await cityIdForZone(zoneId) : null);
    if (!city) return base;
    const own = (await cityFeesMap()).get(String(city));
    if (!own) return base;
    const merged = { ...base, cityId: String(city) };
    for (const f of CITY_FEE_FIELDS) if (own[f] !== null && own[f] !== undefined) merged[f] = Number(own[f]);
    return merged;
};

const platformFeeSettings = async () => {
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
    if (body.commissionPctByType && typeof body.commissionPctByType === 'object') {
        for (const type of COMMISSION_TYPES) {
            const raw = body.commissionPctByType[type];
            if (raw === undefined) continue;
            if (raw === '' || raw === null) { set[`commissionPctByType.${type}`] = null; continue; }
            const n = Number(raw);
            if (!Number.isFinite(n) || n < 0 || n > 100) throw new ValidationError(`Commission for ${type.replace('_', ' ')} must be between 0 and 100`);
            set[`commissionPctByType.${type}`] = r2(n);
        }
    }
    await getFeeSettings();
    const doc = await DMBFeeSettings.findOneAndUpdate({ key: 'platform' }, { $set: { ...set, updatedBy: adminId } }, { new: true }).lean();
    invalidate();
    return doc;
};

/** Sets (or clears, with '' / null) a city's own customer charges. Amounts are in the city's currency. */
export const setCityFees = async (cityId, body = {}, adminId = null) => {
    if (!mongoose.Types.ObjectId.isValid(String(cityId))) throw new ValidationError('Invalid city');
    const { AdminCity } = await import('../../food/admin/models/adminCity.model.js');
    if (!(await AdminCity.exists({ _id: cityId }))) throw new ValidationError('City not found');
    const set = {};
    for (const key of CITY_FEE_FIELDS) {
        if (body[key] === undefined) continue;
        if (body[key] === '' || body[key] === null) { set[key] = null; continue; }
        const n = Number(body[key]);
        const { min, max } = FEE_FIELDS[key];
        if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${key} must be between ${min} and ${max}`);
        set[key] = r2(n);
    }
    const doc = await DMBCityFees.findOneAndUpdate({ cityId }, { $set: { ...set, updatedBy: adminId } }, { new: true, upsert: true, setDefaultsOnInsert: true }).lean();
    invalidate();
    return doc;
};

// ─── Readers used by the price calculations ─────────────────────────────────────────────────────────────────

/** Customer delivery fee for one delivery in a zone: the zone's own fee when set, else the platform delivery fee. */
export const deliveryFeeForZone = async (zoneId) => {
    const { deliveryFee } = await getFeeSettings({ zoneId });
    if (zoneId && mongoose.Types.ObjectId.isValid(String(zoneId))) {
        const override = await DMBZoneDeliveryFee.findOne({ zoneId, isActive: true }).lean();
        if (override) return { fee: Number(override.feePerOrder) || 0, source: 'zone' };
    }
    return { fee: Number(deliveryFee) || 0, source: 'platform' };
};

/** The one-time platform fee where the order is placed (its city's own amount, else the platform's). */
export const platformFee = async (zoneId = null) => Number((await getFeeSettings({ zoneId })).platformFee) || 0;

/** Commission % of a vendor type: the type's own rate when admin set one, else the platform rate. */
export const commissionPctForType = (settings, vendorType) => {
    const byType = settings?.commissionPctByType?.[vendorType];
    return byType !== null && byType !== undefined && Number.isFinite(Number(byType)) ? Number(byType) : Number(settings?.commissionPct) || 0;
};

/** Commission % for a vendor: their own rate when admin set one, else their vendor type's rate, else the platform rate. */
export const commissionPctFor = async (vendorId) => {
    const { FoodRestaurantCommission } = await import('../../food/admin/models/restaurantCommission.model.js');
    const valid = vendorId && mongoose.Types.ObjectId.isValid(String(vendorId));
    const own = valid ? await FoodRestaurantCommission.findOne({ restaurantId: vendorId, status: { $ne: false } }).select('defaultCommission').lean() : null;
    const value = Number(own?.defaultCommission?.value);
    if (own && Number.isFinite(value)) return value;
    const { FoodRestaurant } = await import('../../food/restaurant/models/restaurant.model.js');
    const vendor = valid ? await FoodRestaurant.findById(vendorId).select('vendorType').lean() : null;
    return commissionPctForType(await getFeeSettings(), vendor?.vendorType);
};

/** VAT % for meals and delivery in the city of a delivery zone (throws with a clear message when admin has not set it). */
export const vatForZone = async ({ zoneId, cityName } = {}) => {
    const { getCityVatRates } = await import('../../food/admin/services/cityVat.service.js');
    const { rates } = await getCityVatRates({ zoneId, cityName }, ['foodRestaurant', 'delivery']);
    return { foodVat: rates.foodRestaurant, deliveryVat: rates.delivery };
};

/** VAT % for pantry items in a city. */
export const pantryVatForZone = async ({ zoneId, cityName } = {}) => (await pantryVatRatesForZone({ zoneId, cityName })).foodVat;

/**
 * Pantry VAT of a city: items (required) and delivery (null when not set — only needed once a bag's delivery is charged,
 * the same delivery rate single meals and subscriptions use).
 */
export const pantryVatRatesForZone = async ({ zoneId, cityName } = {}) => {
    const { getCityVatRates } = await import('../../food/admin/services/cityVat.service.js');
    const { rates } = await getCityVatRates({ zoneId, cityName }, ['foodBasic']);
    return { foodVat: rates.foodBasic, deliveryVat: rates.delivery };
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
    // The currency customers of each city are really charged in (same rule as checkout), and the platform's own currency —
    // the platform amounts are in it; a city in another currency needs its own amounts.
    const { resolvePaymentContext } = await import('../../payments/payments.settings.js');
    const platformCurrency = (await resolvePaymentContext({}).catch(() => ({}))).currency || null;
    const chargeCurrency = new Map();
    for (const c of cities) chargeCurrency.set(String(c._id), (await resolvePaymentContext({ cityId: c._id }).catch(() => ({}))).currency || null);
    const ownFees = await cityFeesMap();
    const cityOfZone = new Map();
    const currencyOfZone = new Map();
    for (const c of cities) for (const z of c.zoneIds || []) { cityOfZone.set(String(z), c.name); currencyOfZone.set(String(z), chargeCurrency.get(String(c._id)) || null); }
    const feeOfZone = new Map(zoneFees.map((f) => [String(f.zoneId), Number(f.feePerOrder) || 0]));
    const pctOfVendor = new Map(commissions.filter((c) => Number.isFinite(Number(c.defaultCommission?.value))).map((c) => [String(c.restaurantId), Number(c.defaultCommission.value)]));
    return {
        settings,
        platformCurrency,
        cities: cities.map((c) => {
            const own = ownFees.get(String(c._id)) || {};
            return {
                _id: c._id, name: c.name, currency: c.currency, chargeCurrency: chargeCurrency.get(String(c._id)), status: c.status,
                vat: { foodRestaurant: c.vat?.foodRestaurant ?? null, foodBasic: c.vat?.foodBasic ?? null, delivery: c.vat?.delivery ?? null },
                fees: Object.fromEntries(CITY_FEE_FIELDS.map((f) => [f, own[f] ?? null]))
            };
        }),
        zones: zones.map((z) => ({ _id: z._id, name: z.name || z.zoneName || String(z._id), cityName: cityOfZone.get(String(z._id)) || '', currency: currencyOfZone.get(String(z._id)) || platformCurrency, isActive: z.isActive !== false, fee: feeOfZone.has(String(z._id)) ? feeOfZone.get(String(z._id)) : null })),
        vendors: vendors.map((v) => ({ _id: v._id, name: v.restaurantName, vendorType: v.vendorType, status: v.status, city: v.city || cityOfZone.get(String(v.zoneId)) || '', commissionPct: pctOfVendor.has(String(v._id)) ? pctOfVendor.get(String(v._id)) : null, typeCommissionPct: commissionPctForType(settings, v.vendorType) }))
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
