/**
 * Cash on delivery for subscriptions (PRD §8.6): checkout offer and amounts, order amounts + one-time platform fee, skip,
 * driver "Cash collected" gate and cash ledger, wallet / deposits / netting, strikes → block → hold, Customer Service
 * unblock, switching to online payment, cancel, the city switch-off grace, dispatch cash headroom and receipts.
 * Needs a LOCAL MongoDB:  AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/cashOnDelivery.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, disconnect, seedWorld, setControl, nextWeekday, nextPhone } from './helpers/amendmentFixtures.mjs';

let w, cod, cash, checkout, subSvc, gen, pricing, time, pin, failed;
const FEE = 5;

const input = (start, extra = {}) => ({
    subscriptionPlanId: String(w.plans.weekMF._id), vendorId: String(w.vendor._id), zoneId: String(w.zone._id),
    meals: [{ mealPlanId: String(w.meal._id), quantity: 1 }], deliverySlots: ['lunch'], startDate: start, ...extra
});

const newCustomer = async (over = {}) => w.FoodUser.create({ phone: nextPhone(), name: 'Cash Customer', role: 'USER', isVerified: true, ...over });

/** A COD subscription starting next week, activated, with its first `days` days of orders generated. */
const codSubscription = async (user, { days = 5 } = {}) => {
    const start = await nextWeekday(1, 3);
    const quote = await pricing.quoteSubscription(input(start), { userId: user._id });
    const offer = await cod.codOffer({ userId: user._id, quote });
    const { subscription } = await checkout.createPendingSubscription({ userId: user._id, input: input(start), deliveryAddress: w.address, paymentMode: 'cod', expectedTotal: offer.total });
    await subSvc.activateSubscription(subscription.subscriptionId);
    for (let i = 0; i < days; i++) await gen.generateForDate(time.addDays(new Date(start), i));
    const orders = await w.DMBDailyOrder.find({ subscriptionId: subscription._id }).sort({ deliveryDate: 1 });
    return { sub: await w.DMBSubscription.findById(subscription._id), orders, offer, start };
};

const driverFor = async () => w.FoodDeliveryPartner.create({ name: 'Cash Driver', phone: nextPhone(), status: 'approved', zoneIds: [w.zone._id] });
const outForDelivery = (order, driver) => w.DMBDailyOrder.updateOne({ _id: order._id }, { $set: { status: 'out_for_delivery', 'dispatch.deliveryPartnerId': driver._id } });

before(async () => {
    await connect('cash_on_delivery');
    w = await seedWorld();
    cod = await import('../src/modules/dailymealbox/cod/cod.service.js');
    cash = await import('../src/modules/dailymealbox/cod/codCash.service.js');
    checkout = await import('../src/modules/dailymealbox/subscription/subscriptionCheckout.service.js');
    subSvc = await import('../src/modules/dailymealbox/subscription/subscription.service.js');
    gen = await import('../src/modules/dailymealbox/subscription/orderGeneration.js');
    pricing = await import('../src/modules/dailymealbox/subscription/pricing.service.js');
    time = await import('../src/utils/platformTime.js');
    pin = await import('../src/modules/dailymealbox/delivery/collectionPin.service.js');
    failed = await import('../src/modules/dailymealbox/tracking/failedDelivery.service.js');
    await (await import('../src/modules/dailymealbox/deliverySlot/deliverySlot.service.js')).listSlots();
    await setControl('subscriptionPlatformFee', { enabled: true, amount: FEE });
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: false });
});
after(disconnect);

test('the offer is hidden while COD is off, and lists every delivery with the platform fee on the first', async () => {
    const user = await newCustomer();
    const start = await nextWeekday(1, 3);
    const quote = await pricing.quoteSubscription(input(start), { userId: user._id });
    await setControl('cashOnDelivery', { enabled: false, subscriptions: true, maxAmountPerDelivery: 150 });
    const off = await cod.codOffer({ userId: user._id, quote });
    assert.equal(off.visible, false);
    assert.equal(off.code, 'COD_DISABLED');
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: false });

    const offer = await cod.codOffer({ userId: user._id, quote });
    assert.equal(offer.available, true);
    assert.equal(offer.deliveryCount, 5, 'Mon-Fri week = 5 deliveries');
    // Meal 20 + 8% VAT = 21.60; delivery fee 5 + 23% VAT = 6.15 → 27.75 per delivery.
    const per = 27.75;
    assert.equal(offer.deliveries[1].amount, per);
    assert.equal(offer.deliveries[0].amount, per + FEE, 'first delivery carries the one-time platform fee');
    assert.equal(offer.platformFee, FEE);
    assert.equal(offer.total, Math.round((per * 5 + FEE) * 100) / 100);
    assert.equal(offer.total, offer.deliveries.reduce((s, d) => Math.round((s + d.amount) * 100) / 100, 0), 'total is the exact sum of what the driver collects');
});

