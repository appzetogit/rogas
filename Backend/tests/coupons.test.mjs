// Coupon rules (ACM-19) shared by every checkout: subscriptions, single meals, pantry orders, office plans.
// Run: AMENDMENT_TEST_MONGO_URI=mongodb://127.0.0.1:27099 node --test tests/coupons.test.mjs
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { connect, disconnect, seedWorld, setControl, clearControls } = await import('./helpers/amendmentFixtures.mjs');

let w, svc, DMBCoupon, DMBCouponRedemption;
const adminId = new mongoose.Types.ObjectId();

before(async () => {
    await connect('coupons');
    w = await seedWorld();
    svc = await import('../src/modules/dailymealbox/coupons/coupon.service.js');
    ({ DMBCoupon, DMBCouponRedemption } = await import('../src/modules/dailymealbox/coupons/coupon.model.js'));
});
after(disconnect);
beforeEach(async () => {
    await DMBCoupon.deleteMany({});
    await DMBCouponRedemption.deleteMany({});
    await clearControls();
});

const make = (body) => svc.createCoupon({ type: 'percent', value: 10, ...body }, adminId);
const price = (code, base, extra = {}) => svc.priceCoupon({ code, kind: 'customer', ownerId: w.user._id, cityId: w.city._id, currency: 'PLN', base, ...extra });
const rejects = (p, code) => assert.rejects(p, (err) => err instanceof svc.CouponError && (code === undefined || err.code === code));

test('percent coupon: the stated percent of the meals, rounded to the cent', async () => {
    await make({ code: 'PCT20', value: 20 });
    const c = await price('pct20', 123.45);
    assert.equal(c.discount, 24.69);
    assert.equal(c.pct, 20);
});

test('percent coupon with a maximum: never more than the maximum', async () => {
    await make({ code: 'CAP15', value: 30, maxDiscountAmount: 15 });
    assert.equal((await price('CAP15', 100)).discount, 15);
    assert.equal((await price('CAP15', 40)).discount, 12, 'below the cap the percent applies');
});

test('fixed coupon: the amount, but never more than the meals', async () => {
    await make({ code: 'FIX30', type: 'fixed', value: 30, currency: 'PLN' });
    assert.equal((await price('FIX30', 100)).discount, 30);
    await setControl('couponCodes', { enabled: true, maxDiscountPct: 100 });
    assert.equal((await price('FIX30', 20)).discount, 20, 'a 30 coupon on a 20 order takes 20, not 30');
});

test('platform ceiling (ACM-19): no order loses more than maxDiscountPct, whatever the coupon says', async () => {
    await make({ code: 'BIGFIX', type: 'fixed', value: 80, currency: 'PLN' });
    await setControl('couponCodes', { enabled: true, maxDiscountPct: 25 });
    const c = await price('BIGFIX', 100);
    assert.equal(c.discount, 25);
    assert.equal(c.cappedByCeiling, true);
    await assert.rejects(make({ code: 'TOOMUCH', value: 40 }), (err) => err.code === 'COUPON_OVER_CEILING', 'a percent coupon above the ceiling cannot be created');
});

test('coupons switched off for the city: refused with the reason', async () => {
    await make({ code: 'OFF10' });
    await setControl('couponCodes', { enabled: false, maxDiscountPct: 50 }, w.city._id);
    await rejects(price('OFF10', 100), 'COUPONS_DISABLED');
});

test('minimum order: refused below it, accepted at it', async () => {
    await make({ code: 'MIN50', minOrderAmount: 50 });
    await rejects(price('MIN50', 49.99), 'COUPON_MIN_ORDER');
    assert.equal((await price('MIN50', 50)).discount, 5);
});

test('validity window, paused coupons and unknown codes are refused', async () => {
    const day = 86_400_000;
    await make({ code: 'LATER', validFrom: new Date(Date.now() + day) });
    await make({ code: 'OLD', validFrom: new Date(Date.now() - 3 * day), validUntil: new Date(Date.now() - day) });
    await make({ code: 'PAUSED', isActive: false });
    await rejects(price('LATER', 100));
    await rejects(price('OLD', 100), 'COUPON_EXPIRED');
    await rejects(price('PAUSED', 100));
    await rejects(price('NOPE', 100));
});

