/**
 * Reward points (ACM-190): earning per delivered meal, spending at checkout (hold → applied / released → recharge),
 * admin adjustments and the customer/admin read models.
 *
 * Needs a LOCAL MongoDB; it creates a throw-away database and drops it afterwards.
 *   AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/loyaltyPoints.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connect, disconnect, setControl, clearControls, nextPhone, BASE_URI } from './helpers/amendmentFixtures.mjs';

if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(BASE_URI)) throw new Error('Refusing to run against a non-local MongoDB');

let L, FoodUser, Tx;

before(async () => {
    await connect('loyalty_test');
    L = await import('../src/modules/dailymealbox/loyalty/loyalty.service.js');
    FoodUser = (await import('../src/core/users/user.model.js')).FoodUser;
    Tx = (await import('../src/modules/dailymealbox/loyalty/loyalty.model.js')).DMBLoyaltyTransaction;
    await Tx.init();
});
after(disconnect);
beforeEach(clearControls);

const customer = (extra = {}) => FoodUser.create({ name: 'Anna', phone: nextPhone(), role: 'USER', ...extra });
const balance = async (id) => (await FoodUser.findById(id).lean()).loyaltyPoints;
const fakeOrder = (userId) => ({ _id: new mongoose.Types.ObjectId(), userId, orderId: `DO-${Date.now()}` });

test('a delivered meal earns the configured points exactly once', async () => {
    const u = await customer();
    const order = fakeOrder(u._id);
    const first = await L.awardDeliveryPoints(order);
    assert.equal(first.points, 10);
    assert.equal(await L.awardDeliveryPoints(order), null, 'second award for the same order is ignored');
    assert.equal(await balance(u._id), 10);
    const rows = await Tx.find({ userId: u._id }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].balanceAfter, 10);
});

test('earning follows the admin settings and skips office employees', async () => {
    await setControl('loyaltyPoints', { pointsPerDelivery: 25 });
    const u = await customer();
    assert.equal((await L.awardDeliveryPoints(fakeOrder(u._id))).points, 25);

    const emp = await customer({ role: 'EMPLOYEE' });
    assert.equal(await L.awardDeliveryPoints(fakeOrder(emp._id)), null);
    assert.equal(await balance(emp._id), 0);

    await setControl('loyaltyPoints', { enabled: false });
    assert.equal(await L.awardDeliveryPoints(fakeOrder(u._id)), null);
    assert.equal(await balance(u._id), 25);
});

test('the offer respects the minimum, the max share of the order and the minimum left to pay', async () => {
    const settings = await L.loyaltySettings(); // 0.01 per point, min 100, max 50%
    assert.deepEqual(L.redeemOffer({ settings, balance: 99, total: 100 }).available, false);
    const half = L.redeemOffer({ settings, balance: 100000, total: 100 });
    assert.equal(half.maxPoints, 5000);
    assert.equal(half.maxAmount, 50);
    // A small order: the 50% cap (1.50) is above total - 2.00 (1.00), so 100 points max — exactly the minimum.
    assert.equal(L.redeemOffer({ settings, balance: 1000, total: 3 }).maxPoints, 100);
    assert.equal(L.redeemOffer({ settings, balance: 1000, total: 2.5 }).available, false);
});

test('planning a redemption validates the balance and clamps to the offer', async () => {
    const u = await customer({ loyaltyPoints: 8000 });
    await assert.rejects(L.planRedemption({ userId: u._id, total: 100, requestedPoints: 9000 }), { code: 'LOYALTY_INSUFFICIENT' });
    await assert.rejects(L.planRedemption({ userId: u._id, total: 100, requestedPoints: 50 }), { code: 'LOYALTY_BELOW_MINIMUM' });
    assert.equal(await L.planRedemption({ userId: u._id, total: 100, requestedPoints: 0 }), null);
    const plan = await L.planRedemption({ userId: u._id, total: 100, requestedPoints: 8000 });
    assert.deepEqual(plan, { points: 5000, amount: 50, payable: 50 });
});

test('held points are given back when the payment fails, and taken again if it is paid after all', async () => {
    const u = await customer({ loyaltyPoints: 500 });
    await L.holdRedemption({ userId: u._id, points: 300, amount: 3, currency: 'PLN', kind: 'subscription', refId: 'SUB-1' });
    assert.equal(await balance(u._id), 200);
    await assert.rejects(L.holdRedemption({ userId: u._id, points: 100, amount: 1, currency: 'PLN', kind: 'subscription', refId: 'SUB-1' }), { code: 'LOYALTY_DUPLICATE' });
    assert.equal(await balance(u._id), 200, 'a duplicate hold gives its points straight back');

    await L.releaseRedemption({ kind: 'subscription', refId: 'SUB-1' });
    await L.releaseRedemption({ kind: 'subscription', refId: 'SUB-1' }); // repeated failure notices are harmless
    assert.equal(await balance(u._id), 500);

    assert.equal(await L.confirmRedemption({ kind: 'subscription', refId: 'SUB-1' }), undefined);
    assert.equal(await balance(u._id), 200, 'late payment takes the points again');
    assert.equal(await L.confirmRedemption({ kind: 'subscription', refId: 'SUB-1' }), undefined);
    assert.equal(await balance(u._id), 200, 'confirming twice changes nothing');
    const types = (await Tx.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((t) => t.type);
    assert.deepEqual(types, ['redeem', 'release', 'recharge']);
});

test('a paid checkout keeps its points; a late payment with too few points left raises attention', async () => {
    const u = await customer({ loyaltyPoints: 400 });
    await L.holdRedemption({ userId: u._id, points: 400, amount: 4, currency: 'PLN', kind: 'one_time_order', refId: 'OT-1' });
    assert.equal(await L.confirmRedemption({ kind: 'one_time_order', refId: 'OT-1' }), undefined);
    assert.equal(await balance(u._id), 0);
    assert.equal(await L.releaseRedemption({ kind: 'one_time_order', refId: 'OT-1' }), null, 'an applied redemption is never given back');

    await FoodUser.updateOne({ _id: u._id }, { loyaltyPoints: 300 });
    await L.holdRedemption({ userId: u._id, points: 300, amount: 3, currency: 'PLN', kind: 'one_time_order', refId: 'OT-2' });
    await L.releaseRedemption({ kind: 'one_time_order', refId: 'OT-2' });
    await FoodUser.updateOne({ _id: u._id }, { loyaltyPoints: 120 }); // spent elsewhere meanwhile
    const out = await L.confirmRedemption({ kind: 'one_time_order', refId: 'OT-2' });
    assert.match(out.attention, /only 120 could be taken again/);
    assert.equal(await balance(u._id), 0);
});

test('the subscription payment handlers release and confirm points', async () => {
    const purpose = (await import('../src/modules/payments/purposes/subscription.purpose.js')).default;
    const u = await customer({ loyaltyPoints: 1000 });
    await L.holdRedemption({ userId: u._id, points: 600, amount: 6, currency: 'PLN', kind: 'subscription', refId: 'SUB-NOPE' });
    await purpose.onFailed({ refs: { subscriptionId: 'SUB-NOPE' } });
    assert.equal(await balance(u._id), 1000);
});

test('admins can add and remove points (never below zero) with a reason', async () => {
    const u = await customer({ loyaltyPoints: 50 });
    await assert.rejects(L.adjustPoints({ userId: u._id, points: 10, note: '' }), /reason/);
    await L.adjustPoints({ userId: u._id, points: 200, note: 'Apology for a late delivery', admin: { email: 'a@x.pl' } });
    assert.equal(await balance(u._id), 250);
    await assert.rejects(L.adjustPoints({ userId: u._id, points: -300, note: 'Correction' }), { code: 'LOYALTY_INSUFFICIENT' });
    await L.adjustPoints({ userId: u._id, points: -250, note: 'Correction' });
    assert.equal(await balance(u._id), 0);
});

test('HTTP: customer balance/offer and admin report/adjust routes, with role checks', async () => {
    const http = (await import('http')).default;
    const express = (await import('express')).default;
    const { signAccessToken } = await import('../src/core/auth/token.util.js');
    const { authMiddleware } = await import('../src/core/auth/auth.middleware.js');
    const { requireRoles } = await import('../src/core/roles/role.middleware.js');
    const { FoodAdmin } = await import('../src/core/admin/admin.model.js');
    const app = express();
    app.use(express.json());
    app.use('/v1/dmb', (await import('../src/modules/dailymealbox/extra.routes.js')).default);
    app.use('/v1/food/admin/dmb', authMiddleware, requireRoles('ADMIN'), (await import('../src/modules/dailymealbox/extra.admin.routes.js')).default);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, path, token, body) => {
        const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
    };
    try {
        const u = await customer({ name: 'Http Customer', loyaltyPoints: 1200 });
        const userToken = signAccessToken({ userId: String(u._id), role: 'USER' });
        const admin = await FoodAdmin.create({ name: 'Root', email: `root${Date.now()}@x.pl`, password: 'Secret123!', adminRole: 'SUPER_ADMIN', role: 'ADMIN' });
        const adminToken = signAccessToken({ userId: String(admin._id), role: 'ADMIN' });

        const mine = await call('GET', '/v1/dmb/loyalty', userToken);
        assert.equal(mine.status, 200);
        assert.equal(mine.body.balance, 1200);
        const offer = await call('GET', '/v1/dmb/loyalty/offer?total=40', userToken);
        assert.deepEqual([offer.body.offer.available, offer.body.offer.maxPoints, offer.body.offer.maxAmount], [true, 1200, 12]);
        assert.equal((await call('GET', '/v1/dmb/loyalty')).status, 401, 'needs a login');

        assert.equal((await call('GET', '/v1/food/admin/dmb/loyalty/transactions', userToken)).status, 403, 'customers cannot read the admin report');
        const adj = await call('POST', '/v1/food/admin/dmb/loyalty/adjust', adminToken, { userId: String(u._id), points: 300, note: 'Goodwill' });
        assert.equal(adj.status, 200, JSON.stringify(adj.body));
        assert.equal(adj.body.transaction.balanceAfter, 1500);
        const report = await call('GET', '/v1/food/admin/dmb/loyalty/transactions?search=Http', adminToken);
        assert.equal(report.body.transactions[0].adminEmail, admin.email);
        const found = await call('GET', '/v1/food/admin/dmb/loyalty/customers?q=Http%20Customer', adminToken);
        assert.equal(found.body.customers[0].balance, 1500);
    } finally {
        server.close();
    }
});

test('customer and admin views show the balance, history and totals', async () => {
    const u = await customer({ name: 'Zofia Report' });
    await L.awardDeliveryPoints(fakeOrder(u._id));
    await L.adjustPoints({ userId: u._id, points: 190, note: 'Bonus' });
    await L.holdRedemption({ userId: u._id, points: 150, amount: 1.5, currency: 'PLN', kind: 'subscription', refId: 'SUB-VIEW' });
    await L.confirmRedemption({ kind: 'subscription', refId: 'SUB-VIEW' });

    const mine = await L.myLoyalty(u._id);
    assert.equal(mine.balance, 50);
    assert.equal(mine.totals.earned, 200);
    assert.equal(mine.totals.spent, 150);
    assert.equal(mine.history.length, 3);
    assert.equal(mine.settings.pointsPerDelivery, 10);

    const report = await L.listTransactions({ search: 'Zofia' });
    assert.equal(report.total, 3);
    assert.equal(report.transactions[0].customer.name, 'Zofia Report');
    assert.equal(report.summary.byType.redeem.points, -150);
    const found = await L.findCustomer('zofia');
    assert.equal(found[0].balance, 50);
});

test('one-time rewards: welcome, profile completed and first subscription are awarded once, from the admin amounts', async () => {
    const u = await customer({ email: '', dateOfBirth: null });
    assert.equal((await L.awardMilestonePoints(u._id, 'welcome')).points, 50);
    assert.equal(await L.awardMilestonePoints(u._id, 'welcome'), null, 'never twice');
    assert.equal((await L.awardMilestonePoints(u._id, 'first_subscription')).points, 100);
    assert.equal(L.isProfileComplete(await FoodUser.findById(u._id).lean()), false, 'no email / date of birth yet');
    assert.ok(L.isProfileComplete({ name: 'Anna', email: 'a@b.pl', dateOfBirth: new Date('1990-01-01') }));
    await setControl('loyaltyPoints', { profileCompletePoints: 40 });
    assert.equal((await L.awardMilestonePoints(u._id, 'profile_complete')).points, 40);
    assert.equal(await balance(u._id), 190);

    const mine = await L.myLoyalty(u._id);
    assert.deepEqual(mine.milestones.map((m) => [m.kind, m.done]), [['welcome', true], ['profile_complete', true], ['first_subscription', true]]);

    await setControl('loyaltyPoints', { welcomeBonusPoints: 0 });
    const v = await customer();
    assert.equal(await L.awardMilestonePoints(v._id, 'welcome'), null, '0 switches the reward off');
    assert.ok(!(await L.myLoyalty(v._id)).milestones.some((m) => m.kind === 'welcome'), 'an off reward is not advertised');
    const emp = await customer({ role: 'EMPLOYEE' });
    assert.equal(await L.awardMilestonePoints(emp._id, 'first_subscription'), null, 'office employees do not earn');
});
