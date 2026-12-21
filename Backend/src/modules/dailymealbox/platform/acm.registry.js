/**
 * Admin Controls Matrix — controls added by Amendment v2 Extra (ACM-131 → ACM-183).
 *
 * The SOP delivers these to native apps through Firebase Remote Config. This platform is a web app (wrapped for
 * mobile), so the equivalent is: the value lives here on the server, the backend enforces it on every request, and
 * the apps re-fetch the public part from GET /api/v1/dmb/config (every 5 minutes and whenever the app regains focus),
 * which keeps the SOP's "applies within 15 minutes, no reinstall" promise.
 *
 * Every control has one or more typed fields. A value can be set platform-wide or, where `perCity` is true, overridden
 * for one AdminCity. `roles` lists the admin roles (besides SUPER_ADMIN, who can change everything) allowed to edit it.
 * `public: false` keeps a control out of the public config feed. `retired: true` always reads its defaults (stored values are
 * ignored) and is neither listed for nor editable by admins.
 */

import { ALL_TYPES as NOTIFICATION_TYPES } from '../notifications/preferences.js';

const VENDOR_TYPES = ['home_cook', 'cloud_kitchen', 'restaurant', 'catering'];
/** Every type a vendor can register as (the meal-making types + the pantry shop). */
export const REGISTRABLE_VENDOR_TYPES = [...VENDOR_TYPES, 'pantry_shop'];

const bool = (def) => ({ type: 'boolean', default: def });
const num = (def, min, max, extra = {}) => ({ type: 'number', default: def, min, max, ...extra });
const HHMM = '^([01][0-9]|2[0-3]):[0-5][0-9]$';
const time = (def, hint) => ({ type: 'string', default: def, pattern: HHMM, hint });

/**
 * PRD §13.6, §13.7, §13.10, §21.8 — the rules that make each meal-making vendor type work differently: how early its
 * orders lock (catering: 2 days before, 18:00), how much it may cook per day, and when its evening digest goes out.
 * Commission per type lives in Fee Management (fees.service.js), like every other charge.
 */
const vendorTypeRules = ({ days, minDays, maxDays, cutoff, earliest, latest, capacity, digest }) => ({
    cutoffDefaultDaysBefore: num(days, 0, 7, { hint: 'Default cutoff: days before the delivery day (0 = the same day)' }),
    cutoffDefaultTime: time(cutoff, 'Default cutoff time on that day (HH:MM)'),
    cutoffMinDaysBefore: num(minDays, 0, 7, { hint: 'Vendors may not choose fewer days before than this' }),
    cutoffMaxDaysBefore: num(maxDays, 0, 7, { hint: 'Vendors may not choose more days before than this' }),
    cutoffEarliestTime: time(earliest, 'Earliest cutoff time a vendor may choose'),
    cutoffLatestTime: time(latest, 'Latest cutoff time a vendor may choose'),
    maxDailyCapacity: num(capacity, 1, 100000, { hint: 'Most portions a vendor of this type may cook per day (all meals together)' }),
    eveningDigestTime: time(digest, "When vendors get tomorrow's forecast and their subscribers get tomorrow's menu")
});

/** Vendor type → its rules control. pantry_shop sells groceries on its own order windows and has none. */
export const VENDOR_TYPE_CONTROL = {
    home_cook: 'vendorTypeHomeCook',
    cloud_kitchen: 'vendorTypeCloudKitchen',
    restaurant: 'vendorTypeRestaurant',
    catering: 'vendorTypeCatering'
};

export const ACM_GROUPS = {
    visibility: 'Information visibility (Gap O)',
    slots: 'Delivery slots & days (Gaps A, Q, AJ)',
    plans: 'Plans & billing (Gaps C, D, L, AF, AG)',
    ratings: 'Ratings & reviews (Gaps R, T)',
    driver: 'Driver (Gaps B, Z, AD)',
    vendor: 'Vendor (Gaps AA, AB, AE, AH, AI, AL)',
    rotation: 'Smart Rotation (Gap AK)',
    integrations: 'Integrations (Gaps H, I, J)',
    marketing: 'Marketing & segments (Gap Y)',
    pricing: 'Pricing (Gap K)',
    payments: 'Payments — cash on delivery',
    legal: 'Legal & compliance (Gaps G, AC)',
    vendorTypes: 'Vendor types — registration, cutoffs, capacity, digest (PRD §13, §21.1, §21.8)'
};

