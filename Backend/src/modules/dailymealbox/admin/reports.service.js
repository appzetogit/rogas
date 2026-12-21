import mongoose from 'mongoose';
import { DMBDailyOrder } from '../subscription/dmb.dailyOrder.model.js';
import { PantryOrder } from '../../food/restaurant/models/pantryOrder.model.js';
import { PaymentTransaction } from '../../payments/payments.models.js';
import { DMBCashLedger } from '../cod/cashLedger.model.js';
import { DMBCreditNote } from '../billing/creditNote.service.js';
import { AdminCity } from '../../food/admin/models/adminCity.model.js';
import { FoodRestaurant } from '../../food/restaurant/models/restaurant.model.js';
import { commissionPctFor } from '../platform/fees.service.js';
import { dateOnlyFromStr, addDays, localToday, storageDateStr } from '../../../utils/platformTime.js';

/**
 * Admin reports on DailyMealBox data (subscription deliveries, single meals, pantry bags, online payments, cash on delivery,
 * credit notes). Every amount stays in its own currency: totals are grouped per currency, never added across currencies.
 */

const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const MAX_ROWS = 2000;

export class ReportError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ReportError';
        this.statusCode = 400;
    }
}

/** { from, to } (YYYY-MM-DD, inclusive) → [start, endExclusive] storage dates. Default: the current month so far. */
const range = ({ from, to } = {}) => {
    const today = localToday();
    const start = from ? dateOnlyFromStr(from) : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const end = to ? dateOnlyFromStr(to) : today;
    if (!start || !end) throw new ReportError('Choose valid dates');
    if (end < start) throw new ReportError('The end date must be on or after the start date');
    if ((end - start) / 86_400_000 > 400) throw new ReportError('Choose at most about a year at a time');
    return { start, endEx: addDays(end, 1), from: storageDateStr(start), to: storageDateStr(end) };
};

/** City metadata: zone → city, and the zones of a chosen city. */
const cityMaps = async () => {
    const cities = await AdminCity.find({}).select('name zoneIds currency').lean();
    const zoneCity = new Map();
    for (const c of cities) for (const z of c.zoneIds || []) zoneCity.set(String(z), c);
    return { cities, zoneCity };
};
const zonesOfCity = (cities, cityId) => {
    if (!cityId) return null;
    const c = cities.find((x) => String(x._id) === String(cityId));
    return (c?.zoneIds || []).map((z) => new mongoose.Types.ObjectId(String(z)));
};

const addTo = (map, currency, key, amount) => {
    const cur = currency || '—';
    const row = map.get(cur) || {};
    row[key] = r2((row[key] || 0) + (Number(amount) || 0));
    map.set(cur, row);
};
const perCurrency = (map) => [...map].map(([currency, v]) => ({ currency, ...v }));

const TYPE_LABEL = { subscription: 'Subscription', one_time_select: 'Single meal', pre_order: 'Pre-order', pantry: 'Pantry' };
const paymentOf = (o) => (o.paymentMode === 'cod' ? 'Cash on delivery' : o.subscriptionId?.source === 'office' ? 'Office (invoice)' : 'Online');

// ─── Orders ─────────────────────────────────────────────────────────────────────────────────────────────────

