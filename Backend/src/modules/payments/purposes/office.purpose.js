/** refs: { officePaymentId }. Delivering means creating the employees' meal assignments and subscriptions. */
export default {
    async onPaid(tx) {
        const { fulfilOfficePayment } = await import('../../dailymealbox/office/office.assignment.service.js');
        const { attention } = await fulfilOfficePayment(tx.refs?.officePaymentId, { paymentTxId: tx.publicId, providerPaymentId: tx.providerPaymentId });
        // The coupon used on this order counts as used now that it is paid (ACM-19).
        const { confirmCoupon } = await import('../../dailymealbox/coupons/coupon.service.js');
        await confirmCoupon({ refType: 'office_payment', refId: String(tx.refs?.officePaymentId) });
        // Employees who could not be served were still paid for: flag the payment so an admin refunds or fixes them.
        return attention ? { attention } : undefined;
    },

    async onFailed(tx) {
        const { OfficePayment } = await import('../../dailymealbox/office/models/officePayment.model.js');
        await OfficePayment.updateOne({ _id: tx.refs?.officePaymentId, status: 'pending' }, { $set: { status: 'failed' } });
        const { releaseCoupon } = await import('../../dailymealbox/coupons/coupon.service.js');
        await releaseCoupon({ refType: 'office_payment', refId: String(tx.refs?.officePaymentId), note: 'Payment failed or expired' });
    }
};
