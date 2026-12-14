import React, { useState, useEffect } from 'react';
import { dmbCustomerAPI } from "@food/api";
import { ArrowLeft, PlusCircle, Loader2, Info } from 'lucide-react';
import { useTranslation } from "react-i18next";
import { tKey } from "../../../shared/i18n";

// What a card payment was for (wallet top-ups are already in the wallet's own history).
const PURPOSE_LABELS = {
    subscription: tKey("Subscription payment"),
    one_time_order: tKey("Single meal payment"),
    pantry: tKey("Pantry order payment"),
    tip: tKey("Driver tip"),
    cod_switch: tKey("Subscription payment"),
};
import useMoney from "../../../shared/payments/money";
import usePaymentMethods from "../../../shared/payments/usePaymentMethods";
import PaymentMethodPicker from "../../../shared/payments/PaymentMethodPicker";
import { continueHostedPayment, paymentRequestExtras } from "../../../shared/payments/api";

export function WalletScreen({ onBack, currentUser }) {
    const { t } = useTranslation("customer");
    const { money, currency } = useMoney({ dialCode: currentUser?.countryCode });
    const [walletData, setWalletData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [showTopupModal, setShowTopupModal] = useState(false);
    const [topupAmount, setTopupAmount] = useState('');
    const [processing, setProcessing] = useState(false);
    const methods = usePaymentMethods({ dialCode: currentUser?.countryCode, enabled: showTopupModal });

    useEffect(() => {
        fetchWallet();
    }, []);

    const [cardPayments, setCardPayments] = useState([]);
    const fetchWallet = async () => {
        try {
            setLoading(true);
            const [res, pays] = await Promise.all([
                dmbCustomerAPI.getWallet(),
                dmbCustomerAPI.getMyPayments().catch(() => null),
            ]);
            if (res.data?.success) {
                setWalletData(res.data.data.wallet);
            }
            setCardPayments((pays?.data?.payments || []).filter((p) => PURPOSE_LABELS[p.purpose]));
        } catch (error) {
            console.error("Error fetching wallet", error);
        } finally {
            setLoading(false);
        }
    };

    const handleTopup = async () => {
        const amount = parseFloat(topupAmount);
        if (isNaN(amount) || amount <= 0) return;

        try {
            setProcessing(true);

            // 1. Create the payment. The server chooses (or uses the chosen) provider for the customer's country.
            const orderRes = await dmbCustomerAPI.createWalletTopupOrder(
                amount,
                paymentRequestExtras({ provider: methods.selected, returnPath: '/user/wallet', cancelPath: '/user/wallet' })
            );
            if (!orderRes.data?.success) throw new Error("Failed to create order");
            const data = orderRes.data.data;

            // 2a. Przelewy24 / Stripe: continue on the provider's page; the wallet is credited when the payment is confirmed.
            const { redirected } = await continueHostedPayment(data.payment, { panel: 'user' });
            if (redirected) return;

            // No hosted page came back: the server offered no payment method this screen can open.
            console.error("No payment page was returned for this top-up");
        } catch (error) {
            console.error("Topup error", error);
        } finally {
            setProcessing(false);
        }
    };

    const balance = walletData?.balance || 0;
    // Wallet movements and card payments in one history, newest first.
    const transactions = [
        ...(walletData?.transactions || []),
        ...cardPayments.map((p) => ({
            _id: p.id,
            type: 'card_payment',
            amount: p.amount,
            description: `${t(PURPOSE_LABELS[p.purpose])}${p.refunded > 0 ? ` · ${t("refunded {{amount}}", { amount: money(p.refunded) })}` : ''}`,
            createdAt: p.date,
        })),
    ].sort((a, b) => new Date(b.createdAt || b.date) - new Date(a.createdAt || a.date));

    const getIcon = (type) => {
        if (type === 'addition') return { icon: 'payments', bg: 'bg-[#1f7a63]/10', color: 'text-[#1f7a63]' };
        if (type === 'refund') return { icon: 'account_balance_wallet', bg: 'bg-[#1f7a63]/10', color: 'text-[#1f7a63]' };
        return { icon: 'restaurant', bg: 'bg-[#3e4945]/10', color: 'text-[#3e4945]' };
    };

    return (
        <div className="bg-[#F5F5F0] min-h-screen text-[#1b1c1c] relative">
            {/* Top App Bar */}
            <header className="fixed top-0 left-0 w-full md:left-64 md:w-[calc(100%_-_16rem)] z-40 bg-white flex justify-between items-center px-5 h-14 shadow-sm border-b border-[#bec9c3]/20">
                <button onClick={onBack} className="text-primary cursor-pointer active:scale-95 transition-all w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100">
                    <ArrowLeft size={24} />
                </button>
                <h1 className="text-xl font-extrabold text-primary text-center">{t("My Wallet")}</h1>
                <div className="w-8" />
            </header>

            {/* Main Content Canvas */}
            <main className="pt-20 pb-24 px-4 sm:px-8 lg:px-10 w-full max-w-7xl mx-auto">
                {/* Balance Section */}
                <section className="mt-4">
                    <div className="bg-white rounded-xl p-6 shadow-[0_2px_8px_rgba(0,0,0,0.08)] flex flex-col gap-4 relative overflow-hidden">
                        {/* Abstract decorative element */}
                        <div className="absolute -right-10 -top-10 w-32 h-32 bg-[#1f7a63]/5 rounded-full blur-3xl"></div>
                        <div>
                            <p className="text-[14px] font-semibold text-[#3e4945] opacity-70">{t("Current Balance")}</p>
                            <h2 className="text-[32px] text-[#1f7a63] font-extrabold mt-1">{money(balance)}</h2>
                        </div>
                        <button 
                            onClick={() => setShowTopupModal(true)}
                            className="bg-[#1f7a63] hover:bg-[#155a49] text-white font-semibold text-[16px] py-3.5 rounded-lg w-full transition-all duration-200 active:scale-[0.98] flex items-center justify-center gap-2"
                        >
                            <PlusCircle className="text-[20px]" />
                            {t("Top up wallet")}
                        </button>
                    </div>
                </section>

                {/* Transaction History */}
                <section className="mt-6">
                    <div className="flex justify-between items-center mb-4">
                        <h3 className="text-[18px] font-extrabold text-[#1b1c1c]">{t("Transaction History")}</h3>
                        {/* <button className="text-[#1f7a63] font-semibold text-[14px]">See all</button> */}
                    </div>
                    {loading ? (
                        <div className="flex justify-center p-4">
                            <Loader2 className="animate-spin text-[#1f7a63]" />
                        </div>
                    ) : transactions.length === 0 ? (
                        <p className="text-center text-sm text-gray-500 py-4">{t("No transactions yet.")}</p>
                    ) : (
                        <div className="space-y-3">
                            {transactions.map((tx, idx) => {
                                const isPositive = tx.type === 'addition' || tx.type === 'refund';
                                const { icon, bg, color } = getIcon(tx.type);
                                return (
                                    <div key={idx} className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] flex items-center justify-between transition-colors active:bg-[#f6f3f2] cursor-pointer">
                                        <div className="flex items-center gap-4">
                                            <div className={`w-11 h-11 ${bg} rounded-lg flex items-center justify-center`}>
                                                <span className={`material-symbols-outlined ${color}`}>{icon}</span>
                                            </div>
                                            <div>
                                                <p className="font-semibold text-[14px] text-[#1b1c1c]">{tx.description || tx.type}</p>
                                                <p className="font-normal text-[13px] text-[#3e4945]">{new Date(tx.createdAt).toLocaleDateString()}</p>
                                            </div>
                                        </div>
                                        <span className={`font-semibold text-[16px] ${isPositive ? 'text-[#1f7a63]' : 'text-[#3e4945]'}`}>
                                            {isPositive ? "+" : "-"}{money(Math.abs(Number(tx.amount)))}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

            </main>

            {/* Top-up Modal */}
            {showTopupModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl">
                        <h3 className="text-xl font-bold mb-4">{t("Top up wallet")}</h3>
                        <p className="text-sm text-gray-500 mb-4">{t("Enter amount to add to your wallet")}</p>
                        <input
                            type="number"
                            className="w-full border-2 border-gray-200 rounded-lg p-3 outline-none focus:border-[#1f7a63] mb-4"
                            placeholder={t("Amount in {{currency}}", { currency })}
                            value={topupAmount}
                            onChange={(e) => setTopupAmount(e.target.value)}
                        />
                        <PaymentMethodPicker
                            className="mb-6"
                            providers={methods.providers}
                            selected={methods.selected}
                            onSelect={methods.setSelected}
                            loading={methods.loading}
                            error={methods.error}
                        />
                        <div className="flex gap-3">
                            <button 
                                onClick={() => setShowTopupModal(false)}
                                className="flex-1 py-3 bg-gray-100 text-gray-700 font-bold rounded-lg active:scale-95 transition-transform"
                            >
                                {t("Cancel")}
                            </button>
                            <button 
                                onClick={handleTopup}
                                disabled={processing || !topupAmount || methods.loading || !methods.providers.length}
                                className="flex-1 py-3 bg-[#1f7a63] text-white font-bold rounded-lg active:scale-95 transition-transform disabled:opacity-50 flex justify-center items-center gap-2"
                            >
                                {processing ? <Loader2 className="animate-spin" /> : t("Proceed")}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