test('eligibility: unverified phone and over-the-maximum are shown disabled; blocked and annual plans are hidden', async () => {
    const start = await nextWeekday(1, 3);
    const unverified = await newCustomer({ isVerified: false });
    const q1 = await pricing.quoteSubscription(input(start), { userId: unverified._id });
    const o1 = await cod.codOffer({ userId: unverified._id, quote: q1 });
    assert.deepEqual([o1.visible, o1.available, o1.code], [true, false, 'PHONE_NOT_VERIFIED']);

    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 30, strikesToBlock: 2, strikeWindowDays: 60 });
    const user = await newCustomer();
    const q2 = await pricing.quoteSubscription(input(start), { userId: user._id });
    const o2 = await cod.codOffer({ userId: user._id, quote: q2 });
    assert.equal(o2.code, 'COD_OVER_MAX', 'first delivery 32.75 > 30');
    await assert.rejects(checkout.createPendingSubscription({ userId: user._id, input: input(start), deliveryAddress: w.address, paymentMode: 'cod' }), (e) => e.code === 'COD_OVER_MAX');
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: false });

    const blocked = await newCustomer({ badDebt: { codBlocked: true } });
    const o3 = await cod.codOffer({ userId: blocked._id, quote: await pricing.quoteSubscription(input(start), { userId: blocked._id }) });
    assert.deepEqual([o3.visible, o3.code], [false, 'COD_BLOCKED']);

    await setControl('annualPlan', { enabled: true, discountPct: 10 });
    const yq = await pricing.quoteSubscription(input(start, { subscriptionPlanId: String(w.plans.yearMF._id) }), { userId: user._id });
    const o4 = await cod.codOffer({ userId: user._id, quote: yq });
    assert.deepEqual([o4.visible, o4.code], [false, 'COD_NOT_FOR_PLAN']);
});

test('checkout refuses a total the customer did not see (PRICE_CHANGED)', async () => {
    const user = await newCustomer();
    const start = await nextWeekday(1, 3);
    await assert.rejects(
        checkout.createPendingSubscription({ userId: user._id, input: input(start), deliveryAddress: w.address, paymentMode: 'cod', expectedTotal: 1 }),
        (e) => e.code === 'PRICE_CHANGED'
    );
});

test('a COD subscription is active at once; each order carries exactly what checkout showed', async () => {
    const user = await newCustomer();
    const { sub, orders, offer } = await codSubscription(user);
    assert.equal(sub.status, 'active');
    assert.equal(sub.paymentMode, 'cod');
    assert.equal(orders.length, 5);
    orders.forEach((o, i) => {
        assert.equal(o.paymentMode, 'cod');
        assert.equal(o.cod.amountDue, offer.deliveries[i].amount, `delivery ${i + 1} amount`);
        assert.equal(o.cod.amountDue, Math.round((o.pricing.totalPrice + o.cod.platformFee) * 100) / 100);
    });
    assert.equal(orders[0].cod.platformFee, FEE);
    assert.equal(String(sub.codPlatformFee.orderId), String(orders[0]._id));
    const sumOrders = orders.reduce((s, o) => s + o.cod.amountDue, 0);
    assert.equal(Math.round(sumOrders * 100) / 100, offer.total);
});

