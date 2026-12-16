/**
 * Fee Management: one settings document for every customer charge and the vendor commission, VAT per city.
 * The first read carries over what the older pages and controls held, so prices do not jump on deploy.
 * Needs a LOCAL MongoDB:   AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/feeManagement.test.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect, seedWorld, setControl, nextPhone, WARSAW } from './helpers/amendmentFixtures.mjs';

let w, fees, gdansk, gdZone, zoneFee;

before(async () => {
    await connect('fee_management_test');
    w = await seedWorld();
    fees = await import('../src/modules/dailymealbox/platform/fees.service.js');
    zoneFee = await import('../src/modules/dailymealbox/platform/zoneFee.js');
    await (await import('../src/modules/dailymealbox/deliverySlot/deliverySlot.service.js')).listSlots();

    // What the older pages and controls held before Fee Management existed.
    await setControl('subscriptionPlatformFee', { enabled: true, amount: 4 });
    await setControl('selectMode', { enabled: true, oneTimeFeeMultiplier: 2 });
    await setControl('crossZoneDelivery', { enabled: true, surchargePln: 6 });
    await setControl('zoneDeliveryPricing', { enabled: false });
    await setControl('zoneDeliveryPricing', { enabled: true }, w.city._id);
    const { PantryFeeSettings } = await import('../src/modules/dailymealbox/platform/pantryFee.js');
    await PantryFeeSettings.create({ deliveryFeePerDelivery: 3 });
    gdZone = await w.FoodZone.create({ name: 'Gdansk', country: 'Poland', coordinates: [{ latitude: 54.3, longitude: 18.6 }, { latitude: 54.3, longitude: 18.7 }, { latitude: 54.4, longitude: 18.7 }, { latitude: 54.4, longitude: 18.6 }] });
    gdansk = await w.AdminCity.create({ name: 'Gdansk', country: 'PL', currency: 'PLN', status: 'active', zoneIds: [gdZone._id] });
    const shop = await w.FoodRestaurant.create({ restaurantName: 'Baltic Pantry', ownerName: 'B', ownerPhone: nextPhone(), status: 'approved', zoneId: gdZone._id, vendorType: 'pantry_shop', location: { type: 'Point', coordinates: [18.65, 54.35], latitude: 54.35, longitude: 18.65 } });
    const { FoodRestaurantCommission } = await import('../src/modules/food/admin/models/restaurantCommission.model.js');
    await FoodRestaurantCommission.create({ restaurantId: shop._id, foodVatPercent: 5 });
    await zoneFee.DMBZoneDeliveryFee.create({ zoneId: gdZone._id, feePerOrder: 11 }); // Gdansk never had ACM-157 on
    await zoneFee.DMBZoneDeliveryFee.create({ zoneId: w.zone2._id, feePerOrder: 7 }); // Warsaw had it on
});
after(disconnect);

test('the first read carries over the old values: fees, platform fee, multiplier, surcharge, zone fees and missing city VAT', async () => {
    const s = await fees.getFeeSettings();
    assert.equal(s.deliveryFee, 5, 'old order-based delivery fee');
    assert.equal(s.platformFee, 4, 'old ACM-184 amount');
    assert.equal(s.singleMealDeliveryMultiplier, 2);
    assert.equal(s.crossZoneSurcharge, 6);
    assert.equal(s.pantryDeliveryFee, 3);
    assert.equal(s.commissionPct, 15, 'the rate monthly statements used');

    const city = await w.AdminCity.findById(gdansk._id).lean();
    assert.deepEqual([city.vat.foodRestaurant, city.vat.delivery, city.vat.foodBasic], [8, 23, 5], 'platform plan VAT for meals/delivery, the shop rate for pantry');
    const warsaw = await w.AdminCity.findById(w.city._id).lean();
    assert.deepEqual([warsaw.vat.foodRestaurant, warsaw.vat.delivery, warsaw.vat.foodBasic], [8, 23, 8], 'rates admin had set stay');

    assert.deepEqual(await fees.deliveryFeeForZone(gdZone._id), { fee: 5, source: 'platform' }, 'a zone fee that was switched off stays off');
    assert.deepEqual(await fees.deliveryFeeForZone(w.zone2._id), { fee: 7, source: 'zone' });
    assert.deepEqual(await fees.deliveryFeeForZone(w.zone._id), { fee: 5, source: 'platform' });
});

test('saving validates every value and applies at once', async () => {
    await assert.rejects(fees.updateFeeSettings({ commissionPct: 120 }), /between 0 and 100/);
    await assert.rejects(fees.updateFeeSettings({ deliveryFee: -1 }), /between 0 and 1000/);
    await assert.rejects(fees.updateFeeSettings({ deliveryFee: '' }), /between 0 and 1000/);
    await assert.rejects(fees.updateFeeSettings({ singleMealDeliveryMultiplier: 0.5 }), /between 1 and 5/);
    const s = await fees.updateFeeSettings({ deliveryFee: 6.555, platformFee: 0 });
    assert.equal(s.deliveryFee, 6.56);
    assert.equal((await fees.deliveryFeeForZone(w.zone._id)).fee, 6.56);
    await fees.updateFeeSettings({ deliveryFee: 5 });
    await assert.rejects(fees.setCityVat(w.city._id, { delivery: 101 }), /between 0 and 100/);
});

test('commission: the platform rate, a vendor\'s own rate, and back to the platform rate', async () => {
    assert.equal(await fees.commissionPctFor(w.vendor._id), 15);
    await fees.setVendorCommission(w.vendor._id, 10);
    assert.equal(await fees.commissionPctFor(w.vendor._id), 10);
    assert.equal(await fees.commissionPctFor(w.vendor2._id), 15, 'other vendors keep the platform rate');
    const overview = await fees.feeOverview();
    assert.equal(overview.vendors.find((v) => String(v._id) === String(w.vendor._id)).commissionPct, 10);
    assert.equal(overview.vendors.find((v) => String(v._id) === String(w.vendor2._id)).commissionPct, null);

    // The monthly statement of a home cook uses the same rate.
    const { DMBDailyOrder } = await import('../src/modules/dailymealbox/subscription/dmb.dailyOrder.model.js');
    const settlements = await import('../src/modules/dailymealbox/vendor/settlement.service.js');
    const period = settlements.previousPeriod();
    const [y, m] = period.split('-').map(Number);
    await DMBDailyOrder.collection.insertOne({ vendorId: w.vendor._id, status: 'delivered', deliveryDate: new Date(Date.UTC(y, m - 1, 10)), pricing: { foodCost: 100, currency: 'PLN' } });
    const s = await settlements.settleCook({ ...w.vendor.toObject(), cookTrack: 1 }, period);
    assert.equal(s.commissionRate, 0.1);
    assert.equal(s.commissionAmount, 10);

    await fees.setVendorCommission(w.vendor._id, null);
    assert.equal(await fees.commissionPctFor(w.vendor._id), 15);
});

test('a single meal pays the delivery fee × the single-meal multiplier', async () => {
    await fees.updateFeeSettings({ singleMealDeliveryMultiplier: 1.5 });
    const { browseSelectMeals } = await import('../src/modules/dailymealbox/orders/oneTimeOrder.service.js');
    const { localToday, storageDateStr, addDays } = await import('../src/utils/platformTime.js');
    const tomorrow = storageDateStr(addDays(localToday(), 1));
    const listing = await browseSelectMeals({ zoneId: w.zone._id, date: tomorrow, slot: 'lunch' });
    assert.equal(listing.deliveryFee, 7.5, '5 × 1.5');
    await fees.setZoneDeliveryFee(w.zone._id, 8);
    try {
        assert.equal((await browseSelectMeals({ zoneId: w.zone._id, date: tomorrow, slot: 'lunch' })).deliveryFee, 12, 'zone fee 8 × 1.5');
    } finally {
        await fees.setZoneDeliveryFee(w.zone._id, null);
    }
});

test('pantry pricing comes from Fee Management and the shop city\'s pantry VAT', async () => {
    const { loadCartPricingConfig } = await import('../src/modules/dailymealbox/vendor/pantryOrder.routes.js');
    await fees.updateFeeSettings({ pantryDeliveryFee: 3, platformFee: 2 });
    const shop = await w.FoodRestaurant.create({ restaurantName: 'Corner', ownerName: 'C', ownerPhone: nextPhone(), status: 'approved', zoneId: w.zone._id, vendorType: 'pantry_shop', location: { type: 'Point', coordinates: [WARSAW.lng, WARSAW.lat], latitude: WARSAW.lat, longitude: WARSAW.lng } });
    assert.deepEqual(await loadCartPricingConfig(shop._id), { feePerOrder: 3, platformFee: 2, foodVatPercent: 8 });
    await fees.updateFeeSettings({ platformFee: 0 });
});