export const ordersReport = async ({ from, to, cityId, vendorId, status, type, payment } = {}) => {
    const r = range({ from, to });
    const { cities, zoneCity } = await cityMaps();
    const zones = zonesOfCity(cities, cityId);
    const rows = [];

    if (type !== 'pantry') {
        const q = { deliveryDate: { $gte: r.start, $lt: r.endEx } };
        if (zones) q.zoneId = { $in: zones };
        if (vendorId && mongoose.Types.ObjectId.isValid(vendorId)) q.vendorId = vendorId;
        if (status) q.status = status;
        if (type) q.orderType = type === 'subscription' ? { $in: ['subscription', null] } : type;
        if (payment === 'cod') q.paymentMode = 'cod';
        const orders = await DMBDailyOrder.find(q).sort({ deliveryDate: -1 }).limit(MAX_ROWS)
            .populate('userId', 'name phone').populate('vendorId', 'restaurantName').populate('subscriptionId', 'source companyName')
            .select('orderId orderType deliveryDate deliverySlot status paymentMode pricing meals zoneId userId vendorId subscriptionId').lean();
        for (const o of orders) {
            const pay = paymentOf(o);
            if (payment === 'office' && pay !== 'Office (invoice)') continue;
            if (payment === 'online' && pay !== 'Online') continue;
            rows.push({
                date: storageDateStr(o.deliveryDate), ref: o.orderId, type: TYPE_LABEL[o.orderType || 'subscription'] || o.orderType,
                customer: o.subscriptionId?.source === 'office' ? `${o.userId?.name || ''} (${o.subscriptionId.companyName || 'office'})` : o.userId?.name || '',
                vendor: o.vendorId?.restaurantName || '', city: zoneCity.get(String(o.zoneId))?.name || '', slot: o.deliverySlot,
                items: (o.meals || []).map((m) => `${m.quantity || 1}× ${m.name && m.name !== 'No meal set' ? m.name : 'meal'}`).join(', '),
                status: o.status, payment: pay, total: r2(o.pricing?.totalPrice || 0), currency: o.pricing?.currency || ''
            });
        }
    }

    if ((!type || type === 'pantry') && (!payment || payment === 'online')) {
        const q = { status: { $in: ['paid', 'cancelled'] }, 'dailyDeliveries.date': { $gte: r.start, $lt: r.endEx } };
        if (zones) q.zoneId = { $in: zones };
        if (vendorId && mongoose.Types.ObjectId.isValid(vendorId)) q.vendorId = vendorId;
        const orders = await PantryOrder.find(q).limit(MAX_ROWS).populate('userId', 'name phone').populate('vendorId', 'restaurantName zoneId').lean();
        for (const o of orders) {
            const n = Math.max(1, (o.dailyDeliveries || []).length);
            for (const d of o.dailyDeliveries || []) {
                if (d.date < r.start || d.date >= r.endEx) continue;
                const st = o.status === 'cancelled' ? 'cancelled' : d.status;
                if (status && st !== status) continue;
                rows.push({
                    date: storageDateStr(d.date), ref: o.orderId, type: 'Pantry', customer: o.userId?.name || '', vendor: o.vendorId?.restaurantName || '',
                    city: zoneCity.get(String(o.zoneId || o.vendorId?.zoneId))?.name || '', slot: d.slot,
                    items: (o.items || []).map((i) => `${i.quantity}× ${i.title}`).join(', '),
                    status: st, payment: 'Online', total: r2((o.pricing?.total || 0) / n), currency: o.pricing?.currency || ''
                });
            }
        }
    }

    rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const byStatus = {};
    const totals = new Map();
    for (const row of rows) {
        byStatus[row.status] = (byStatus[row.status] || 0) + 1;
        if (!['cancelled', 'skipped', 'failed'].includes(row.status)) addTo(totals, row.currency, 'value', row.total);
    }
    return { from: r.from, to: r.to, count: rows.length, byStatus, totals: perCurrency(totals), rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
};

// ─── Transactions ──────────────────────────────────────────────────────────────────────────────────────────

const PURPOSE_LABEL = {
    subscription: 'Subscription', pantry: 'Pantry order', one_time_order: 'Single meal', office: 'Office plan', tip: 'Driver tip',
    wallet_topup: 'Wallet top-up', driver_deposit: 'Driver cash deposit', cod_switch: 'Switch to online payment'
};

export const transactionsReport = async ({ from, to, kind, currency } = {}) => {
    const r = range({ from, to });
    const rows = [];
    const cur = currency ? String(currency).toUpperCase() : null;

    if (!kind || kind === 'online' || kind === 'refund') {
        const q = { status: { $in: ['paid', 'partially_refunded', 'refunded'] }, paidAt: { $gte: r.start, $lt: r.endEx } };
        if (cur) q.currency = cur;
        const txs = await PaymentTransaction.find(q).sort({ paidAt: -1 }).limit(MAX_ROWS)
            .select('publicId purpose provider amountMinor currency paidAt status customer refunds').lean();
        for (const tx of txs) {
            if (kind !== 'refund') {
                rows.push({
                    date: tx.paidAt, kind: 'Online payment', purpose: PURPOSE_LABEL[tx.purpose] || tx.purpose, ref: tx.publicId,
                    party: tx.customer?.name || tx.customer?.email || '', method: tx.provider, amount: r2(tx.amountMinor / 100), currency: tx.currency, status: tx.status
                });
            }
            for (const rf of tx.refunds || []) {
                if (rf.status !== 'processed') continue;
                rows.push({
                    date: rf.updatedAt || rf.createdAt || tx.paidAt, kind: 'Refund', purpose: PURPOSE_LABEL[tx.purpose] || tx.purpose, ref: tx.publicId,
                    party: tx.customer?.name || '', method: tx.provider, amount: -r2(rf.amountMinor / 100), currency: tx.currency, status: 'refunded', note: rf.reason || ''
                });
            }
        }
    }

    if (!kind || kind === 'cash') {
        const q = { type: 'collected', createdAt: { $gte: r.start, $lt: r.endEx } };
        if (cur) q.currency = cur;
        const cash = await DMBCashLedger.find(q).sort({ createdAt: -1 }).limit(MAX_ROWS).populate('driverId', 'name').populate('orderId', 'orderId').lean();
        for (const c of cash) {
            rows.push({
                date: c.createdAt, kind: 'Cash collected', purpose: 'Cash on delivery', ref: c.orderId?.orderId || '', party: c.driverId?.name ? `Driver ${c.driverId.name}` : '',
                method: 'cash', amount: r2(c.amount), currency: c.currency, status: 'collected'
            });
        }
    }

    if (!kind || kind === 'credit_note') {
        const q = { issuedAt: { $gte: r.start, $lt: r.endEx } };
        if (cur) q.currency = cur;
        const notes = await DMBCreditNote.find(q).sort({ issuedAt: -1 }).limit(MAX_ROWS).lean();
        for (const n of notes) {
            rows.push({
                date: n.issuedAt, kind: 'Credit note', purpose: `Invoice ${n.invoiceNumber}`, ref: n.creditNoteNumber, party: n.buyer?.name || '',
                method: '', amount: -r2(n.totals?.gross || 0), currency: n.currency, status: 'issued', note: n.reason || ''
            });
        }
    }

    rows.sort((a, b) => new Date(b.date) - new Date(a.date));
    const totals = new Map();
    for (const row of rows) {
        const key = row.kind === 'Online payment' ? 'online' : row.kind === 'Refund' ? 'refunds' : row.kind === 'Cash collected' ? 'cash' : 'creditNotes';
        addTo(totals, row.currency, key, row.amount);
        addTo(totals, row.currency, 'net', row.amount);
    }
    return { from: r.from, to: r.to, count: rows.length, totals: perCurrency(totals), rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
};

// ─── Vendors ───────────────────────────────────────────────────────────────────────────────────────────────

export const vendorsReport = async ({ from, to, cityId, vendorType } = {}) => {
    const r = range({ from, to });
    const { cities, zoneCity } = await cityMaps();
    const zones = zonesOfCity(cities, cityId);
    const vq = { status: 'approved' };
    if (vendorType) vq.vendorType = vendorType;
    if (zones) vq.zoneId = { $in: zones };
    const vendors = await FoodRestaurant.find(vq).select('restaurantName vendorType zoneId mealRating rating').lean();
    const ids = vendors.map((v) => v._id);

    const meal = await DMBDailyOrder.aggregate([
        { $match: { vendorId: { $in: ids }, deliveryDate: { $gte: r.start, $lt: r.endEx } } },
        { $group: {
            _id: { vendorId: '$vendorId', currency: '$pricing.currency' },
            delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
            notDelivered: { $sum: { $cond: [{ $in: ['$status', ['failed', 'skipped', 'cancelled']] }, 1, 0] } },
            food: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, { $ifNull: ['$pricing.foodCost', 0] }, 0] } },
            ratingSum: { $sum: { $ifNull: ['$ratings.mealQuality', 0] } },
            ratingCount: { $sum: { $cond: [{ $gt: ['$ratings.mealQuality', 0] }, 1, 0] } }
        } }
    ]);
    const pantry = await PantryOrder.aggregate([
        { $match: { vendorId: { $in: ids }, status: 'paid' } },
        { $addFields: { deliveryCount: { $size: { $ifNull: ['$dailyDeliveries', []] } } } },
        { $unwind: '$dailyDeliveries' },
        { $match: { 'dailyDeliveries.date': { $gte: r.start, $lt: r.endEx } } },
        { $group: {
            _id: { vendorId: '$vendorId', currency: '$pricing.currency', order: '$_id' },
            delivered: { $sum: { $cond: [{ $eq: ['$dailyDeliveries.status', 'delivered'] }, 1, 0] } },
            all: { $sum: 1 },
            items: { $first: { $subtract: [{ $ifNull: ['$pricing.itemsTotal', 0] }, { $ifNull: ['$pricing.couponDiscount', 0] }] } },
            deliveries: { $first: '$deliveryCount' }
        } }
    ]);
    const stats = new Map();
    const key = (v, c) => `${v}|${c || ''}`;
    for (const m of meal) {
        const k = key(m._id.vendorId, m._id.currency);
        stats.set(k, { vendorId: String(m._id.vendorId), currency: m._id.currency || '', delivered: m.delivered, notDelivered: m.notDelivered, gross: r2(m.food), ratingSum: m.ratingSum, ratingCount: m.ratingCount });
    }
    for (const p of pantry) {
        // An order's item total covers every one of its deliveries: each delivered bag earns its share.
        const k = key(p._id.vendorId, p._id.currency);
        const s = stats.get(k) || { vendorId: String(p._id.vendorId), currency: p._id.currency || '', delivered: 0, notDelivered: 0, gross: 0, ratingSum: 0, ratingCount: 0 };
        s.delivered += p.delivered;
        s.gross = r2(s.gross + (p.items * p.delivered) / Math.max(1, p.deliveries));
        stats.set(k, s);
    }
    const rows = [];
    for (const v of vendors) {
        const mine = [...stats.values()].filter((s) => s.vendorId === String(v._id));
        const list = mine.length ? mine : [{ vendorId: String(v._id), currency: zoneCity.get(String(v.zoneId))?.currency || '', delivered: 0, notDelivered: 0, gross: 0, ratingSum: 0, ratingCount: 0 }];
        const pct = await commissionPctFor(v._id);
        for (const s of list) {
            const commission = r2(s.gross * pct / 100);
            rows.push({
                vendorId: String(v._id), vendor: v.restaurantName, type: v.vendorType || 'restaurant', city: zoneCity.get(String(v.zoneId))?.name || '',
                delivered: s.delivered, notDelivered: s.notDelivered, gross: s.gross, commissionPct: pct, commission, net: r2(s.gross - commission),
                rating: s.ratingCount ? r2(s.ratingSum / s.ratingCount) : null, currency: s.currency
            });
        }
    }
    rows.sort((a, b) => b.gross - a.gross);
    const totals = new Map();
    for (const row of rows) {
        addTo(totals, row.currency, 'gross', row.gross);
        addTo(totals, row.currency, 'commission', row.commission);
        addTo(totals, row.currency, 'net', row.net);
    }
    return { from: r.from, to: r.to, count: rows.length, totals: perCurrency(totals), rows };
};