test('skipping the delivery with the platform fee credits nothing and moves the fee to the next delivery', async () => {
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    await w.DMBDailyOrder.updateOne({ _id: orders[0]._id }, { $set: { status: 'skipped' } });
    await cod.releaseCodPlatformFee(orders[0]._id);
    const [first, second] = await w.DMBDailyOrder.find({ subscriptionId: sub._id }).sort({ deliveryDate: 1 }).limit(2).lean();
    assert.equal(first.cod.platformFee, 0);
    assert.equal(first.cod.amountDue, first.pricing.totalPrice);
    assert.equal(second.cod.platformFee, FEE);
    assert.equal(second.cod.amountDue, Math.round((second.pricing.totalPrice + FEE) * 100) / 100);
    assert.equal(String((await w.DMBSubscription.findById(sub._id)).codPlatformFee.orderId), String(second._id));
    assert.equal((await w.FoodUser.findById(user._id).lean()).walletBalance || 0, 0, 'no wallet credit for a cash delivery');
    // A pause / removal that deletes the fee carrier heals on the next generation run.
    await w.DMBDailyOrder.deleteOne({ _id: second._id });
    await cod.ensureCodPlatformFee(sub._id);
    const third = await w.DMBDailyOrder.findOne({ subscriptionId: sub._id, status: 'scheduled' }).sort({ deliveryDate: 1 }).lean();
    assert.equal(third.cod.platformFee, FEE);
});

test('the driver cannot confirm a cash delivery without "Cash collected" of the exact amount; then the ledger has it once', async () => {
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    const d = await driverFor();
    const o = orders[0];
    await outForDelivery(o, d);
    await assert.rejects(pin.verifyDeliveryPin({ orderId: String(o._id), pinEntered: o.deliveryPin, driverId: d._id }), (e) => e.code === 'CASH_NOT_COLLECTED');
    await assert.rejects(pin.verifyDeliveryPin({ orderId: String(o._id), pinEntered: o.deliveryPin, driverId: d._id, cashCollected: o.cod.amountDue - 1 }), (e) => e.code === 'CASH_NOT_COLLECTED');
    assert.equal((await w.DMBDailyOrder.findById(o._id).lean()).status, 'out_for_delivery', 'nothing changed');

    await pin.verifyDeliveryPin({ orderId: String(o._id), pinEntered: o.deliveryPin, driverId: d._id, cashCollected: o.cod.amountDue });
    const done = await w.DMBDailyOrder.findById(o._id).lean();
    assert.equal(done.status, 'delivered');
    assert.equal(done.cod.collected, true);
    assert.equal(await cash.driverCashBalance(d._id), o.cod.amountDue);
    assert.equal((await w.DMBSubscription.findById(sub._id)).codPlatformFee.collected, true);
    await assert.rejects(pin.confirmDelivery({ orderId: String(o._id), driverId: d._id, method: 'pin', cashCollected: o.cod.amountDue }), /already delivered/);
    assert.equal(await cash.driverCashBalance(d._id), o.cod.amountDue, 'never counted twice');

    // Photo proof follows the same rule.
    const o2 = orders[1];
    await outForDelivery(o2, d);
    await assert.rejects(pin.confirmDelivery({ orderId: String(o2._id), driverId: d._id, method: 'photo', proofPhotoUrl: 'https://x/y.jpg' }), (e) => e.code === 'CASH_NOT_COLLECTED');
    await pin.confirmDelivery({ orderId: String(o2._id), driverId: d._id, method: 'photo', proofPhotoUrl: 'https://x/y.jpg', cashCollected: o2.cod.amountDue });
    assert.equal(await cash.driverCashBalance(d._id), Math.round((o.cod.amountDue + o2.cod.amountDue) * 100) / 100);

    // The driver's wallet shows exactly the ledger as cash in hand (it used to sum the driver's own earnings).
    const { getDeliveryPartnerWalletEnhanced } = await import('../src/modules/food/delivery/services/deliveryFinance.service.js');
    const wallet = await getDeliveryPartnerWalletEnhanced(String(d._id));
    assert.equal(wallet.cashInHand, await cash.driverCashBalance(d._id));
});

