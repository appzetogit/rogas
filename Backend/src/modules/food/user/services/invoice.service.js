import PDFDocument from 'pdfkit';
import crypto from 'crypto';
import { DMBSubscription } from '../../../dailymealbox/subscription/subscription.model.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { FoodUser } from '../../../../core/users/user.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import mongoose from 'mongoose';
import { platformCurrencySync } from '../../../payments/payments.settings.js';

/**
 * Subscription receipt / B2B VAT invoice (CA-v2-01 / CA-v2-02).
 *
 * Visibility (Gap O): B2C receipts follow ACM-131 (VAT lines), ACM-132 (fee lines), ACM-133 (vendor name) and
 * ACM-167 ("Prepared by [cook first name]"). The final total and the full B2B VAT breakdown are EU-mandatory and are
 * always printed. Track 1 cooks never appear with a NIP: the seller of record is DailyMealBox (Gap AB).
 */

const money = (currency, n) => `${currency} ${(Number(n) || 0).toFixed(2)}`;

/** The seller block, from the admin's Business Settings (name and address) instead of fixed text. */
const writeSeller = async (doc) => {
    let settings = null;
    try {
        const { FoodBusinessSettings } = await import('../../admin/models/businessSettings.model.js');
        settings = await FoodBusinessSettings.findOne({}).lean();
    } catch { /* fall back to the brand name */ }
    doc.text(`Seller: ${settings?.companyName || 'DailyMealBox'}`);
    const address = [settings?.address, [settings?.pincode, settings?.state || settings?.region].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    if (address) doc.text(address);
    if (settings?.email) doc.text(settings.email);
};

const loadVisibility = async (zoneId) => {
    try {
        const { visibilityFor } = await import('../../../dailymealbox/platform/visibility.js');
        return await visibilityFor('customer', { zoneId });
    } catch {
        return { visCustomerVat: true, visCustomerFees: true, visCustomerVendorName: true, preparedByCredit: false };
    }
};

/** Builds the PDF for a subscription the user owns. `user` may be a FoodUser document or the JWT claims. */
export async function generateInvoicePdf(subscriptionId, user) {
    if (!mongoose.Types.ObjectId.isValid(subscriptionId)) {
        throw new ValidationError('Invalid subscription ID');
    }
    const userId = user?._id || user?.userId;
    const customer = await FoodUser.findById(userId).lean();
    if (!customer) throw new ValidationError('Customer not found');

    const subscription = await DMBSubscription.findById(subscriptionId).lean();
    if (!subscription) throw new ValidationError('Subscription not found');
    if (String(subscription.userId) !== String(customer._id)) throw new ValidationError('Access denied to this subscription');
    if (subscription.status === 'pending_payment') throw new ValidationError('This subscription has not been paid yet');
    // Cash on delivery: nothing was paid for the period — each delivery paid at the door has its own cash receipt.
    if (subscription.paymentMode === 'cod') throw new ValidationError('This subscription is paid in cash at the door. Each delivered meal has its own receipt.');

    const vendor = await FoodRestaurant.findById(subscription.vendorId).lean();
    if (!vendor) throw new ValidationError('Vendor not found');

    // B2B data is taken from the subscription (what was invoiced at checkout), falling back to the profile.
    const isVat = (subscription.invoiceType || customer.invoiceType) === 'b2b_vat';
    const company = {
        name: subscription.companyName || customer.companyName,
        nip: subscription.companyNip || customer.companyNip,
        address: customer.registeredAddress || customer.companyAddress || '',
        email: subscription.billingEmail || customer.billingEmail || customer.email
    };
    if (isVat && (!company.name || !company.nip)) {
        throw new ValidationError('Missing required billing information for Full VAT Invoice. Please update your profile settings.');
    }
    const vis = await loadVisibility(subscription.zoneId);

    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    doc.fontSize(20).text(isVat ? 'Full VAT Invoice' : 'Receipt', { align: 'center' });
    doc.moveDown();
    doc.fontSize(12).text(`Invoice Number: INV-${subscription.subscriptionId || subscription._id}`);
    doc.text(`Invoice Date: ${new Date(subscription.updatedAt || Date.now()).toISOString().slice(0, 10)}`);
    await writeSeller(doc);
    doc.moveDown();

    if (isVat || vis.visCustomerVendorName) {
        doc.fontSize(14).text('Meals by', { underline: true });
        doc.fontSize(12).text(vendor.restaurantName || 'DailyMealBox maker');
        doc.moveDown();
    }
    // ACM-167: credit line with the cook's first name only — never a surname or business details.
    if (vis.preparedByCredit && vendor.vendorType === 'home_cook') {
        doc.fontSize(12).text(`Prepared by ${String(vendor.ownerName || '').trim().split(/\s+/)[0] || 'our cook'}`);
        doc.moveDown();
    }

    doc.fontSize(14).text('Customer Details', { underline: true });
    if (isVat) {
        doc.fontSize(12).text(`Company Name: ${company.name}`);
        doc.text(`VAT Number (NIP): ${company.nip}`);
        if (company.address) doc.text(`Address: ${company.address}`);
        doc.text(`Billing Email: ${company.email || ''}`);
        doc.text(`Contact Name: ${customer.name || ''}`);
    } else {
        doc.fontSize(12).text(`Name: ${customer.name || ''}`);
        if (customer.email) doc.text(`Email: ${customer.email}`);
    }
    doc.moveDown();

    const cycleLabel = { one_day: 'One day', weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', annual: 'Annual' };
    doc.fontSize(14).text('Subscription Details', { underline: true });
    doc.fontSize(12).text(`Subscription: ${subscription.subscriptionId}`);
    doc.text(`Plan: ${cycleLabel[subscription.billingCycle || subscription.duration] || subscription.duration || 'Subscription'}${subscription.familyBox?.enabled ? ' — Family Box' : ''}${subscription.subscriptionType === 'rotation' ? ' — Smart Rotation' : ''}`);
    doc.text(`Period: ${new Date(subscription.startDate).toISOString().slice(0, 10)} – ${subscription.endDate ? new Date(subscription.endDate).toISOString().slice(0, 10) : ''}`);
    if (subscription.quote?.orders) doc.text(`Deliveries: ${subscription.quote.orders}`);
    doc.moveDown();

    doc.fontSize(14).text('Billing Details', { underline: true });
    doc.fontSize(12);
    const currency = subscription.pricing?.currency || subscription.quote?.currency || platformCurrencySync();
    const q = subscription.quote;
    const sw = subscription.codSwitch?.txId ? subscription.codSwitch : null;
    // Started as cash on delivery and switched to online: this document covers only what was paid online.
    const total = sw ? sw.amount : (q?.totals?.total ?? subscription.pricing?.totalPrice ?? 0);
    if (sw) {
        const l = sw.lines || {};
        const day = (d) => new Date(d).toISOString().slice(0, 10);
        doc.text(`Deliveries from ${day(sw.boundary)} to ${subscription.endDate ? day(new Date(new Date(subscription.endDate).getTime() - 86_400_000)) : ''} (${sw.deliveries})`);
        doc.text(`Meals: ${money(currency, l.food)}`);
        if (isVat || vis.visCustomerVat) doc.text(`Food VAT: ${money(currency, l.foodVat)}`);
        if (isVat || vis.visCustomerFees) doc.text(`Delivery: ${money(currency, l.delivery)}`);
        if (isVat || vis.visCustomerVat) doc.text(`Delivery VAT: ${money(currency, l.deliveryVat)}`);
        if (sw.platformFee > 0 && (isVat || vis.visCustomerFees)) doc.text(`Platform fee (one-time): ${money(currency, sw.platformFee)}`);
        if (isVat) {
            const vat = (l.foodVat || 0) + (l.deliveryVat || 0);
            doc.moveDown();
            doc.text(`Total VAT: ${money(currency, vat)}`);
            doc.text(`Total Excluding Tax: ${money(currency, total - vat)}`);
        } else if (!vis.visCustomerVat) {
            doc.text('All prices include VAT.');
        }
        doc.text('Earlier deliveries were paid in cash at the door and have their own receipts.');
    } else if (q?.lines?.length) {
        for (const line of q.lines) {
            const isVatLine = line.key === 'food_vat' || line.key === 'delivery_vat';
            const isFeeLine = line.key === 'delivery' || line.key === 'platform_fee';
            if (!isVat && isVatLine && !vis.visCustomerVat) continue;
            if (!isVat && isFeeLine && !vis.visCustomerFees) continue;
            doc.text(`${line.label}: ${money(currency, line.amount)}`);
        }
        if (isVat) {
            const vat = (q.totals.foodVat || 0) + (q.totals.deliveryVat || 0);
            doc.moveDown();
            doc.text(`Total VAT: ${money(currency, vat)}`);
            doc.text(`Total Excluding Tax: ${money(currency, total - vat)}`);
        } else if (!vis.visCustomerVat) {
            doc.text('All prices include VAT.');
        }
    } else {
        const p = subscription.pricing || {};
        const vat = (p.foodVatAmount || 0) + (p.deliveryVatAmount || 0);
        if (isVat || vis.visCustomerVat) {
            if (p.foodVatAmount) doc.text(`Food VAT: ${money(currency, p.foodVatAmount)}`);
            if (p.deliveryVatAmount) doc.text(`Delivery VAT: ${money(currency, p.deliveryVatAmount)}`);
        }
        if (isVat) doc.text(`Total Excluding Tax: ${money(currency, total - vat)}`);
    }
    // Reward points paid part of the order: VAT stays on the full price, the points are shown as part of the payment.
    const points = !sw ? subscription.loyaltyRedemption : null;
    const pointsAmount = Number(points?.amount) || 0;
    doc.moveDown();
    if (pointsAmount > 0) {
        doc.text(`Order Total: ${money(currency, total)}`);
        doc.text(`Paid with reward points (${points.points}): -${money(currency, pointsAmount)}`);
    }
    doc.fontSize(14).text(`Total Paid Amount: ${money(currency, Math.round((total - pointsAmount) * 100) / 100)}`);
    doc.fontSize(12).text(`Payment Method: ${subscription.paymentMethod || 'Online'}${pointsAmount > 0 ? ' + reward points' : ''}`);
    doc.end();
    return doc;
}

/**
 * Cash on delivery: the receipt of ONE delivered meal paid in cash at the door (PRD §8.6 — a receipt per delivered
 * delivery, payment method "cash"). Lines are that delivery's frozen price; the first delivery also carries the one-time
 * platform fee. B2B customers get the VAT invoice form with their company details.
 */
export async function generateCashReceiptPdf(orderId, user) {
    if (!mongoose.Types.ObjectId.isValid(String(orderId))) throw new ValidationError('Invalid delivery');
    const userId = user?._id || user?.userId;
    const { DMBDailyOrder } = await import('../../../dailymealbox/subscription/dmb.dailyOrder.model.js');
    const order = await DMBDailyOrder.findById(orderId).lean();
    if (!order || String(order.userId) !== String(userId)) throw new ValidationError('Receipt not found');
    if (order.paymentMode !== 'cod' || !order.cod?.collected) throw new ValidationError('This delivery has no cash receipt');
    const [customer, subscription, vendor] = await Promise.all([
        FoodUser.findById(userId).lean(),
        DMBSubscription.findById(order.subscriptionId).lean(),
        FoodRestaurant.findById(order.vendorId).lean()
    ]);
    const isVat = (subscription?.invoiceType || customer?.invoiceType) === 'b2b_vat';
    const company = {
        name: subscription?.companyName || customer?.companyName,
        nip: subscription?.companyNip || customer?.companyNip,
        address: customer?.registeredAddress || customer?.companyAddress || ''
    };
    const vis = await loadVisibility(order.zoneId);
    const currency = order.pricing?.currency || platformCurrencySync();
    const p = order.pricing || {};
    const fee = Number(order.cod.platformFee) || 0;
    const total = Number(order.cod.amountDue) || 0;
    const day = (d) => new Date(d).toISOString().slice(0, 10);

    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    doc.fontSize(20).text(isVat && company.nip ? 'Full VAT Invoice' : 'Receipt', { align: 'center' });
    doc.moveDown();
    doc.fontSize(12).text(`Receipt Number: RCPT-${order.orderId}`);
    doc.text(`Date: ${day(order.cod.collectedAt || order.deliveredAt || order.deliveryDate)}`);
    await writeSeller(doc);
    doc.moveDown();
    if ((isVat || vis.visCustomerVendorName) && vendor?.restaurantName) {
        doc.fontSize(14).text('Meals by', { underline: true });
        doc.fontSize(12).text(vendor.restaurantName);
        doc.moveDown();
    }
    if (vis.preparedByCredit && vendor?.vendorType === 'home_cook') {
        doc.fontSize(12).text(`Prepared by ${String(vendor.ownerName || '').trim().split(/\s+/)[0] || 'our cook'}`);
        doc.moveDown();
    }
    doc.fontSize(14).text('Customer Details', { underline: true });
    if (isVat && company.nip) {
        doc.fontSize(12).text(`Company Name: ${company.name || ''}`);
        doc.text(`VAT Number (NIP): ${company.nip}`);
        if (company.address) doc.text(`Address: ${company.address}`);
    } else {
        doc.fontSize(12).text(`Name: ${customer?.name || ''}`);
    }
    doc.moveDown();
    doc.fontSize(14).text('Delivery', { underline: true });
    doc.fontSize(12).text(`Order: ${order.orderId}`);
    if (subscription?.subscriptionId) doc.text(`Subscription: ${subscription.subscriptionId}`);
    doc.text(`Delivered on: ${day(order.deliveryDate)} (${order.deliverySlot})`);
    for (const m of order.meals || []) doc.text(`${m.quantity || 1} × ${m.name || 'Meal'}${m.memberLabel ? ` (${m.memberLabel})` : ''}`);
    doc.moveDown();
    doc.fontSize(14).text('Billing Details', { underline: true });
    doc.fontSize(12);
    const showVat = isVat || vis.visCustomerVat;
    const showFees = isVat || vis.visCustomerFees;
    doc.text(`Meals: ${money(currency, p.foodCost)}`);
    if (showVat && p.foodVatAmount) doc.text(`Food VAT (${p.foodVat || 0}%): ${money(currency, p.foodVatAmount)}`);
    if (showFees) doc.text(`Delivery: ${money(currency, p.deliveryFee)}`);
    if (showVat && p.deliveryVatAmount) doc.text(`Delivery VAT (${p.deliveryVat || 0}%): ${money(currency, p.deliveryVatAmount)}`);
    if (fee > 0 && showFees) doc.text(`Platform fee (one-time): ${money(currency, fee)}`);
    if (isVat) {
        const vat = (Number(p.foodVatAmount) || 0) + (Number(p.deliveryVatAmount) || 0);
        doc.moveDown();
        doc.text(`Total VAT: ${money(currency, vat)}`);
        doc.text(`Total Excluding Tax: ${money(currency, total - vat)}`);
    } else if (!vis.visCustomerVat) {
        doc.text('All prices include VAT.');
    }
    doc.moveDown();
    doc.fontSize(14).text(`Total Paid Amount: ${money(currency, total)}`);
    doc.fontSize(12).text('Payment Method: Cash on delivery');
    doc.end();
    return doc;
}

/** The PDF as a Buffer (for email/WhatsApp attachments). */
export const renderInvoiceBuffer = async (subscriptionId, userId) => {
    const doc = await generateInvoicePdf(subscriptionId, { _id: userId });
    const chunks = [];
    return new Promise((resolve, reject) => {
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
};

// ─── Signed download links (WhatsApp / email attachments fetch the PDF without a login) ──────────────────────

const linkSecret = () => process.env.INVOICE_LINK_SECRET || `invoice-link:${process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET || ''}`;

export const signInvoiceLink = (subscriptionId, userId, ttlSeconds = 7 * 24 * 3600) => {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = `${subscriptionId}.${userId}.${exp}`;
    const sig = crypto.createHmac('sha256', linkSecret()).update(payload).digest('hex').slice(0, 40);
    const base = String(process.env.API_PUBLIC_URL || '').replace(/\/$/, '');
    return { url: `${base}/api/v1/dmb/invoices/${subscriptionId}/pdf?u=${userId}&exp=${exp}&sig=${sig}`, expiresAt: new Date(exp * 1000) };
};

export const verifyInvoiceLink = ({ subscriptionId, u, exp, sig }) => {
    if (!subscriptionId || !u || !exp || !sig) return false;
    if (Number(exp) < Math.floor(Date.now() / 1000)) return false;
    const expected = crypto.createHmac('sha256', linkSecret()).update(`${subscriptionId}.${u}.${exp}`).digest('hex').slice(0, 40);
    return expected.length === String(sig).length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(sig)));
};