// ─── Tax / VAT ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * VAT per city and month on DELIVERED sales (PRD §16.9): meals, delivery and pantry items by VAT rate, less credit notes.
 * Rows: { city, month, currency, category, ratePct, net, vat, gross }.
 */
export const taxReport = async ({ from, to, cityId } = {}) => {
    const r = range({ from, to });
    const { cities, zoneCity } = await cityMaps();
    const zones = zonesOfCity(cities, cityId);
    const groups = new Map();
    const put = (city, month, currency, category, ratePct, net, vat) => {
        const k = `${city}|${month}|${currency}|${category}|${ratePct}`;
        const g = groups.get(k) || { city, month, currency, category, ratePct, net: 0, vat: 0 };
        g.net = r2(g.net + net);
        g.vat = r2(g.vat + vat);
        groups.set(k, g);
    };

    const q = { status: 'delivered', deliveryDate: { $gte: r.start, $lt: r.endEx } };
    if (zones) q.zoneId = { $in: zones };
    const orders = await DMBDailyOrder.find(q).select('zoneId deliveryDate pricing').lean();
    for (const o of orders) {
        const city = zoneCity.get(String(o.zoneId))?.name || 'Unknown city';
        const month = storageDateStr(o.deliveryDate).slice(0, 7);
        const p = o.pricing || {};
        const cur = p.currency || '';
        put(city, month, cur, 'Meals', Number(p.foodVat) || 0, Number(p.foodCost) || 0, Number(p.foodVatAmount) || 0);
        const deliveryNet = (Number(p.deliveryFee) || 0) + (Number(p.crossZoneSurcharge) || 0);
        if (deliveryNet || p.deliveryVatAmount) put(city, month, cur, 'Delivery', Number(p.deliveryVat) || 0, deliveryNet, Number(p.deliveryVatAmount) || 0);
        if (p.platformFee) put(city, month, cur, 'Platform fee', 0, Number(p.platformFee) || 0, 0);
    }

    const pq = { status: 'paid', 'dailyDeliveries.date': { $gte: r.start, $lt: r.endEx } };
    if (zones) pq.zoneId = { $in: zones };
    const bags = await PantryOrder.find(pq).select('zoneId vendorId dailyDeliveries pricing').populate('vendorId', 'zoneId').lean();
    for (const o of bags) {
        const n = Math.max(1, (o.dailyDeliveries || []).length);
        const p = o.pricing || {};
        const city = zoneCity.get(String(o.zoneId || o.vendorId?.zoneId))?.name || 'Unknown city';
        for (const d of o.dailyDeliveries || []) {
            if (d.status !== 'delivered' || d.date < r.start || d.date >= r.endEx) continue;
            const month = storageDateStr(d.date).slice(0, 7);
            const itemsNet = ((Number(p.itemsTotal) || 0) - (Number(p.couponDiscount) || 0)) / n;
            put(city, month, p.currency || '', 'Pantry items', Number(p.foodVatPercent) || 0, itemsNet, (Number(p.foodVatAmount) || 0) / n);
            if (p.deliveryFee) put(city, month, p.currency || '', 'Pantry delivery', 0, (Number(p.deliveryFee) || 0) / n, 0);
        }
    }

    const notes = await DMBCreditNote.find({ issuedAt: { $gte: r.start, $lt: r.endEx } }).lean();
    for (const n of notes) {
        const month = storageDateStr(n.issuedAt).slice(0, 7);
        put('All cities', month, n.currency || '', 'Credit notes', 0, -(Number(n.totals?.net) || 0), -(Number(n.totals?.vat) || 0));
    }

    const rows = [...groups.values()].map((g) => ({ ...g, gross: r2(g.net + g.vat) }))
        .sort((a, b) => (a.month === b.month ? a.city.localeCompare(b.city) || a.category.localeCompare(b.category) : a.month < b.month ? 1 : -1));
    const totals = new Map();
    for (const row of rows) {
        addTo(totals, row.currency, 'net', row.net);
        addTo(totals, row.currency, 'vat', row.vat);
        addTo(totals, row.currency, 'gross', row.gross);
    }
    return { from: r.from, to: r.to, count: rows.length, totals: perCurrency(totals), rows };
};