test('deposits never exceed the cash held; netting settles cash from earnings exactly once', async () => {
    const d = await driverFor();
    const { DMBCashLedger } = await import('../src/modules/dailymealbox/cod/cashLedger.model.js');
    await DMBCashLedger.create({ driverId: d._id, type: 'collected', amount: 100, key: `t:${d._id}:1` });
    await assert.rejects(cash.recordDeposit({ driverId: d._id, amount: 120, method: 'cash' }), (e) => e.code === 'OVER_BALANCE');
    const { balance } = await cash.recordDeposit({ driverId: d._id, amount: 40, method: 'bank_transfer', note: 'transfer 123' });
    assert.equal(balance, 60);

    // Earnings: one delivered meal paying 25.
    await w.DMBDailyOrder.create({ orderType: 'one_time_select', userId: (await newCustomer())._id, vendorId: w.vendor._id, deliveryDate: new Date(), deliverySlot: 'lunch', status: 'delivered', riderEarning: 25, 'dispatch.deliveryPartnerId': d._id });
    const res = await cash.netCashAgainstEarnings({ driverId: d._id });
    assert.equal(res.netted, 25, 'only as much as the earnings cover');
    assert.equal(await cash.driverCashBalance(d._id), 35);
    const again = await cash.netCashAgainstEarnings({ driverId: d._id });
    assert.equal(again.netted, 0, 'nothing left to net against');
    const { getDeliveryPartnerWalletEnhanced } = await import('../src/modules/food/delivery/services/deliveryFinance.service.js');
    const wallet = await getDeliveryPartnerWalletEnhanced(String(d._id));
    assert.equal(wallet.pocketBalance, 0);
    assert.equal(wallet.cashInHand, 35);
    await assert.rejects(cash.recordAdjustment({ driverId: d._id, amount: -50, note: 'x' }), (e) => e.code === 'NEGATIVE');
    await assert.rejects(cash.recordAdjustment({ driverId: d._id, amount: 5, note: '' }), /note is required/);
});

test('customer-side failures are strikes; the second blocks COD and puts cash subscriptions on hold; CS unblock resumes', async () => {
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: true });
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    const d = await driverFor();
    const report = (o, reason) => failed.reportFailedDelivery({ driverId: d._id, stopType: 'dmb', id: String(o._id), reason, disposition: 'held_by_driver', photoUrl: 'https://x/door.jpg' });

    await outForDelivery(orders[0], d);
    const r1 = await report(orders[0], 'no_one_home');
    assert.equal(r1.cod.strike, true);
    assert.equal(r1.cod.blocked, false);
    let u = await w.FoodUser.findById(user._id).lean();
    // The fee moved on, so the debt is the delivery's own value.
    assert.equal(u.badDebt.codDebt, orders[0].pricing.totalPrice);
    assert.equal((await w.DMBDailyOrder.findById(orders[1]._id).lean()).cod.platformFee, FEE, 'fee moved to the next delivery');

    // A non-customer reason is no strike; "could not pay" is refused for a prepaid order.
    await outForDelivery(orders[1], d);
    const r2 = await report(orders[1], 'access_issue');
    assert.equal(r2.cod.strike, false);

    await outForDelivery(orders[2], d);
    const r3 = await report(orders[2], 'could_not_pay');
    assert.equal(r3.cod.blocked, true);
    u = await w.FoodUser.findById(user._id).lean();
    assert.equal(u.badDebt.codBlocked, true);
    const held = await w.DMBSubscription.findById(sub._id).lean();
    assert.equal(held.status, 'payment_hold');
    assert.equal(held.paymentHold.reason, 'cod_blocked');
    assert.equal(await w.DMBDailyOrder.countDocuments({ subscriptionId: sub._id, status: 'scheduled' }), 0, 'unlocked deliveries removed');

    // The offer is now hidden for this customer, and with debt it would be unavailable too.
    const { badDebtAction } = await import('../src/modules/dailymealbox/customer/customerAdmin.service.js');
    await badDebtAction(user._id, { action: 'cod_unblock' }, { email: 'cs@example.com' });
    assert.equal((await w.DMBSubscription.findById(sub._id).lean()).status, 'active', 'hold lifted');
    const q = await pricing.quoteSubscription(input(await nextWeekday(1, 3)), { userId: user._id });
    assert.equal((await cod.codOffer({ userId: user._id, quote: q })).code, 'UNPAID_DEBT');
    await badDebtAction(user._id, { action: 'cod_debt_clear' }, { email: 'cs@example.com' });
    assert.equal((await cod.codOffer({ userId: user._id, quote: q })).available, true);
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: false });
});