test('audience, city and currency limits', async () => {
    await make({ code: 'OFFICEONLY', audience: 'office' });
    await make({ code: 'OTHERCITY', cityIds: [new mongoose.Types.ObjectId()] });
    await make({ code: 'EURO', type: 'fixed', value: 5, currency: 'EUR' });
    await rejects(price('OFFICEONLY', 100));
    await rejects(price('OTHERCITY', 100));
    await rejects(price('EURO', 100));
    await rejects(price('OTHERCITY', 100, { cityId: null }));
});

test('one use per customer: held while paying, released on failure, kept when paid', async () => {
    await make({ code: 'ONCE', perUserLimit: 1 });
    const c = await price('ONCE', 100);
    await svc.reserveCoupon({ coupon: c, kind: 'customer', ownerId: w.user._id, refType: 'one_time_order', refId: 'order-1', currency: 'PLN' });
    await rejects(price('ONCE', 100), 'COUPON_ALREADY_USED');
    await svc.releaseCoupon({ refType: 'one_time_order', refId: 'order-1', note: 'failed' });
    const again = await price('ONCE', 100);
    await svc.reserveCoupon({ coupon: again, kind: 'customer', ownerId: w.user._id, refType: 'pantry_order', refId: 'PO-1', currency: 'PLN' });
    await svc.confirmCoupon({ refType: 'pantry_order', refId: 'PO-1' });
    assert.equal((await DMBCoupon.findOne({ code: 'ONCE' })).usedCount, 1);
    await rejects(price('ONCE', 100), 'COUPON_ALREADY_USED');
    await svc.confirmCoupon({ refType: 'pantry_order', refId: 'PO-1' });
    assert.equal((await DMBCoupon.findOne({ code: 'ONCE' })).usedCount, 1, 'a payment confirmed twice counts once');
});

test('total uses: the last use cannot be taken twice', async () => {
    await make({ code: 'TWO', usageLimit: 2, perUserLimit: 5 });
    const other = await w.FoodUser.create({ phone: '+48700000001', name: 'Ola', role: 'USER' });
    for (const [owner, ref] of [[w.user._id, 'a'], [other._id, 'b']]) {
        const c = await svc.priceCoupon({ code: 'TWO', kind: 'customer', ownerId: owner, cityId: w.city._id, currency: 'PLN', base: 100 });
        await svc.reserveCoupon({ coupon: c, kind: 'customer', ownerId: owner, refType: 'subscription', refId: ref, currency: 'PLN' });
    }
    await rejects(price('TWO', 100), 'COUPON_USED_UP');
});

test('admin list shows uses and the money given away per currency', async () => {
    await make({ code: 'STATS' });
    const c = await price('STATS', 80);
    await svc.reserveCoupon({ coupon: c, kind: 'customer', ownerId: w.user._id, refType: 'one_time_order', refId: 'x', currency: 'PLN' });
    await svc.confirmCoupon({ refType: 'one_time_order', refId: 'x' });
    const { coupons } = await svc.listCouponsAdmin();
    const row = coupons.find((r) => r.code === 'STATS');
    assert.equal(row.stats.uses, 1);
    assert.deepEqual(row.stats.discounts, [{ currency: 'PLN', amount: 8 }]);
});

test('a used coupon is paused, not deleted; an unused one is deleted', async () => {
    const used = await make({ code: 'USED' });
    const fresh = await make({ code: 'FRESH' });
    const c = await price('USED', 100);
    await svc.reserveCoupon({ coupon: c, kind: 'customer', ownerId: w.user._id, refType: 'one_time_order', refId: 'y', currency: 'PLN' });
    assert.deepEqual(await svc.deleteCoupon(used._id), { deleted: false, deactivated: true });
    assert.equal((await DMBCoupon.findById(used._id)).isActive, false);
    assert.deepEqual(await svc.deleteCoupon(fresh._id), { deleted: true });
});
