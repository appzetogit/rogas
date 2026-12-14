import { generateInvoicePdf, signInvoiceLink } from '../services/invoice.service.js';

export async function downloadInvoiceController(req, res, next) {
    try {
        const { orderId } = req.params; // Using orderId to represent the subscription id
        const user = req.user; // Added by authMiddleware

        if (!user) {
            return res.status(401).json({ success: false, message: 'Unauthorized' });
        }

        const doc = await generateInvoicePdf(orderId, user);

        // Set response headers to force download as PDF
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=Invoice-${orderId}.pdf`);

        // Pipe the PDF document to the response
        doc.pipe(res);
    } catch (error) {
        if (error.name === 'ValidationError' || error.name === 'AuthError' || error.statusCode === 400) {
            return res.status(400).json({ success: false, message: error.message });
        }
        console.error('Error generating invoice PDF:', error);
        return res.status(500).json({ success: false, message: 'Failed to generate invoice PDF' });
    }
}

/**
 * A short-lived signed link to the invoice PDF. The app opens it as a normal URL: inside the mobile app wrapper a
 * blob download is ignored, while a URL is handed to the phone's browser / PDF viewer. The invoice is built once
 * here first, so a subscription that has no invoice (unpaid, cash on delivery) answers with its reason instead.
 */
export async function invoiceLinkController(req, res) {
    try {
        const user = req.user;
        if (!user) return res.status(401).json({ success: false, message: 'Unauthorized' });
        const doc = await generateInvoicePdf(req.params.orderId, user);
        doc.on('data', () => {});
        const { url, expiresAt } = signInvoiceLink(String(req.params.orderId), String(user._id || user.userId), 15 * 60);
        // Without API_PUBLIC_URL the link is relative to this API (fine for the web app, which shares the origin).
        const full = /^https?:/.test(url) ? url : `${req.protocol}://${req.get('host')}${url}`;
        return res.json({ success: true, url: full, expiresAt });
    } catch (error) {
        if (error.name === 'ValidationError' || error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        console.error('Error preparing invoice link:', error);
        return res.status(500).json({ success: false, message: 'Failed to prepare the invoice' });
    }
}