test('"could not pay" is only for cash deliveries', async () => {
    const user = await newCustomer();
    const start = await nextWeekday(1, 3);
    const { subscription } = await checkout.createPendingSubscription({ userId: user._id, input: input(start), deliveryAddress: w.address });
    await subSvc.activateSubscription(subscription.subscriptionId);
    await gen.generateForDate(new Date(start));
    const o = await w.DMBDailyOrder.findOne({ subscriptionId: subscription._id });
    assert.equal(o.paymentMode, 'prepaid');
    const d = await driverFor();
    await outForDelivery(o, d);
    await assert.rejects(failed.reportFailedDelivery({ driverId: d._id, stopType: 'dmb', id: String(o._id), reason: 'could_not_pay', disposition: 'held_by_driver', photoUrl: 'https://x/y.jpg' }), /cash deliveries only/);
});

test('switching to online payment charges exactly the unlocked deliveries and makes them prepaid', async () => {
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    const plan = await cod.previewSwitchToOnline({ userId: user._id, subscriptionId: sub.subscriptionId });
    // Every delivery is next week (unlocked): all 5 + the fee.
    const expected = Math.round((orders.reduce((s, o) => s + o.pricing.totalPrice, 0) + FEE) * 100) / 100;
    assert.equal(plan.deliveries, 5);
    assert.equal(plan.platformFee, FEE);
    assert.equal(plan.amount, expected);
    assert.equal(Math.round((plan.lines.food + plan.lines.foodVat + plan.lines.delivery + plan.lines.deliveryVat + plan.platformFee) * 100) / 100, plan.amount, 'lines add up');

    const tx = { publicId: 'PAY-TEST-1', provider: 'przelewy24', amountMinor: Math.round(plan.amount * 100), currency: 'PLN', refs: { subscriptionId: sub.subscriptionId, boundary: plan.boundary }, metadata: { plan } };
    assert.equal(await cod.completeCodSwitch(tx), undefined);
    assert.equal(await cod.completeCodSwitch(tx), undefined, 'idempotent');
    const after = await w.DMBSubscription.findById(sub._id).lean();
    assert.equal(after.paymentMode, 'prepaid');
    assert.equal(after.codSwitch.amount, plan.amount);
    assert.equal(after.codPlatformFee.collected, true);
    const left = await w.DMBDailyOrder.find({ subscriptionId: sub._id }).lean();
    assert.ok(left.every((o) => o.paymentMode === 'prepaid' && o.cod.amountDue === 0));
    const dup = await cod.completeCodSwitch({ ...tx, publicId: 'PAY-TEST-2' });
    assert.match(dup.attention, /duplicate/);
});

test('cancelling a COD subscription ends it after the last locked delivery and removes the rest', async () => {
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    // The first delivery is already being prepared (locked).
    await w.DMBDailyOrder.updateOne({ _id: orders[0]._id }, { $set: { status: 'preparing' } });
    const { cancellation } = await subSvc.cancelSubscription({ subscriptionId: sub.subscriptionId, userId: user._id, reason: 'test' });
    assert.equal(cancellation.atPeriodEnd, true);
    assert.equal(cancellation.endsOn, time.storageDateStr(orders[0].deliveryDate));
    const left = await w.DMBDailyOrder.find({ subscriptionId: sub._id }).lean();
    assert.equal(left.length, 1, 'only the locked delivery remains');
    // Not locked at all → cancelled at once.
    const user2 = await newCustomer();
    const s2 = await codSubscription(user2);
    const r2 = await subSvc.cancelSubscription({ subscriptionId: s2.sub.subscriptionId, userId: user2._id });
    assert.equal(r2.cancellation.atPeriodEnd, false);
    assert.equal((await w.DMBSubscription.findById(s2.sub._id).lean()).status, 'cancelled');
    assert.equal(await w.DMBDailyOrder.countDocuments({ subscriptionId: s2.sub._id }), 0);
});

test('a downgrade credit is zero for a COD subscription (nothing was prepaid)', async () => {
    const user = await newCustomer();
    const { sub } = await codSubscription(user);
    const value = await checkout.unusedValue(sub.toObject(), time.addDays(time.localToday(), 1));
    assert.deepEqual(value, { amount: 0, deliveries: 0 });
});

