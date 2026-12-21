// Admin reports on DailyMealBox data. Run: AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/reports.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { connect, disconnect, seedWorld } = await import('./helpers/amendmentFixtures.mjs');
let w, rep, time, day;

before(async () => {
    await connect('reports');
    w = await seedWorld();
    rep = await import('../src/modules/dailymealbox/admin/reports.service.js');
    time = await import('../src/utils/platformTime.js');
    day = time.localToday();
    const { DMBDailyOrder } = await import('../src/modules/dailymealbox/subscription/dmb.dailyOrder.model.js');
    const base = { subscriptionId: new mongoose.Types.ObjectId(), userId: w.user._id, vendorId: w.vendor._id, zoneId: w.zone._id, deliveryDate: day, deliverySlot: 'lunch', meals: [{ name: 'Rosół', quantity: 1 }] };
    const pricing = { foodCost: 20, foodVat: 8, foodVatAmount: 1.6, deliveryFee: 5, deliveryVat: 23, deliveryVatAmount: 1.15, totalPrice: 27.75, currency: 'PLN' };
    await DMBDailyOrder.create({ ...base, subscriptionId: new mongoose.Types.ObjectId(), orderId: 'DMB-1', status: 'delivered', pricing, ratings: { mealQuality: 4, deliveryExperience: 5, overall: 4 }, isRated: true, ratedAt: new Date(), ratingFeedback: 'Tasty' });
    await DMBDailyOrder.create({ ...base, subscriptionId: new mongoose.Types.ObjectId(), orderId: 'DMB-2', status: 'delivered', paymentMode: 'cod', pricing });
    await DMBDailyOrder.create({ ...base, subscriptionId: new mongoose.Types.ObjectId(), orderId: 'DMB-3', status: 'skipped', pricing });

    const { PantryOrder } = await import('../src/modules/food/restaurant/models/pantryOrder.model.js');
    await PantryOrder.create({
        orderId: 'PO-1', userId: w.user._id, vendorId: w.vendor2._id, zoneId: w.zone._id, status: 'paid',
        items: [{ pantryItemId: new mongoose.Types.ObjectId(), title: 'Bread', price: 10, quantity: 1 }],
        deliveryDates: [time.storageDateStr(day)], deliverySlots: ['lunch'], weekStartDate: day,
        deliveryAddress: { street: 'Marszałkowska 1', city: 'Warsaw', state: 'Mazowieckie', location: { type: 'Point', coordinates: [21.0122, 52.2297] } },
        dailyDeliveries: [{ date: day, dayOfWeek: 'monday', slot: 'lunch', status: 'delivered' }, { date: time.addDays(day, 1), dayOfWeek: 'tuesday', slot: 'lunch', status: 'scheduled' }],
        pricing: { itemsTotal: 20, deliveryFee: 4, foodVatPercent: 8, foodVatAmount: 1.6, total: 25.6, currency: 'PLN' }
    });

    const { PaymentTransaction } = await import('../src/modules/payments/payments.models.js');
    await PaymentTransaction.create({
        publicId: 'TX-1', statusToken: 't', provider: 'mock', purpose: 'subscription', amountMinor: 10000, currency: 'PLN', status: 'partially_refunded', paidAt: new Date(),
        customer: { name: 'Anna Kowalska' }, refunds: [{ refundKey: 'r1', amountMinor: 2500, status: 'processed', reason: 'Skipped day' }]
    });
    const { DMBCashLedger } = await import('../src/modules/dailymealbox/cod/cashLedger.model.js');
    await DMBCashLedger.create({ driverId: new mongoose.Types.ObjectId(), type: 'collected', amount: 27.75, currency: 'PLN', key: 'cash-1' });
});
after(disconnect);

test('orders report: every delivery of the period, with totals that leave out skipped ones', async () => {
    const out = await rep.ordersReport({});
    const refs = out.rows.map((r) => r.ref).sort();
    assert.deepEqual(refs, ['DMB-1', 'DMB-2', 'DMB-3', 'PO-1']);
    assert.equal(out.byStatus.skipped, 1);
    assert.equal(out.rows.find((r) => r.ref === 'DMB-2').payment, 'Cash on delivery');
    assert.equal(out.rows.find((r) => r.ref === 'PO-1').total, 12.8, 'a pantry order with 2 deliveries counts half per delivery');
    assert.deepEqual(out.totals, [{ currency: 'PLN', value: 68.3 }]);
    const pantryOnly = await rep.ordersReport({ type: 'pantry' });
    assert.deepEqual(pantryOnly.rows.map((r) => r.ref), ['PO-1']);
});

test('transactions report: online payments, refunds and cash, netted per currency', async () => {
    const out = await rep.transactionsReport({});
    const kinds = out.rows.map((r) => r.kind).sort();
    assert.deepEqual(kinds, ['Cash collected', 'Online payment', 'Refund']);
    assert.deepEqual(out.totals, [{ currency: 'PLN', online: 100, net: 102.75, refunds: -25, cash: 27.75 }]);
});

test('vendors report: delivered meals, commission and net per vendor', async () => {
    const out = await rep.vendorsReport({});
    const kitchen = out.rows.find((r) => r.vendor === w.vendor.restaurantName);
    assert.equal(kitchen.delivered, 2);
    assert.equal(kitchen.notDelivered, 1);
    assert.equal(kitchen.gross, 40);
    assert.equal(kitchen.commission, Math.round(40 * kitchen.commissionPct) / 100);
    assert.equal(kitchen.rating, 4);
    const shop = out.rows.find((r) => r.vendor === w.vendor2.restaurantName);
    assert.equal(shop.gross, 10, 'one of two pantry deliveries delivered: half of its items');
});

test('tax report: VAT per city, month, category and rate on delivered sales only', async () => {
    const out = await rep.taxReport({});
    const meals = out.rows.find((r) => r.category === 'Meals');
    assert.deepEqual({ city: meals.city, rate: meals.ratePct, net: meals.net, vat: meals.vat }, { city: 'Warsaw', rate: 8, net: 40, vat: 3.2 });
    const delivery = out.rows.find((r) => r.category === 'Delivery');
    assert.deepEqual({ rate: delivery.ratePct, net: delivery.net, vat: delivery.vat }, { rate: 23, net: 10, vat: 2.3 });
    const pantry = out.rows.find((r) => r.category === 'Pantry items');
    assert.deepEqual({ net: pantry.net, vat: pantry.vat }, { net: 10, vat: 0.8 });
});

test('feedback report: rated deliveries with averages', async () => {
    const out = await rep.feedbackReport({});
    assert.equal(out.count, 1);
    assert.deepEqual(out.averages, { meal: 4, delivery: 5, overall: 4 });
    assert.equal(out.rows[0].comment, 'Tasty');
});

test('CSV export has a header and one line per row', async () => {
    const out = await rep.ordersReport({});
    const csv = rep.toCsv(rep.CSV_COLUMNS.orders, out.rows);
    assert.equal(csv.trim().split('\r\n').length, out.rows.length + 1);
    assert.ok(csv.startsWith('﻿Date,Order,Type'));
});

test('bad ranges are refused with a reason', async () => {
    await assert.rejects(rep.ordersReport({ from: '2026-12-10', to: '2026-12-01' }), /end date/);
});
