/**
 * Vendor types (PRD §13.6, §13.7, §13.10, §21.1, §21.8) — what makes a catering kitchen different from a restaurant:
 * orders lock days ahead (default 2 days before, 18:00), a large daily capacity, an early evening digest, its own
 * commission rate, and per-city switches for registering the type at all.
 *
 * Needs a LOCAL MongoDB:   AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27017 node --test tests/vendorTypeRules.test.mjs
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect, seedWorld, setControl, clearControls, nextPhone, WARSAW } from './helpers/amendmentFixtures.mjs';

let w, rules, pricing, checkout, gen, subSvc, manage, fees, time, catering, cateringMeal;

before(async () => {
    await connect('vendor_type_rules_test');
    w = await seedWorld();
    rules = await import('../src/modules/dailymealbox/platform/vendorTypeRules.js');
    pricing = await import('../src/modules/dailymealbox/subscription/pricing.service.js');
    checkout = await import('../src/modules/dailymealbox/subscription/subscriptionCheckout.service.js');
    gen = await import('../src/modules/dailymealbox/subscription/orderGeneration.js');
    subSvc = await import('../src/modules/dailymealbox/subscription/subscription.service.js');
    manage = await import('../src/modules/dailymealbox/subscription/subscriptionManage.service.js');
    fees = await import('../src/modules/dailymealbox/platform/fees.service.js');
    time = await import('../src/utils/platformTime.js');
    await (await import('../src/modules/dailymealbox/deliverySlot/deliverySlot.service.js')).listSlots();
    catering = await w.FoodRestaurant.create({
        restaurantName: 'Wesele Catering', ownerName: 'Ewa', ownerPhone: nextPhone(), status: 'approved', zoneId: w.zone._id,
        vendorType: 'catering', deliveryWeekdays: [0, 1, 2, 3, 4, 5, 6],
        location: { type: 'Point', coordinates: [WARSAW.lng, WARSAW.lat], latitude: WARSAW.lat, longitude: WARSAW.lng }
    });
    cateringMeal = await w.DMBMealPlan.create({ vendorId: catering._id, name: 'Bigos', pricePerDay: 22, city: 'Warsaw', status: 'active' });
});
after(disconnect);

beforeEach(async () => {
    await clearControls();
    await setControl('weekendDelivery', { saturday: true, sunday: true });
    await setControl('maxSlotsPerDay', { value: 3 });
    await w.DMBSubscription.deleteMany({});
    await w.DMBDailyOrder.deleteMany({});
    await w.FoodRestaurant.updateOne({ _id: catering._id }, { $set: { orderCutoff: {}, dailyCapacity: null, eveningDigestSentFor: '' } });
    rules.invalidateVendorRules();
});

const day = (n) => time.storageDateStr(time.addDays(time.localToday(), n));
const at = (n, hhmm) => time.zonedInstant(day(n), hhmm); // local wall-clock time n days from today
const cateringInput = (over = {}) => ({
    subscriptionPlanId: String(w.plans.weekFull._id),
    vendorId: String(catering._id),
    zoneId: String(w.zone._id),
    meals: [{ mealPlanId: String(cateringMeal._id), quantity: 1 }],
    deliverySlots: ['lunch'],
    ...over
});
const activeCateringSub = async () => {
    const { subscription } = await checkout.createPendingSubscription({ userId: w.user._id, input: cateringInput(), deliveryAddress: w.address });
    await subSvc.activateSubscription(subscription.subscriptionId);
    return w.DMBSubscription.findOne({ subscriptionId: subscription.subscriptionId }).lean();
};

test('catering defaults follow the PRD: 2 days before at 18:00 (1–3 days allowed), 1000 portions, digest 18:00', async () => {
    const r = await rules.typeRules('catering', { zoneId: w.zone._id });
    assert.deepEqual(r.defaultCutoff, { daysBefore: 2, time: '18:00' });
    assert.deepEqual([r.minDays, r.maxDays, r.maxDailyCapacity, r.eveningDigestTime], [1, 3, 1000, '18:00']);
    const rest = await rules.typeRules('restaurant');
    assert.deepEqual([rest.defaultCutoff.daysBefore, rest.defaultCutoff.time, rest.maxDailyCapacity], [0, '10:00', 500]);
    assert.equal(await rules.typeRules('pantry_shop'), null, 'pantry shops have no cutoff of their own');
});

test('a catering delivery locks 2 days before at 18:00; a home cook delivery 3 days out is still open', async () => {
    const d = day(4);
    assert.equal((await rules.vendorCutoffAt(catering, d)).getTime(), at(2, '18:00').getTime());
    assert.equal(await rules.vendorLockReason(catering._id, d, { now: at(2, '17:59') }), null);
    assert.match(await rules.vendorLockReason(catering._id, d, { now: at(2, '18:00') }), /Wesele Catering closes orders 2 days before at 18:00/);
    assert.equal(time.storageDateStr(await rules.earliestOpenDate(catering._id, { now: at(0, '10:00') })), day(2));
    assert.equal(time.storageDateStr(await rules.earliestOpenDate(catering._id, { now: at(0, '18:30') })), day(3));

    // The customer-side lock check (skip, swap, address, COD) uses it too.
    assert.match(await manage.orderLockReason({ deliveryDate: time.addDays(time.localToday(), 1), deliverySlot: 'lunch', vendorId: catering._id }), /closes orders/);
    assert.equal(await manage.orderLockReason({ deliveryDate: time.addDays(time.localToday(), 3), deliverySlot: 'lunch', vendorId: w.vendor._id }), null);
});

test('checkout: a catering subscription cannot start before its first open day; without a date it starts there', async () => {
    const open = time.storageDateStr(await rules.earliestOpenDate(catering._id));
    await assert.rejects(pricing.quoteSubscription(cateringInput({ startDate: day(1) }), { userId: w.user._id }), (err) => {
        assert.equal(err.code, 'START_TOO_EARLY');
        assert.equal(err.details.earliestStartDate, open);
        assert.match(err.message, /closes orders 2 days before at 18:00/);
        return true;
    });
    const q = await pricing.quoteSubscription(cateringInput(), { userId: w.user._id });
    assert.equal(q.earliestStartDate, open);
    assert.ok(q.firstDeliveryDate >= open);
    // A restaurant can still start tomorrow.
    const r = await pricing.quoteSubscription({ ...cateringInput(), vendorId: String(w.vendor2._id), meals: [{ mealPlanId: String(w.bistroMeal._id), quantity: 1 }], subscriptionPlanId: String(w.plans.weekMF._id), startDate: undefined }, { userId: w.user._id });
    assert.ok(r.earliestStartDate < open);
});

test('daily capacity: the vendor sets it within the type maximum, and a full day is "fully booked"', async () => {
    await assert.rejects(rules.updateVendorTypeSettings(catering._id, { dailyCapacity: 1001 }), /between 1 and 1000/);
    const s = await rules.updateVendorTypeSettings(catering._id, { dailyCapacity: 2 });
    assert.equal(s.effectiveCapacity, 2);
    await activeCateringSub(); // 1 portion a day
    await assert.rejects(pricing.quoteSubscription(cateringInput({ meals: [{ mealPlanId: String(cateringMeal._id), quantity: 2 }] }), { userId: w.user._id }), (err) => {
        assert.equal(err.code, 'VENDOR_FULLY_BOOKED');
        assert.match(err.message, /fully booked/);
        return true;
    });
    // One more portion still fits.
    await pricing.quoteSubscription(cateringInput(), { userId: w.user._id });
});

test('cutoff settings: only inside the type limits; a change counts after 24 h and never loosens a lock before that', async () => {
    await assert.rejects(rules.updateVendorTypeSettings(catering._id, { cutoff: { daysBefore: 4, time: '18:00' } }), /between 1 and 3 days/);
    await assert.rejects(rules.updateVendorTypeSettings(catering._id, { cutoff: { daysBefore: 2, time: '25:00' } }), /cutoff time/);
    await assert.rejects(rules.updateVendorTypeSettings(w.vendor2._id, { cutoff: { daysBefore: 1, time: '10:00' } }), /always on the delivery day/);

    let s = await rules.updateVendorTypeSettings(catering._id, { cutoff: { daysBefore: 3, time: '12:00' } });
    assert.deepEqual(s.cutoffInForce, { daysBefore: 3, time: '12:00' }, 'stricter → applies at once');
    assert.ok(s.pendingUntil);
    s = await rules.updateVendorTypeSettings(catering._id, { cutoff: { daysBefore: 1, time: '10:00' } });
    assert.deepEqual(s.cutoff, { daysBefore: 1, time: '10:00' });
    assert.deepEqual(s.cutoffInForce, { daysBefore: 3, time: '12:00' }, 'looser → the old cutoff holds for 24 h');
    const later = new Date(Date.now() + 25 * 3600_000);
    assert.deepEqual(await rules.vendorCutoff(catering._id, { now: later }), { daysBefore: 1, time: '10:00' });
    s = await rules.updateVendorTypeSettings(catering._id, { cutoff: null });
    assert.equal(s.usesDefaultCutoff, true);
});

test('locked deliveries become vendor orders as soon as they lock (catering buys ingredients 2 days ahead)', async () => {
    const sub = await activeCateringSub();
    const first = time.storageDateStr(sub.startDate);
    const lockMoment = time.zonedInstant(time.storageDateStr(time.addDays(time.dateOnlyFromStr(first), -2)), '18:01');
    const before = await w.DMBDailyOrder.countDocuments({ subscriptionId: sub._id, deliveryDate: time.dateOnlyFromStr(first) });
    await gen.generateLockedAhead(lockMoment);
    const after = await w.DMBDailyOrder.countDocuments({ subscriptionId: sub._id, deliveryDate: time.dateOnlyFromStr(first) });
    assert.equal(before, 0, 'not created by the normal today/tomorrow run');
    assert.equal(after, 1, 'the order exists once its cutoff passed');
});

test('pause starts after the deliveries the catering kitchen already locked', async () => {
    const sub = await activeCateringSub();
    const open = await rules.earliestOpenDate(catering._id);
    const tomorrow = time.addDays(time.localToday(), 1);
    const expectedStart = open > tomorrow ? open : tomorrow;
    const paused = await subSvc.pauseSubscription({ subscriptionId: sub.subscriptionId, userId: w.user._id, pauseDays: 1 });
    assert.equal(time.storageDateStr(paused.pausedUntil), time.storageDateStr(time.addDays(expectedStart, 1)));
});

test('registration: a type switched off or paused in a city cannot register there', async () => {
    const ctx = { zoneId: w.zone._id };
    assert.equal((await rules.registrationStatus('catering', ctx)).ok, true);
    await setControl('vendorRegistrationPaused', { types: ['catering'] }, w.city._id);
    assert.equal((await rules.registrationStatus('catering', ctx)).code, 'REGISTRATION_PAUSED');
    assert.equal((await rules.registrationStatus('catering', {})).ok, true, 'other cities are unaffected');
    await setControl('vendorTypesEnabled', { types: ['home_cook', 'restaurant'] }, w.city._id);
    assert.equal((await rules.registrationStatus('catering', ctx)).code, 'VENDOR_TYPE_DISABLED');
    assert.deepEqual((await rules.registrationOptions(ctx)).map((o) => o.type), ['home_cook', 'restaurant']);
});

test('commission: vendor own rate → vendor type rate → platform rate', async () => {
    await fees.updateFeeSettings({ commissionPct: 15, commissionPctByType: { catering: 18 } });
    assert.equal(await fees.commissionPctFor(catering._id), 18);
    assert.equal(await fees.commissionPctFor(w.vendor._id), 15, 'home cook has no type rate → platform rate');
    await fees.setVendorCommission(catering._id, 12);
    assert.equal(await fees.commissionPctFor(catering._id), 12);
    await fees.setVendorCommission(catering._id, null);
    await assert.rejects(fees.updateFeeSettings({ commissionPctByType: { catering: 120 } }), /between 0 and 100/);
    await fees.updateFeeSettings({ commissionPctByType: { catering: null } });
    assert.equal(await fees.commissionPctFor(catering._id), 15);
});

test('evening digest goes out once, at the vendor type time (catering 18:00, restaurants 20:00)', async () => {
    const tomorrow = time.addDays(time.localToday(), 1);
    for (const v of [catering, w.vendor2]) {
        await w.DMBDailyOrder.create({ orderType: 'subscription', subscriptionId: new w.DMBDailyOrder.base.Types.ObjectId(), userId: w.user._id, vendorId: v._id, zoneId: w.zone._id, meals: [{ mealPlanId: cateringMeal._id, name: 'Bigos', quantity: 3 }], deliveryDate: tomorrow, deliverySlot: 'lunch', status: 'scheduled' });
    }
    await w.FoodRestaurant.updateOne({ _id: w.vendor2._id }, { $set: { eveningDigestSentFor: '' } });
    const r1 = await rules.eveningDigestSweep(at(0, '18:30'));
    assert.equal(r1.vendors, 1, 'only catering at 18:30');
    assert.equal((await w.FoodRestaurant.findById(catering._id).lean()).eveningDigestSentFor, day(1));
    assert.equal((await rules.eveningDigestSweep(at(0, '18:45'))).vendors, 0, 'sent once');
    assert.equal((await rules.eveningDigestSweep(at(0, '20:05'))).vendors, 1, 'the restaurant at 20:00');
});