// ─── Feedback ──────────────────────────────────────────────────────────────────────────────────────────────

export const feedbackReport = async ({ from, to, cityId, vendorId, maxRating } = {}) => {
    const r = range({ from, to });
    const { cities, zoneCity } = await cityMaps();
    const zones = zonesOfCity(cities, cityId);
    const q = { isRated: true, ratedAt: { $gte: r.start, $lt: r.endEx } };
    if (zones) q.zoneId = { $in: zones };
    if (vendorId && mongoose.Types.ObjectId.isValid(vendorId)) q.vendorId = vendorId;
    if (maxRating) q['ratings.overall'] = { $lte: Number(maxRating) };
    const orders = await DMBDailyOrder.find(q).sort({ ratedAt: -1 }).limit(MAX_ROWS)
        .populate('userId', 'name').populate('vendorId', 'restaurantName')
        .select('orderId ratedAt ratings deliveryRating ratingFeedback vendorResponse zoneId userId vendorId').lean();
    const rows = orders.map((o) => ({
        date: o.ratedAt, ref: o.orderId, customer: o.userId?.name || '', vendor: o.vendorId?.restaurantName || '', city: zoneCity.get(String(o.zoneId))?.name || '',
        meal: o.ratings?.mealQuality ?? null, delivery: o.ratings?.deliveryExperience ?? o.deliveryRating ?? null, overall: o.ratings?.overall ?? null,
        comment: o.ratingFeedback || '', reply: o.vendorResponse?.hidden ? '' : o.vendorResponse?.text || ''
    }));
    const avg = (k) => {
        const v = rows.map((x) => x[k]).filter((x) => Number(x) > 0);
        return v.length ? r2(v.reduce((s, x) => s + x, 0) / v.length) : null;
    };
    return { from: r.from, to: r.to, count: rows.length, averages: { meal: avg('meal'), delivery: avg('delivery'), overall: avg('overall') }, rows };
};

