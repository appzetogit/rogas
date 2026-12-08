/**
 * refs: { subscriptionId, boundary }. A cash-on-delivery subscription switched to online payment: the rest of its period
 * (from `boundary`) was paid. metadata.plan is the breakdown the customer saw (dailymealbox/cod/cod.service.js).
 */
export default {
    async onPaid(tx) {
        const { completeCodSwitch } = await import('../../dailymealbox/cod/cod.service.js');
        return completeCodSwitch(tx);
    }
};
