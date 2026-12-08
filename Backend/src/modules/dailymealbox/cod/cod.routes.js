import express from 'express';
import { authMiddleware } from '../../../core/auth/auth.middleware.js';
import { requireRoles } from '../../../core/roles/role.middleware.js';
import { previewSwitchToOnline, startSwitchToOnline, codReceipts } from './cod.service.js';

/**
 * Cash on delivery — customer endpoints (mounted at /api/v1/dmb). Checkout itself goes through /dmb/payments/create-order
 * with paymentMode 'cod'; the driver side lives in tracking/driver.routes.js; admin in cod.admin.routes.js.
 */
const router = express.Router();
const customer = [authMiddleware, requireRoles('USER', 'EMPLOYEE')];
const uid = (req) => req.user?.userId || req.user?._id;

const send = (fn) => async (req, res) => {
    try {
        const data = await fn(req, res);
        if (!res.headersSent) res.json({ success: true, ...data });
    } catch (err) {
        res.status(err.statusCode || 400).json({ success: false, code: err.code, message: err.message, details: err.details });
    }
};

/** What paying online for the rest of the period would cost (and which deliveries stay cash because they are locked). */
router.get('/cod/subscriptions/:id/switch-preview', ...customer, send(async (req) => ({ plan: await previewSwitchToOnline({ userId: uid(req), subscriptionId: req.params.id }) })));

/** Starts that payment; the subscription becomes prepaid when it arrives (payments purpose cod_switch). */
router.post('/cod/subscriptions/:id/switch-to-online', ...customer, send(async (req) => {
    const b = req.body || {};
    const { payment, plan } = await startSwitchToOnline({
        userId: uid(req), subscriptionId: req.params.id, expectedAmount: b.expectedAmount, provider: b.provider,
        returnPath: b.returnPath, cancelPath: b.cancelPath, language: b.language
    });
    return { payment, plan };
}));

/** Delivered cash deliveries of a subscription — one receipt each. */
router.get('/cod/subscriptions/:id/receipts', ...customer, send(async (req) => ({ receipts: await codReceipts({ userId: uid(req), subscriptionId: req.params.id }) })));

router.get('/cod/receipts/:orderId/pdf', ...customer, async (req, res) => {
    try {
        const { generateCashReceiptPdf } = await import('../../food/user/services/invoice.service.js');
        const doc = await generateCashReceiptPdf(req.params.orderId, { _id: uid(req) });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename=Receipt-${req.params.orderId}.pdf`);
        doc.pipe(res);
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

export default router;
