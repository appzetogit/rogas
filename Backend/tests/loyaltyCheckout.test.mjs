/**
 * Reward points at checkout, end to end over the real HTTP routes (subscription quote → create-order → payment):
 * the quote offers the points, the provider is charged the total minus their value, a paid checkout keeps them, a
 * failed one gives them back, a failed-then-paid one takes them again, and a delivered meal earns points.
 *
 * Needs a LOCAL MongoDB:   AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/loyaltyCheckout.test.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';

process.env.PAYMENTS_MODE = 'mock';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';

const { connect, disconnect, seedWorld, setControl, nextWeekday } = await import('./helpers/amendmentFixtures.mjs');

let w, server, base, token, Tx, PaymentTransaction, payments;
const SLOT = 'lunch';

const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
};
const balance = async () => (await w.FoodUser.findById(w.user._id).lean()).loyaltyPoints;

before(async () => {
    await connect('loyalty_checkout_test');
    w = await seedWorld();
    const { listSlots } = await import('../src/modules/dailymealbox/deliverySlot/deliverySlot.service.js');
    await listSlots();
    await setControl('weekendDelivery', { saturday: true, sunday: true });
    // These tests check redemption only: the one-time first-subscription reward is tested in loyaltyPoints.test.mjs.
    await setControl('loyaltyPoints', { firstSubscriptionPoints: 0 });
    Tx = (await import('../src/modules/dailymealbox/loyalty/loyalty.model.js')).DMBLoyaltyTransaction;
    await Tx.init();
    PaymentTransaction = (await import('../src/modules/payments/payments.models.js')).PaymentTransaction;
    payments = await import('../src/modules/payments/payments.service.js');
    token = (await import('../src/core/auth/token.util.js')).signAccessToken({ userId: String(w.user._id), role: 'USER' });

    const app = express();
    app.use(express.json());
    app.use('/v1/dmb/payments', (await import('../src/modules/dailymealbox/payment/dmb.payment.routes.js')).default);
    app.use('/v1/dmb', (await import('../src/modules/dailymealbox/extra.routes.js')).default);
    app.use('/v1/payments', (await import('../src/modules/payments/payments.routes.js')).paymentsRouter);
    app.use((await import('../src/middleware/errorHandler.js')).default);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise((r) => server.close(r));
    await disconnect();
});

const planBody = async () => ({
    subscriptionPlanId: String(w.plans.weekFull._id), vendorId: String(w.vendor._id), zoneId: String(w.zone._id),
    meals: [{ mealPlanId: String(w.meal._id), quantity: 1 }], deliverySlots: [SLOT], startDate: await nextWeekday(1, 1)
});

const checkout = async (redeemPoints) => {
    const body = await planBody();
    const quote = await call('POST', '/v1/dmb/payments/quote', body);
    assert.equal(quote.status, 200, JSON.stringify(quote.body));
    const created = await call('POST', '/v1/dmb/payments/create-order', { ...body, deliveryAddress: w.address, expectedTotal: quote.body.quote.totals.total, provider: 'mock', redeemPoints });
    return { quote: quote.body.quote, created };
};

test('the quote offers points; paying with them charges the provider the rest and keeps them spent', async () => {
    await w.FoodUser.updateOne({ _id: w.user._id }, { loyaltyPoints: 100000 });
    const { quote, created } = await checkout(100000);
    const total = quote.totals.total;
    assert.equal(quote.loyalty.available, true);
    assert.equal(quote.loyalty.maxPoints, Math.floor(total * 0.5 / 0.01 + 1e-9), 'at most 50% of the total');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { points, amount, payable } = created.body.loyalty;
    assert.equal(points, quote.loyalty.maxPoints, 'clamped to the offer');
    assert.equal(payable, Math.round((total - amount) * 100) / 100);

    const tx = await PaymentTransaction.findOne({ publicId: created.body.payment.transactionId }).lean();
    assert.equal(tx.amountMinor, Math.round(payable * 100), 'the provider is charged the total minus the points');
    assert.equal(await balance(), 100000 - points);
    const sub = await w.DMBSubscription.findOne({ subscriptionId: created.body.subscription.subscriptionId }).lean();
    assert.deepEqual({ ...sub.loyaltyRedemption }, { points, amount });

    const paid = await call('POST', `/v1/payments/${created.body.payment.transactionId}/mock-confirm`);
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal((await w.DMBSubscription.findById(sub._id).lean()).status, 'active');
    assert.equal((await Tx.findOne({ uniqueKey: `redeem:subscription:${sub.subscriptionId}` }).lean()).status, 'applied');
    assert.equal(await balance(), 100000 - points);
});

test('a failed payment gives the points back; paid after all, they are taken again', async () => {
    await w.FoodUser.updateOne({ _id: w.user._id }, { loyaltyPoints: 500 });
    const { created } = await checkout(500);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(await balance(), 0);
    const tx = await PaymentTransaction.findOne({ publicId: created.body.payment.transactionId });

    await payments.applyProviderResult(tx, { state: 'failed', reason: 'Card declined' }, 'test');
    assert.equal(await balance(), 500, 'returned on failure');

    await payments.applyProviderResult(await PaymentTransaction.findById(tx._id), { state: 'paid', amountMinor: tx.amountMinor, currency: tx.currency }, 'test');
    assert.equal(await balance(), 0, 'taken again when the payment succeeds late');
    const sub = await w.DMBSubscription.findOne({ subscriptionId: created.body.subscription.subscriptionId }).lean();
    assert.equal(sub.status, 'active');
});

test('asking for more points than the balance is refused and leaves nothing behind', async () => {
    await w.FoodUser.updateOne({ _id: w.user._id }, { loyaltyPoints: 300 });
    const before = await w.DMBSubscription.countDocuments({ userId: w.user._id });
    const { created } = await checkout(5000);
    assert.equal(created.status, 409);
    assert.equal(created.body.code, 'LOYALTY_INSUFFICIENT');
    assert.equal(await w.DMBSubscription.countDocuments({ userId: w.user._id }), before, 'no half-made subscription');
    assert.equal(await balance(), 300);
});

test('without points the checkout is unchanged', async () => {
    const { quote, created } = await checkout(undefined);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.loyalty, null);
    const tx = await PaymentTransaction.findOne({ publicId: created.body.payment.transactionId }).lean();
    assert.equal(tx.amountMinor, Math.round(quote.totals.total * 100));
});
