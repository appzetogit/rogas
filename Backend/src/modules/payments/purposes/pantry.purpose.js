/** refs: { orderIds: ["PO-XXXXXX", ...] }: one payment can settle several pantry orders (one per date/slot group). */
export default {
    async onPaid(tx) {
        const { PantryOrder } = await import('../../food/restaurant/models/pantryOrder.model.js');
        const orderIds = tx.refs?.orderIds || [];
        if (!orderIds.length) throw new Error('Payment has no pantry orders attached');
        // A coupon held for this cart (under its first order) is now used.
        const { confirmCoupon } = await import('../../dailymealbox/coupons/coupon.service.js');
        await confirmCoupon({ refType: 'pantry_order', refId: orderIds[0] });
        await PantryOrder.updateMany(
            { orderId: { $in: orderIds }, status: 'pending_payment' },
            { $set: { status: 'paid', paymentId: tx.providerPaymentId || tx.publicId, paymentOrderId: tx.providerOrderId || tx.publicId, paymentStatus: 'completed' } }
        );
        // Tell the shop at once (push + inbox + live update of its orders screen). onPaid runs exactly once per payment.
        try {
            const paid = await PantryOrder.find({ orderId: { $in: orderIds }, status: 'paid' }).select('vendorId orderId items deliveryDates deliverySlots').lean();
            if (paid.length) {
                const vendorId = paid[0].vendorId;
                const itemCount = paid.reduce((n, o) => n + (o.items || []).reduce((m, i) => m + (Number(i.quantity) || 0), 0), 0);
                const { sendNotificationToUser } = await import('../../../core/notifications/notification.service.js');
                const { msg } = await import('../../i18n/i18n.service.js');
                await sendNotificationToUser({
                    recipientId: vendorId,
                    recipientType: 'vendor',
                    title: msg('New pantry order 🛍️'),
                    body: msg('{{count}} item(s) ordered ({{orders}}). Open your orders to prepare them.', { count: itemCount, orders: paid.map((o) => o.orderId).join(', ') }),
                    data: { screen: 'pantry_orders', event: 'new_pantry_order', orderIds: paid.map((o) => o.orderId).join(',') }
                });
                const { getIO } = await import('../../../config/socket.js');
                getIO()?.to(`restaurant:${vendorId}`).to(`vendor_${vendorId}`).emit('new_pantry_order', { orderIds: paid.map((o) => o.orderId) });
            }
        } catch { /* a notification never blocks the payment */ }
        const missing = await PantryOrder.countDocuments({ orderId: { $in: orderIds }, status: 'cancelled' });
        return missing ? { attention: `${missing} pantry order(s) were cancelled before their payment arrived` } : undefined;
    },

    async onFailed(tx) {
        const { PantryOrder } = await import('../../food/restaurant/models/pantryOrder.model.js');
        await PantryOrder.updateMany({ orderId: { $in: tx.refs?.orderIds || [] }, status: 'pending_payment' }, { $set: { status: 'cancelled', paymentStatus: 'failed' } });
        if (tx.refs?.orderIds?.[0]) {
            const { releaseCoupon } = await import('../../dailymealbox/coupons/coupon.service.js');
            await releaseCoupon({ refType: 'pantry_order', refId: tx.refs.orderIds[0], note: 'Payment failed or expired' });
        }
    }
};