export const ACM_CONTROLS = [
    // ─── Gap O — Information visibility (ACM-131 → ACM-145) ─────────────────────────────────────────────
    { acm: 131, key: 'visCustomerVat', group: 'visibility', audience: 'customer', item: 'VAT breakdown (B2C)', label: 'Customer sees food/delivery VAT lines on B2C checkout & receipts', fields: { enabled: bool(true) }, roles: [] },
    { acm: 132, key: 'visCustomerFees', group: 'visibility', audience: 'customer', item: 'Delivery & platform fee lines', label: 'Customer sees delivery fee and platform fee as separate lines', fields: { enabled: bool(true) }, roles: [] },
    { acm: 133, key: 'visCustomerVendorName', group: 'visibility', audience: 'customer', item: 'Vendor name on receipt', label: 'Vendor (maker) name printed on customer receipts', fields: { enabled: bool(true) }, roles: [] },
    { acm: 134, key: 'visCustomerDriverIdentity', group: 'visibility', audience: 'customer', item: 'Driver name & photo', label: 'Customer sees the driver\'s first name and photo while tracking', fields: { enabled: bool(true) }, roles: [] },
    { acm: 135, key: 'visCustomerDriverPhone', group: 'visibility', audience: 'customer', item: 'Driver phone number', label: 'Customer can see/call the driver\'s phone number', fields: { enabled: bool(false) }, roles: [] },
    { acm: 136, key: 'visVendorCustomerName', group: 'visibility', audience: 'vendor', item: 'Customer full name', label: 'Vendor sees the customer\'s full name (otherwise "Anna K.")', fields: { enabled: bool(false) }, roles: [] },
    { acm: 137, key: 'visVendorCustomerPhone', group: 'visibility', audience: 'vendor', item: 'Customer phone number', label: 'Vendor sees the customer\'s phone number', fields: { enabled: bool(false) }, roles: [] },
    { acm: 138, key: 'visVendorCustomerAddress', group: 'visibility', audience: 'vendor', item: 'Customer delivery address', label: 'Vendor sees the customer\'s delivery address', fields: { enabled: bool(false) }, roles: [] },
    { acm: 139, key: 'visVendorCommission', group: 'visibility', audience: 'vendor', item: 'Commission breakdown', label: 'Vendor sees the platform commission deducted per order', fields: { enabled: bool(true) }, roles: [] },
    { acm: 140, key: 'visVendorCustomerPaid', group: 'visibility', audience: 'vendor', item: 'Price the customer paid', label: 'Vendor sees the full price the customer paid (incl. delivery & fees)', fields: { enabled: bool(false) }, roles: [] },
    { acm: 141, key: 'visDriverCustomerName', group: 'visibility', audience: 'driver', item: 'Customer full name', label: 'Driver sees the customer\'s full name (otherwise "Anna K.")', fields: { enabled: bool(false) }, roles: [] },
    { acm: 142, key: 'visDriverCustomerPhone', group: 'visibility', audience: 'driver', item: 'Customer phone number', label: 'Driver sees the customer\'s phone number', fields: { enabled: bool(true) }, roles: [] },
    { acm: 143, key: 'visDriverOrderValue', group: 'visibility', audience: 'driver', item: 'Order value', label: 'Driver sees the order value', fields: { enabled: bool(false) }, roles: [] },
    { acm: 144, key: 'visDriverEarningsBreakdown', group: 'visibility', audience: 'driver', item: 'Earnings breakdown', label: 'Driver sees base / distance breakdown per delivery', fields: { enabled: bool(true) }, roles: [] },
    { acm: 145, key: 'visFleetDriverEarnings', group: 'visibility', audience: 'fleet', item: 'Driver earnings detail', label: 'Fleet partner sees each of its drivers\' earnings detail', fields: { enabled: bool(true) }, roles: [] },

    // ─── Gap A / Q — slots & days ─────────────────────────────────────────────────────────────────────────
    { acm: 146, key: 'customDaySelection', group: 'slots', label: 'Customers can pick specific delivery days (e.g. Mon/Wed/Fri)', fields: { enabled: bool(false) }, perCity: true, roles: [] },
    { acm: 147, key: 'perDaySlots', group: 'slots', label: 'Customers can choose a different slot for each delivery day', fields: { enabled: bool(false) }, perCity: true, roles: [] },
    { acm: 148, key: 'maxSlotsPerDay', group: 'slots', label: 'Maximum delivery slots a customer can subscribe to per day', fields: { value: num(1, 1, 6) }, perCity: true, roles: [] },

    // ─── Gaps C, D, L ─────────────────────────────────────────────────────────────────────────────────────
    { acm: 149, key: 'annualPlan', group: 'plans', label: 'Annual (12-month, paid upfront) plan at checkout', fields: { enabled: bool(false), discountPct: num(16.67, 0, 50, { step: 0.01, hint: '16.67% ≈ 2 months free' }) }, perCity: true, roles: [] },
    { acm: 150, key: 'trialOffer', group: 'plans', label: 'Discounted first week for new customers', fields: { enabled: bool(false), discountPct: num(50, 1, 100), minOrderAmount: num(0, 0, 100000, { hint: 'Minimum first-week total before the trial discount applies' }) }, perCity: true, roles: ['MARKETING_MANAGER'] },
    { acm: 151, key: 'fortnightlyPlan', group: 'plans', label: 'Fortnightly option (deliveries every other week, billed every 2 weeks)', fields: { enabled: bool(false) }, perCity: true, roles: [] },

    // ─── Gap G ────────────────────────────────────────────────────────────────────────────────────────────
    { acm: 153, key: 'holidayAutoImport', group: 'legal', label: 'Offer the yearly import of Polish public holidays (admin confirms each date)', fields: { enabled: bool(true) }, roles: [] },

    // ─── Gaps H, I, J ─────────────────────────────────────────────────────────────────────────────────────
    { acm: 154, key: 'googleAnalytics', group: 'integrations', label: 'Google Analytics 4 on the customer web app (after analytics-cookie consent)', fields: { enabled: bool(false), measurementId: { type: 'string', default: '', pattern: '^(G-[A-Z0-9]{4,20})?$', hint: 'e.g. G-XXXXXXXXXX' } }, roles: ['WEB_MANAGER'] },
    { acm: 155, key: 'mailchimpSync', group: 'integrations', label: 'Daily Mailchimp sync of opted-in customers (API key & audience in Integrations)', fields: { enabled: bool(false) }, roles: ['MARKETING_MANAGER'], public: false },
    { acm: 156, key: 'whatsappInvoices', group: 'integrations', label: 'Customers can receive invoices on WhatsApp', fields: { enabled: bool(false) }, roles: [] },

    // ─── Gap K ────────────────────────────────────────────────────────────────────────────────────────────
    { acm: 157, key: 'zoneDeliveryPricing', group: 'pricing', label: 'Per-zone delivery fee overrides — moved to Fee Management (a zone with its own fee always uses it)', fields: { enabled: bool(false) }, perCity: true, roles: ['CITY_MANAGER'], retired: true },

    // ─── Gaps T, R ────────────────────────────────────────────────────────────────────────────────────────
    { acm: 158, key: 'vendorReviewResponses', group: 'ratings', label: 'Vendors can respond to customer reviews', fields: { enabled: bool(true) }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 159, key: 'splitRatings', group: 'ratings', label: 'Separate meal / delivery / overall ratings (off = one overall rating)', fields: { enabled: bool(true) }, roles: [] },

    // ─── Gap W — admin override of customer notification preferences (no ACM number in the SOP) ───────────
    { acm: null, ref: 'W', key: 'forcedNotifications', group: 'marketing', label: 'Notification types delivered to every customer regardless of their preferences', fields: { types: { type: 'multiselect', options: NOTIFICATION_TYPES, default: [] } }, roles: [], public: false },

    // ─── Coupon / promo codes (Admin Controls Matrix ACM-19) ────────────────────────────────────────────────
    { acm: 19, key: 'couponCodes', group: 'marketing', label: 'Coupon / promo codes at subscription checkout (customers and offices), with a maximum discount', fields: {
        enabled: bool(true),
        maxDiscountPct: num(50, 1, 100, { hint: 'The most any coupon may take off the meals of an order, in % (coupons are capped at it)' })
    }, perCity: true, roles: ['MARKETING_MANAGER'] },

    // ─── Gap Y ────────────────────────────────────────────────────────────────────────────────────────────
    { acm: 160, key: 'customerSegments', group: 'marketing', label: 'Customer segments / groups for targeted campaigns', fields: { enabled: bool(false) }, roles: ['MARKETING_MANAGER'] },

    // ─── Gap AA ───────────────────────────────────────────────────────────────────────────────────────────
    { acm: 161, key: 'homeCookTrack1', group: 'vendor', label: 'Home cooks can join on Track 1 (działalność nierejestrowana)', fields: { enabled: bool(true) }, perCity: true, roles: [] },
    { acm: 162, key: 'track1Threshold', group: 'vendor', label: 'Track 1 monthly earnings limit and warning level', fields: { legalLimit: num(3499.5, 0, 1000000, { step: 0.01, hint: '75% of the minimum gross wage' }), warningPct: num(80, 1, 100), adminAlertAmount: num(3000, 0, 1000000, { step: 0.01 }) }, roles: [] },
    { acm: 163, key: 'sanepidGracePeriod', group: 'vendor', label: 'Days a Track 1 cook may trade before the Sanepid document is uploaded', fields: { days: num(30, 0, 180) }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 164, key: 'gmpTemplate', group: 'vendor', label: 'GMP/GHP template and Sanepid checklist served to Track 1 cooks', fields: { templateUrl: { type: 'string', default: '' }, checklistUrl: { type: 'string', default: '' }, version: { type: 'string', default: '1.0' }, language: { type: 'string', default: 'pl' } }, roles: ['WEB_MANAGER'] },
    { acm: 165, key: 'kitchenPhotoReview', group: 'vendor', label: 'Kitchen photos must be reviewed before a Track 1 cook goes live', fields: { required: bool(true), minPhotos: num(2, 1, 10) }, roles: ['CITY_MANAGER'] },

    // ─── Gaps AB, AC, AD ──────────────────────────────────────────────────────────────────────────────────
    { acm: 166, key: 'settlementStatements', group: 'vendor', label: 'Monthly settlement statements (Rozliczenie) for Track 1 cooks — 1st of month 06:00', fields: { enabled: bool(true) }, roles: [] },
    { acm: 167, key: 'preparedByCredit', group: 'visibility', audience: 'customer', item: '"Prepared by [first name]"', label: 'Show "Prepared by [cook first name]" on customer receipts', fields: { enabled: bool(false) }, roles: [] },
    { acm: 168, key: 'legalReacceptance', group: 'legal', label: 'Enforce re-acceptance of legal documents published with "requires re-acceptance"', fields: { enabled: bool(true) }, roles: ['WEB_MANAGER'] },
    { acm: 169, key: 'preferredFleetRequests', group: 'driver', label: 'Vendors may request their own preferred delivery partner', fields: { enabled: bool(true) }, roles: [] },

    // ─── Addendum 3 — AE, AF, AG, AH ──────────────────────────────────────────────────────────────────────
    { acm: 171, key: 'calendarPreviewDays', group: 'vendor', label: 'Days ahead the customer calendar shows upcoming meals', fields: { days: num(10, 2, 14) }, roles: [] },
    { acm: 172, key: 'familyBox', group: 'plans', label: 'Family Box (2–4 people, one delivery)', fields: { enabled: bool(true), discountPct: num(0, 0, 50), maxMembers: num(4, 2, 4) }, perCity: true, roles: [] },
    { acm: 173, key: 'selectMode', group: 'plans', label: 'Select mode — single meal, no subscription (its delivery fee is set in Fee Management)', fields: { enabled: bool(true) }, perCity: true, roles: [] },
    { acm: 174, key: 'medicalSpecialisms', group: 'vendor', label: 'Vendors can apply for medical diet specialisms', fields: { enabled: bool(true) }, roles: ['CITY_MANAGER'] },
    { acm: 175, key: 'dietitianBadgeValidity', group: 'vendor', label: 'Months a "Dietitian Certified" badge stays valid', fields: { months: num(12, 1, 36) }, roles: [] },

    // ─── Addendum 4 — AI, AJ ──────────────────────────────────────────────────────────────────────────────
    { acm: 176, key: 'ecoBadgeVerification', group: 'vendor', label: 'Eco-packaging badge needs admin verification (off = self-declared)', fields: { required: bool(true) }, roles: ['CITY_MANAGER'] },
    // Retired: vendors choose the delivery days of each subscription plan themselves, so weekends are always open.
    // Kept (always open, hidden from admin) so the code that still reads it keeps working.
    { acm: 177, key: 'weekendDelivery', group: 'slots', label: 'Weekend delivery days open to vendors and customers', fields: { saturday: bool(true), sunday: bool(true) }, perCity: true, roles: ['CITY_MANAGER'], retired: true },

    // ─── Addendum 5 — AK ──────────────────────────────────────────────────────────────────────────────────
    { acm: 178, key: 'smartRotation', group: 'rotation', label: 'Smart Rotation (2–5 makers, different kitchen each day)', fields: { enabled: bool(false) }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 179, key: 'rotationMaxMakers', group: 'rotation', label: 'Maximum makers in one rotation', fields: { value: num(5, 2, 7) }, roles: [] },
    { acm: 180, key: 'rotationVendorTypes', group: 'rotation', label: 'Vendor types allowed in rotations', fields: { allowed: { type: 'multiselect', options: VENDOR_TYPES, default: VENDOR_TYPES } }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 181, key: 'rotationMinDaysPerMaker', group: 'rotation', label: 'Minimum days assigned to each maker', fields: { value: num(1, 1, 3) }, roles: [] },

    // ─── Addendum 6 — AL ──────────────────────────────────────────────────────────────────────────────────
    { acm: 182, key: 'temperatureLabels', group: 'vendor', label: 'Which 🔥 Hot / ❄ Cold labels customers see', fields: { display: { type: 'enum', options: ['both', 'hot_only', 'cold_only', 'hidden'], default: 'both' } }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 183, key: 'temperatureMandatory', group: 'vendor', label: 'Vendors must choose Hot or Cold before publishing a meal', fields: { enabled: bool(true) }, roles: [] },

    // ─── Subscription plans owned by vendors ──────────────────────────────────────────────────────────────
    { acm: 184, key: 'subscriptionPlatformFee', group: 'plans', label: 'One-time platform fee per subscription — moved to Fee Management', fields: { enabled: bool(false), amount: num(0, 0, 1000, { step: 0.5 }) }, roles: [], retired: true },

    // ─── Delivery architecture — Zone x Slot driver assignment (planned the day before) ───────────────────
    { acm: 185, key: 'driverAssignment', group: 'driver', label: 'Day-before driver assignment: how long a driver has to accept, when admin is warned about uncovered zone/slot cells, and the daily planning reminder', fields: {
        responseHours: num(6, 1, 48, { hint: 'Hours a driver has to accept or decline an assignment before it expires (admin is alerted)' }),
        noCoverageAlertHours: num(2, 0, 48, { hint: 'Alert admin when a zone/slot with orders still has no accepted driver this many hours before the slot starts' }),
        planningReminderTime: { type: 'string', default: '18:00', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', hint: 'HH:MM - each day admin is reminded of tomorrow zone/slot cells that still have no driver' }
    }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 186, key: 'driverPromotions', group: 'driver', label: 'Driver promotions (bonuses and rate boosts on top of the delivery rate)', fields: {
        enabled: bool(true),
        maxActive: num(5, 1, 50, { hint: 'Most promotions that may run at the same time in one city' })
    }, perCity: true, roles: ['CITY_MANAGER', 'MARKETING_MANAGER'] },

    // ─── Delivery architecture — hubs and cross-zone delivery ─────────────────────────────────────────────
    { acm: 187, key: 'crossZoneDelivery', group: 'driver', label: 'Cross-zone delivery through hubs (a customer can order from a vendor in another zone; the surcharge is set in Fee Management)', fields: {
        enabled: bool(true)
    }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 188, key: 'hubOperations', group: 'driver', label: 'Hub operations: hand-off buffer, holding limits, PIN lifetimes and the travel speed used to check a hand-off is possible', fields: {
        handoffBufferMinutes: num(15, 0, 240, { hint: 'The item must reach the hub this many minutes before the zone drivers start' }),
        maxHoldingMinutes: num(60, 1, 1440, { hint: 'Admin is alerted when an item stays at a hub longer than this' }),
        dropPinHours: num(2, 1, 24, { hint: 'Lifetime of the drop-off PIN (PIN 1)' }),
        pickupPinHours: num(4, 1, 48, { hint: 'Lifetime of the pickup PIN (PIN 2)' }),
        defaultCapacity: num(50, 1, 1000, { hint: 'Items a hub may hold at once, unless the hub sets its own' }),
        travelSpeedKmh: num(20, 1, 120, { hint: 'Average speed used to check a source driver can reach the hub in time' })
    }, perCity: true, roles: ['CITY_MANAGER'] },

    // ─── Cash on delivery (PRD §8.6) — one switch per city drives checkout, driver collection and finance together ──
    { acm: 189, key: 'cashOnDelivery', group: 'payments', label: 'Cash on delivery: subscriptions paid in cash at the door, per delivery (the driver cash limit is set under Delivery Cash Limit)', fields: {
        enabled: bool(false),
        subscriptions: { ...bool(true), hint: 'Customers may choose "Pay per delivery" when subscribing. Turning this (or the city switch) off asks current cash subscribers to choose an online payment, with 7 days of grace.' },
        select: { ...bool(true), hint: 'Customers may pay a single meal (Select order) in cash at the door. The same phone, debt and per-delivery cash limit rules apply.' },
        maxAmountPerDelivery: num(150, 1, 100000, { step: 0.5, hint: 'Highest cash amount one delivery may carry. Plans with a costlier delivery cannot be paid in cash.' }),
        strikesToBlock: num(2, 1, 10, { hint: 'Failed cash deliveries (customer not home, refused or could not pay) that block cash on delivery for the customer' }),
        strikeWindowDays: num(60, 1, 365, { hint: 'Strikes older than this many days are not counted' }),
        noShowFee: { ...bool(false), hint: 'On: the value of a cash delivery the customer missed becomes their debt (they cannot use cash again until Customer Service clears it). Off: only the strike is recorded.' }
    }, perCity: true, roles: ['CITY_MANAGER'] },

    // ─── Reward points — earned per delivered meal, spent as a discount on online checkout ─────────────────────
    { acm: 190, key: 'loyaltyPoints', group: 'marketing', label: 'Reward points: customers earn points for every delivered meal and spend them as a discount at online checkout', fields: {
        enabled: bool(true),
        pointsPerDelivery: num(10, 0, 1000, { hint: 'Points a customer earns when a meal box is delivered (office employees do not earn points)' }),
        pointValue: num(0.01, 0.001, 10, { step: 0.001, hint: 'Money value of one point in the order currency (0.01 = 100 points are worth 1.00)' }),
        minRedeemPoints: num(100, 1, 100000, { hint: 'Smallest number of points a customer can spend at once' }),
        maxRedeemPct: num(50, 1, 90, { hint: 'Highest share of an order total that points can pay for' }),
        welcomeBonusPoints: num(50, 0, 100000, { hint: 'Points a new customer gets once when they sign up (0 = off)' }),
        profileCompletePoints: num(25, 0, 100000, { hint: 'Points once the customer has filled in name, email and date of birth (0 = off)' }),
        firstSubscriptionPoints: num(100, 0, 100000, { hint: 'Points once the customer starts their first paid or cash subscription (0 = off)' })
    }, roles: ['MARKETING_MANAGER'] },

    // ─── Vendor types (PRD §13, §21.1 vendor_types.enabled / registration.vendor.paused, §21.8) ─────────────
    { acm: 191, key: 'vendorTypesEnabled', group: 'vendorTypes', label: 'Vendor types active in this city: a disabled type disappears from vendor registration, the customer Plans filter and Smart Rotation (its existing vendors keep running until a city manager decides)', fields: {
        types: { type: 'multiselect', options: REGISTRABLE_VENDOR_TYPES, default: REGISTRABLE_VENDOR_TYPES }
    }, perCity: true, roles: [] },
    { acm: 192, key: 'vendorRegistrationPaused', group: 'vendorTypes', label: 'Pause new vendor registrations per type (the register page shows "Applications are currently paused"; existing vendors are unaffected)', fields: {
        types: { type: 'multiselect', options: REGISTRABLE_VENDOR_TYPES, default: [] }
    }, perCity: true, roles: ['CITY_MANAGER'] },
    { acm: 193, key: 'vendorTypeHomeCook', group: 'vendorTypes', label: 'Home cook — order cutoff limits, daily capacity and evening digest', fields: vendorTypeRules({ days: 1, minDays: 1, maxDays: 1, cutoff: '20:00', earliest: '18:00', latest: '22:00', capacity: 50, digest: '19:00' }), perCity: true, roles: [] },
    { acm: 194, key: 'vendorTypeCloudKitchen', group: 'vendorTypes', label: 'Cloud kitchen — order cutoff limits, daily capacity and evening digest', fields: vendorTypeRules({ days: 0, minDays: 0, maxDays: 0, cutoff: '10:00', earliest: '08:00', latest: '12:00', capacity: 300, digest: '20:00' }), perCity: true, roles: [] },
    { acm: 195, key: 'vendorTypeRestaurant', group: 'vendorTypes', label: 'Restaurant — order cutoff limits, daily capacity and evening digest', fields: vendorTypeRules({ days: 0, minDays: 0, maxDays: 0, cutoff: '10:00', earliest: '08:00', latest: '12:00', capacity: 500, digest: '20:00' }), perCity: true, roles: [] },
    { acm: 196, key: 'vendorTypeCatering', group: 'vendorTypes', label: 'Catering — orders close days ahead (default 2 days before at 18:00), large daily capacity, early evening digest', fields: vendorTypeRules({ days: 2, minDays: 1, maxDays: 3, cutoff: '18:00', earliest: '00:00', latest: '23:59', capacity: 1000, digest: '18:00' }), perCity: true, roles: [] }
];

/**
 * Plain-English "what is this for" note per control, shown to admins under each control on the Controls page.
 * Retired controls are hidden from admins and have none.
 */
export const ACM_HELP = {
    // Information visibility
    visCustomerVat: 'Shows the customer how much of the price is VAT on food and on delivery. Keep on for transparent B2C receipts.',
    visCustomerFees: 'Shows the delivery fee and the platform fee as their own lines instead of one combined total.',
    visCustomerVendorName: 'Prints which kitchen made the food on the customer receipt.',
    visCustomerDriverIdentity: "Lets the customer see the driver's first name and photo while tracking, so they know who is at the door.",
    visCustomerDriverPhone: "Lets the customer see and call the driver's phone number. Off by default to protect the driver's privacy.",
    visVendorCustomerName: 'Shows the vendor the full customer name. Off = the vendor only sees a short form like "Anna K." (privacy).',
    visVendorCustomerPhone: "Shows the vendor the customer's phone number. Normally off: drivers, not vendors, contact customers.",
    visVendorCustomerAddress: 'Shows the vendor where the customer lives. Normally off: only the driver needs the address.',
    visVendorCommission: 'Shows the vendor how much platform commission was taken from each order, so payouts are easy to understand.',
    visVendorCustomerPaid: 'Shows the vendor the full amount the customer paid, including delivery and fees. Off = the vendor sees only their own share.',
    visDriverCustomerName: 'Shows the driver the full customer name. Off = a short form like "Anna K.".',
    visDriverCustomerPhone: "Shows the driver the customer's phone number so they can call if they cannot find the door.",
    visDriverOrderValue: 'Shows the driver how much the order is worth. Usually off for safety.',
    visDriverEarningsBreakdown: 'Shows the driver how each delivery pay is made up (base, distance).',
    visFleetDriverEarnings: 'Lets a fleet partner see the detailed earnings of each of its own drivers.',
    // Slots & days
    customDaySelection: 'Lets customers choose exactly which weekdays they want deliveries (e.g. Mon, Wed, Fri) instead of only fixed day sets. Price is pro-rated for the chosen days.',
    perDaySlots: 'Lets a customer pick a different delivery time slot for different days (e.g. lunch on Monday, dinner on Tuesday).',
    maxSlotsPerDay: 'Caps how many delivery slots one customer can subscribe to on the same day (e.g. breakfast + lunch = 2).',
    // Plans & billing
    annualPlan: 'Offers a 12-month plan paid upfront at a discount. Good for locking in loyal customers.',
    trialOffer: "Gives new customers a discount on their first week so they can try the service cheaply.",
    fortnightlyPlan: 'Offers a plan with deliveries every other week, billed every two weeks.',
    familyBox: 'Lets one subscription feed 2–4 people in one delivery, with an optional discount.',
    selectMode: 'Lets customers buy a single meal without subscribing.',
    // Legal
    holidayAutoImport: 'Each year offers to import Polish public holidays as no-delivery days. An admin still confirms every date.',
    legalReacceptance: 'When new Terms or Privacy Policy versions are published as "requires re-acceptance", users must accept them again before continuing.',
    // Integrations
    googleAnalytics: 'Turns on Google Analytics 4 tracking on the customer web app (only for customers who accepted analytics cookies).',
    mailchimpSync: 'Sends customers who agreed to marketing to your Mailchimp audience once a day, for email campaigns.',
    whatsappInvoices: 'Lets customers choose to receive their invoices on WhatsApp.',
    // Ratings
    vendorReviewResponses: 'Lets vendors publicly reply to customer reviews.',
    splitRatings: 'Customers rate the meal and the delivery separately, so a late driver does not lower the kitchen\'s score. Off = one overall rating.',
    // Marketing
    forcedNotifications: 'Picks notification types that every customer receives even if they turned that category off (use only for important messages).',
    customerSegments: 'Lets the marketing team group customers (e.g. "inactive 30 days") and target campaigns at those groups.',
    couponCodes: 'Turns coupon codes on or off at checkout for customers and offices, and sets the highest discount any coupon may give on the meals. Coupons are created under Marketing › Coupons.',
    loyaltyPoints: 'Reward points: customers earn points for delivered meals and sign-up milestones and spend them as a discount at checkout.',
    // Vendor
    homeCookTrack1: 'Lets home cooks join without a registered business (Polish "unregistered activity"), within a monthly earnings limit.',
    track1Threshold: 'The monthly earnings limit for Track 1 home cooks, when they get warned, and when admin is alerted, so they stay within the legal limit.',
    sanepidGracePeriod: 'How many days a new Track 1 cook may sell before they must upload their Sanepid (sanitary) document.',
    gmpTemplate: 'The hygiene (GMP/GHP) template and Sanepid checklist that Track 1 cooks download to prepare their kitchen.',
    kitchenPhotoReview: 'Requires an admin to check photos of a home cook\'s kitchen before they can go live, and sets how many photos are needed.',
    settlementStatements: 'Creates a monthly earnings statement for each Track 1 cook on the 1st of the month.',
    preparedByCredit: 'Shows "Prepared by [cook\'s first name]" on customer receipts, a personal touch for home cooks.',
    calendarPreviewDays: 'How many days ahead customers can see their upcoming meals in the calendar.',
    medicalSpecialisms: 'Lets vendors apply for medical diet badges (e.g. diabetic, renal), which an admin approves.',
    dietitianBadgeValidity: 'How long a "Dietitian Certified" badge lasts before the vendor must renew it.',
    ecoBadgeVerification: 'On = an admin must verify a vendor\'s eco-packaging before they get the eco badge. Off = vendors can declare it themselves.',
    temperatureLabels: 'Which Hot / Cold labels customers see on meals (both, only one, or none).',
    temperatureMandatory: 'Vendors must mark every meal as Hot or Cold before they can publish it.',
    // Driver
    preferredFleetRequests: 'Lets vendors ask to be served by their own preferred delivery partner.',
    driverAssignment: 'Settings for planning drivers the day before: how long a driver has to accept, when admin is warned about uncovered zones/slots, and the daily planning reminder.',
    driverPromotions: 'Lets admin run driver bonuses and pay boosts, and limits how many can run at once in a city.',
    crossZoneDelivery: 'Lets customers order from a vendor in another zone of the same city; the food goes through a hub. The surcharge is set in Fee Management.',
    hubOperations: 'Timing and capacity rules for hubs: hand-off buffer, how long items may wait, PIN lifetimes and hub capacity.',
    // Smart Rotation
    smartRotation: 'Lets a customer get meals from 2–5 different kitchens, one per day, in one subscription for more variety.',
    rotationMaxMakers: 'The most kitchens allowed in one Smart Rotation subscription.',
    rotationVendorTypes: 'Which kinds of vendors (home cook, restaurant, etc.) can be part of a Smart Rotation.',
    rotationMinDaysPerMaker: 'The fewest days each kitchen gets in a rotation, so no kitchen gets a tiny share.',
    // Payments
    cashOnDelivery: 'Lets customers pay for subscriptions in cash at the door, with a cash limit per delivery and blocking after repeated failed cash deliveries.',
    // Vendor types
    vendorTypesEnabled: 'Which vendor types (home cook, cloud kitchen, restaurant, catering, pantry shop) are active in the city. A disabled type cannot register and is hidden from customers.',
    vendorRegistrationPaused: 'Temporarily stops new sign-ups for chosen vendor types (e.g. when a city has enough restaurants). Existing vendors keep working.',
    vendorTypeHomeCook: 'Rules for home cooks: when orders close, the most portions per day, and when the evening summary is sent.',
    vendorTypeCloudKitchen: 'Rules for cloud kitchens: when orders close, the most portions per day, and when the evening summary is sent.',
    vendorTypeRestaurant: 'Rules for restaurants: when orders close, the most portions per day, and when the evening summary is sent.',
    vendorTypeCatering: 'Rules for catering: orders close days ahead, large daily capacity, and an early evening summary.'
};

/** Information that can never be hidden (EU law) — shown locked in the visibility matrix. */
export const EU_LOCKED_VISIBILITY = [
    { audience: 'customer', item: 'Final price the customer pays', citation: 'Directive 2011/83/EU art. 6(1)(e) and Directive 98/6/EC — total price must be shown' },
    { audience: 'customer', item: 'B2B VAT invoice breakdown', citation: 'Council Directive 2006/112/EC art. 226 — mandatory invoice details' },
    { audience: 'customer', item: 'B2C receipt total', citation: 'Polish VAT Act art. 111 / fiscal receipt rules' },
    { audience: 'all', item: 'GDPR privacy notice', citation: 'GDPR art. 13 — information to be provided to the data subject' }
];

export const ACM_BY_KEY = Object.fromEntries(ACM_CONTROLS.map((c) => [c.key, c]));
export const ACM_BY_NUMBER = Object.fromEntries(ACM_CONTROLS.filter((c) => c.acm).map((c) => [c.acm, c]));

export const defaultValueOf = (control) =>
    Object.fromEntries(Object.entries(control.fields).map(([k, f]) => [k, Array.isArray(f.default) ? [...f.default] : f.default]));

/** Validates and coerces a (partial) value for a control. Throws with a readable message. */
export const coerceValue = (control, input = {}) => {
    const out = {};
    for (const [name, field] of Object.entries(control.fields)) {
        if (!(name in input)) continue;
        const raw = input[name];
        switch (field.type) {
            case 'boolean':
                out[name] = raw === true || raw === 'true' || raw === 1 || raw === 'on';
                break;
            case 'number': {
                const n = Number(raw);
                if (!Number.isFinite(n)) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: must be a number`);
                if (field.min !== undefined && n < field.min) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: minimum is ${field.min}`);
                if (field.max !== undefined && n > field.max) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: maximum is ${field.max}`);
                out[name] = n;
                break;
            }
            case 'enum':
                if (!field.options.includes(raw)) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: must be one of ${field.options.join(', ')}`);
                out[name] = raw;
                break;
            case 'multiselect': {
                const list = (Array.isArray(raw) ? raw : String(raw || '').split(',')).map((s) => String(s).trim()).filter(Boolean);
                const bad = list.filter((v) => !field.options.includes(v));
                if (bad.length) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: unknown option(s) ${bad.join(', ')}`);
                out[name] = [...new Set(list)];
                break;
            }
            default: {
                const s = String(raw ?? '').trim().slice(0, 500);
                if (field.pattern && !new RegExp(field.pattern).test(s)) throw new Error(`${control.acm ? `ACM-${control.acm}` : control.key} ${name}: invalid format`);
                out[name] = s;
            }
        }
    }
    return out;
};