test('switching COD off for the city: 7 days of grace, then the subscription is held; switching on releases it', async () => {
    const user = await newCustomer();
    const { sub } = await codSubscription(user);
    await setControl('cashOnDelivery', { enabled: false, subscriptions: true, maxAmountPerDelivery: 150 });
    const now = new Date();
    await cod.runCodCityGuard(now);
    let s = await w.DMBSubscription.findById(sub._id).lean();
    assert.equal(s.status, 'active');
    assert.ok(s.paymentHold.graceUntil > now, 'grace started, deliveries continue');
    await cod.runCodCityGuard(new Date(now.getTime() + 8 * 86_400_000));
    s = await w.DMBSubscription.findById(sub._id).lean();
    assert.equal(s.status, 'payment_hold');
    assert.equal(s.paymentHold.reason, 'cod_disabled');
    await setControl('cashOnDelivery', { enabled: true, subscriptions: true, maxAmountPerDelivery: 150, strikesToBlock: 2, strikeWindowDays: 60, noShowFee: false });
    await cod.runCodCityGuard(new Date());
    assert.equal((await w.DMBSubscription.findById(sub._id).lean()).status, 'active');
});

test('dispatch keeps each driver within their cash headroom; what fits nowhere stays unplaced', () => {
    const stop = (key, cash) => ({ key, cash, weight: 1 });
    const placements = new Map([['A', [stop('a1', 60), stop('a2', 50), stop('a3', 0)]], ['B', [stop('b1', 10)]]]);
    const { placements: out, unplaced } = cash.enforceCashHeadroom(placements, { A: 70, B: 60 });
    const total = (d) => out.get(d).reduce((s, x) => s + x.cash, 0);
    assert.ok(total('A') <= 70 && total('B') <= 60);
    assert.equal(unplaced.length, 0);
    assert.ok(out.get('B').some((s) => s.key === 'a2'), 'the 60 does not fit B (50 left), so the 50 moves instead');
    assert.ok(out.get('A').some((s) => s.key === 'a1'));
    const tight = cash.enforceCashHeadroom(new Map([['A', [stop('x', 100)]], ['B', []]]), { A: 20, B: 30 });
    assert.equal(tight.unplaced.length, 1);
    assert.equal(cash.enforceCashHeadroom(placements, null).unplaced.length, 0, 'no limit configured → unchanged');
});

test('receipts: the period invoice is refused for COD; each collected delivery has a cash receipt', async () => {
    const user = await newCustomer();
    const { sub, orders } = await codSubscription(user);
    const inv = await import('../src/modules/food/user/services/invoice.service.js');
    await assert.rejects(inv.generateInvoicePdf(String(sub._id), { _id: user._id }), /paid in cash at the door/);
    await assert.rejects(inv.generateCashReceiptPdf(String(orders[0]._id), { _id: user._id }), /no cash receipt/);
    const d = await driverFor();
    await outForDelivery(orders[0], d);
    await pin.confirmDelivery({ orderId: String(orders[0]._id), driverId: d._id, method: 'pin', cashCollected: orders[0].cod.amountDue });
    const doc = await inv.generateCashReceiptPdf(String(orders[0]._id), { _id: user._id });
    assert.ok(doc);
    const list = await cod.codReceipts({ userId: user._id, subscriptionId: sub.subscriptionId });
    assert.equal(list.length, 1);
    assert.equal(list[0].amount, orders[0].cod.amountDue);
    const stranger = await newCustomer();
    await assert.rejects(inv.generateCashReceiptPdf(String(orders[0]._id), { _id: stranger._id }), /not found/);
});

test('a COD subscription renews itself for the next period, still paid per delivery', async () => {
    const user = await newCustomer();
    const { sub } = await codSubscription(user, { days: 1 });
    const end = new Date(sub.endDate);
    // Other COD subscriptions of earlier tests end the same day and renew in the same run.
    const out = await cod.renewCodSubscriptions(time.addDays(end, -1));
    assert.ok(out.renewed >= 1);
    assert.equal(out.failed, 0);
    const old = await w.DMBSubscription.findById(sub._id).lean();
    const next = await w.DMBSubscription.findById(old.renewedBySubscriptionId).lean();
    assert.ok(next, 'linked to its renewal');
    assert.equal(next.paymentMode, 'cod');
    assert.equal(next.status, 'active');
    assert.equal(time.storageDateStr(next.startDate), time.storageDateStr(end), 'starts right after the current period');
    assert.equal((await cod.renewCodSubscriptions(time.addDays(end, -1))).renewed, 0, 'never twice');
});