// ─── CSV ───────────────────────────────────────────────────────────────────────────────────────────────────

/** `columns`: [[header, key or fn(row)]]. Excel-friendly (BOM, quoted, ; separated is avoided for portability). */
export const toCsv = (columns, rows) => {
    const cell = (v) => {
        const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [columns.map(([h]) => cell(h)).join(',')];
    for (const row of rows) lines.push(columns.map(([, k]) => cell(typeof k === 'function' ? k(row) : row[k])).join(','));
    return `﻿${lines.join('\r\n')}`;
};

export const CSV_COLUMNS = {
    orders: [['Date', 'date'], ['Order', 'ref'], ['Type', 'type'], ['Customer', 'customer'], ['Vendor', 'vendor'], ['City', 'city'], ['Slot', 'slot'], ['Items', 'items'], ['Status', 'status'], ['Payment', 'payment'], ['Total', 'total'], ['Currency', 'currency']],
    transactions: [['Date', 'date'], ['Kind', 'kind'], ['For', 'purpose'], ['Reference', 'ref'], ['Customer / party', 'party'], ['Method', 'method'], ['Amount', 'amount'], ['Currency', 'currency'], ['Status', 'status'], ['Note', 'note']],
    vendors: [['Vendor', 'vendor'], ['Type', 'type'], ['City', 'city'], ['Delivered', 'delivered'], ['Not delivered', 'notDelivered'], ['Gross', 'gross'], ['Commission %', 'commissionPct'], ['Commission', 'commission'], ['Net to vendor', 'net'], ['Meal rating', 'rating'], ['Currency', 'currency']],
    tax: [['Month', 'month'], ['City', 'city'], ['Category', 'category'], ['VAT %', 'ratePct'], ['Net', 'net'], ['VAT', 'vat'], ['Gross', 'gross'], ['Currency', 'currency']],
    feedback: [['Date', 'date'], ['Order', 'ref'], ['Customer', 'customer'], ['Vendor', 'vendor'], ['City', 'city'], ['Meal', 'meal'], ['Delivery', 'delivery'], ['Overall', 'overall'], ['Comment', 'comment'], ['Vendor reply', 'reply']]
};
