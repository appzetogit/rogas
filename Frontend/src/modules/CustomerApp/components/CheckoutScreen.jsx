import { useEffect, useMemo, useState } from "react";
import { IMAGES } from "../types";
import { dmbCustomerAPI } from "@food/api";
import useDeliverySlots from "../../../shared/hooks/useDeliverySlots";
import { ArrowLeft, Banknote, CheckCircle, Lock } from 'lucide-react';
import { dmbLegalAPI } from "@food/api";
import { useTranslation } from "react-i18next";
import useMoney from "../../../shared/payments/money";
import usePaymentMethods from "../../../shared/payments/usePaymentMethods";
import PaymentMethodPicker from "../../../shared/payments/PaymentMethodPicker";
import { continueHostedPayment, paymentRequestExtras } from "../../../shared/payments/api";
import { getCurrentLanguage } from "@/shared/i18n";
import { useQuote, QuoteSummary } from "./amendment/quote";
import { PaymentModeChooser, CodScheduleSummary } from "./amendment/cod";
import { RewardPointsToggle } from "./amendment/loyalty";
import { CouponBox } from "./amendment/coupon";
import { trackEvent } from "../../../shared/analytics/ga4";

export function CheckoutScreen({
  onGoBack,
  onConfirmSubscription,
  onGoToInvoiceSettings,
  onShowNotificationToast,
  invoicePrefs,
  setInvoicePrefs,
  selectedPlanDetails,
}) {
  const { t } = useTranslation("customer");
  const [paying, setPaying] = useState(false);
  const { getSlot, window: slotWindow, label: slotName, icon: slotIcon } = useDeliverySlots();
  const plan = selectedPlanDetails || {};
  const methods = usePaymentMethods({ zoneId: plan.zoneId });
  const { money } = useMoney({ zoneId: plan.zoneId });
  const meals = plan.meals || [];
  const durationLabel = plan.durationLabel || "Weekly";

  // The server quote is the only price shown and charged (Amendment v2 Extra). Older drafts without a quoteInput are
  // converted so a checkout restored from sessionStorage still works.
  const quoteInput = useMemo(() => {
    if (!plan.vendorId) return null;
    if (plan.quoteInput) return plan.quoteInput;
    return {
      subscriptionPlanId: plan.subscriptionPlanId,
      vendorId: plan.vendorId,
      zoneId: plan.zoneId,
      meals: (plan.meals || []).map((m) => ({ mealPlanId: m.mealPlanId, quantity: m.quantity || 1 })),
      deliverySlots: plan.deliverySlots?.length ? plan.deliverySlots : plan.deliverySlot ? [plan.deliverySlot] : [],
      deliveryDays: plan.deliveryDays,
      startDate: plan.startDate || undefined,
    };
  }, [plan]);
  // Coupon: the server prices it with the quote (meals only, before VAT); only a valid code is sent with the order.
  const [couponCode, setCouponCode] = useState("");
  const pricedInput = useMemo(() => (quoteInput && couponCode ? { ...quoteInput, couponCode } : quoteInput), [quoteInput, couponCode]);
  const { quote, loading: quoting, error: quoteError, refresh: refreshQuote } = useQuote(pricedInput);
  const couponResult = couponCode ? quote?.coupon || null : null;
  const orderInput = couponResult?.valid ? pricedInput : quoteInput;
  useEffect(() => {
    if (plan.vendorId) trackEvent("checkout_began", { vendor_id: plan.vendorId, value: plan.expectedTotal || undefined });
  }, [plan.vendorId]); // eslint-disable-line react-hooks/exhaustive-deps
  const totalPrice = quote?.totals?.total ?? 0;
  // Cash on delivery ("Pay per delivery"): offered by the server per customer and plan; nothing is charged at checkout.
  const codOffer = quote?.cashOnDelivery || null;
  const [payModeChoice, setPayMode] = useState("online");
  const payMode = payModeChoice === "cod" && codOffer?.available ? "cod" : "online";
  // Reward points: only on online payment; the server re-checks and charges the provider the total minus their value.
  const loyaltyOffer = quote?.loyalty || null;
  const [usePoints, setUsePoints] = useState(false);
  const pointsApplied = usePoints && payMode === "online" && loyaltyOffer?.available ? loyaltyOffer.maxPoints : 0;
  const pointsDiscount = pointsApplied ? loyaltyOffer.maxAmount : 0;
  const payNow = Math.round((totalPrice - pointsDiscount) * 100) / 100;
  const fmtShortDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(getCurrentLanguage(), { weekday: "short", day: "numeric", month: "short" });
  // Custom days are listed by name (Mon, Wed, Fri) instead of the word "custom".
  const dayName = (d) => new Date(Date.UTC(2024, 0, 7 + Number(d))).toLocaleDateString(getCurrentLanguage(), { weekday: "short", timeZone: "UTC" });
  const customDayList = quote?.deliveryDaysList || plan.quoteInput?.deliveryDaysList || plan.deliveryDaysList || [];
  const deliveryDays = (plan.quoteInput?.deliveryDays === "custom" || plan.deliveryDays === "custom")
    ? (customDayList.length ? [...customDayList].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(dayName).join(", ") : t("Custom days"))
    : plan.deliveryDays === "full_week" || plan.quoteInput?.deliveryDays === "full_week" ? t("Full Week") : t("Mon – Fri");
  const describeSlot = (key) => {
    if (!key) return "";
    const win = slotWindow(key);
    return `${slotIcon(key)} ${slotName(key)}${win ? ` (${win})` : ""}`;
  };
  const slotKeys = plan.quoteInput?.deliverySlots || plan.deliverySlots || (plan.deliverySlot ? [plan.deliverySlot] : []);
  const slotLabel = slotKeys.map(describeSlot).join(" + ");

  // Amendment 1 #3 (EU consumer law): the Terms of Sale must be accepted with an UNTICKED checkbox before subscribing,
  // and the acceptance (version + time) is logged. #7: optional note to the kitchen (allergies).
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsDoc, setTermsDoc] = useState(null);
  const [showTerms, setShowTerms] = useState(false);
  const [specialInstructions, setSpecialInstructions] = useState("");
  useEffect(() => {
    let alive = true;
    dmbLegalAPI.user.document("terms_of_sale", getCurrentLanguage())
      .then((res) => { if (alive) setTermsDoc(res.data?.document || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const handlePayment = async () => {
    if (paying) return;
    const token = localStorage.getItem("user_accessToken");
    if (!token) {
      onShowNotificationToast(t("⚠️ Please log in to subscribe"));
      return;
    }

    if (!termsAccepted) {
      onShowNotificationToast(t("Please accept the Terms of Sale to continue"));
      return;
    }

    setPaying(true);
    try {
      // Log the acceptance (document version + timestamp). Never blocks the purchase if no document is published yet.
      if (termsDoc?.version) {
        try {
          await dmbLegalAPI.user.accept({ docType: "terms_of_sale", version: termsDoc.version, language: getCurrentLanguage() });
        } catch (legalErr) {
          if (legalErr?.response?.status === 409) {
            onShowNotificationToast(t("The Terms of Sale were updated. Please read and accept them again."));
            setTermsAccepted(false);
            setPaying(false);
            dmbLegalAPI.user.document("terms_of_sale", getCurrentLanguage()).then((r) => setTermsDoc(r.data?.document || null)).catch(() => {});
            return;
          }
        }
      }
      // Step 1: Create the order on the backend. The server picks the payment provider for the customer's country
      // (or uses the one they chose) and returns what to do next.
      if (!quote) {
        setPaying(false);
        return;
      }
      const orderBody = {
        ...orderInput,
        ...(plan.addressId ? { addressId: plan.addressId } : { deliveryAddress: plan.deliveryAddress }),
        specialInstructions: specialInstructions.trim() || undefined,
        invoiceType: invoicePrefs?.receiptType === "vat" ? "b2b_vat" : "receipt",
        companyNip: invoicePrefs?.nipVat || undefined,
        companyName: invoicePrefs?.companyName || undefined,
        billingEmail: invoicePrefs?.billingEmail || undefined,
      };
      if (payMode === "cod") {
        // Pay per delivery: the server activates the subscription at once — no payment page.
        const res = await dmbCustomerAPI.createSubscriptionOrder({ ...orderBody, paymentMode: "cod", expectedTotal: codOffer.total });
        if (res.data?.success && res.data?.cod) {
          onConfirmSubscription();
          return;
        }
        onShowNotificationToast(t("Failed to initiate payment"));
        setPaying(false);
        return;
      }
      const orderRes = await dmbCustomerAPI.createSubscriptionOrder({
        ...orderInput,
        ...(plan.addressId ? { addressId: plan.addressId } : { deliveryAddress: plan.deliveryAddress }),
        expectedTotal: quote.totals.total, // the server refuses a different price (409 PRICE_CHANGED)
        redeemPoints: pointsApplied || undefined,
        specialInstructions: specialInstructions.trim() || undefined,
        invoiceType: invoicePrefs?.receiptType === "vat" ? "b2b_vat" : "receipt",
        companyNip: invoicePrefs?.nipVat || undefined,
        companyName: invoicePrefs?.companyName || undefined,
        billingEmail: invoicePrefs?.billingEmail || undefined,
        ...paymentRequestExtras({ provider: methods.selected, zoneId: plan.zoneId, returnPath: "/user/home", cancelPath: "/user/checkout" }),
      });

      // Step 2a: Przelewy24 / Stripe: leave for the provider's page. The webhook activates the subscription and the
      // return page brings the customer back.
      const { redirected } = await continueHostedPayment(orderRes.data.payment, { panel: "user" });
      if (redirected) return;

      // No hosted page came back: the server offered no payment method this screen can open.
      onShowNotificationToast(t("This payment method is not available. Please choose another one."));
      setPaying(false);
    } catch (err) {
      const code = err?.response?.data?.code;
      if (code === "PRICE_CHANGED") {
        await refreshQuote();
        onShowNotificationToast(t("The price has changed. Please review the new total and pay again."));
      } else if (String(code || "").startsWith("LOYALTY_")) {
        // The points balance or rules changed meanwhile: show the fresh offer.
        await refreshQuote();
        setUsePoints(false);
        onShowNotificationToast(" " + (err?.response?.data?.message || t("Your points could not be used. Please review your order.")));
      } else if (payMode === "cod" && ["COD_DISABLED", "COD_BLOCKED", "COD_OVER_MAX", "PHONE_NOT_VERIFIED", "UNPAID_DEBT", "COD_NOT_FOR_PLAN"].includes(code)) {
        // The cash option changed meanwhile (switched off, limit, account): show the fresh offer, back on online payment.
        await refreshQuote();
        setPayMode("online");
        onShowNotificationToast(t("Cash on delivery is not available right now. Please choose online payment."));
      } else {
        const msg = err?.response?.data?.message || err.message || t("Failed to initiate payment");
        onShowNotificationToast(" " + msg);
      }
      setPaying(false);
    }
  };

  // No plan to check out (draft expired, private browsing, or this page was opened directly — e.g. the browser's
  // Back button after a hosted payment page can reload the app fresh and lose the in-memory selection). Never show
  // a checkout with a payable PLN 0.00 button; send the customer back to pick a plan instead.
  if (!plan.vendorId) {
    return (
      <div className="bg-[#F5F5F0] text-[#1b1c1c] min-h-screen flex flex-col items-center justify-center px-6 text-center gap-4">
        <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center text-3xl">🛒</div>
        <h1 className="text-lg font-extrabold">{t("Nothing to check out")}</h1>
        <p className="text-sm text-[#6e7a74] max-w-xs">{t("Your plan selection has expired or wasn't found. Please pick a plan again.")}</p>
        <button onClick={onGoBack} className="mt-2 rounded-2xl bg-primary px-6 py-3 font-bold text-white">
          {t("Browse Plans")}
        </button>
      </div>
    );
  }

  return (
    <div className="bg-[#F5F5F0] text-[#1b1c1c] min-h-screen pb-32">
      {/* Top App Bar */}
      <header className="flex justify-between items-center w-full px-5 h-14 bg-white sticky top-0 z-40 border-b border-[#bec9c3]/20 shadow-sm">
        <button onClick={onGoBack} aria-label={t("Go back")} className="flex items-center active:scale-95 transition-all text-primary">
          <ArrowLeft className="text-[24px]" />
        </button>
        <h1 className="text-[17px] font-extrabold text-[#1b1c1c]">{t("Checkout")}</h1>
        <div className="w-9 h-9" />
      </header>

      <main className="px-5 mt-5 space-y-5">
        {/* Vendor & Plan Info */}
        {plan.vendorName && (
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-[#e4e2e1]/50 flex items-center gap-4">
            {plan.vendorImage && (
              <div className="w-16 h-16 rounded-xl overflow-hidden flex-shrink-0">
                <img src={plan.vendorImage} alt={plan.vendorName} className="w-full h-full object-cover" />
              </div>
            )}
            <div>
              <p className="font-extrabold text-[15px] text-[#1b1c1c]">{plan.vendorName}</p>
              <p className="text-[13px] text-[#6e7a74] mt-0.5">{t("{{durationLabel}} Plan", { durationLabel })}</p>
            </div>
          </div>
        )}

        {/* Order Summary */}
        <section>
          <h2 className="text-[17px] font-extrabold mb-3 text-[#1b1c1c]">{t("Order Summary")}</h2>
          <div className="bg-white rounded-2xl p-5 shadow-sm border border-[#e4e2e1]/30 space-y-3">

            {/* Selected Meals List */}
            {meals.length > 0 && <div className="space-y-2">
              <p className="text-[12px] font-bold text-[#6e7a74] uppercase tracking-wider mb-1">{t("Selected Meals")}</p>
              {meals.map((item, idx) => (
                <div key={item.mealPlanId || idx} className="flex justify-between text-[14px]">
                  <span className="text-[#1b1c1c] font-medium">{item.name}</span>
                  <span className="font-semibold text-[#6e7a74]">{t("{{price}}/day", { price: money(item.pricePerDay, { compact: true }) })}</span>
                </div>
              ))}
            </div>}
            {quote?.familyBox?.members?.length > 0 && (
              <p className="text-[13px] text-[#1b1c1c] font-medium">{t("Family Box · {{n}} people", { n: quote.familyBox.members.length })}</p>
            )}
            {quote?.rotation?.length > 0 && (
              <div className="space-y-1">
                {quote.rotation.map((r) => (
                  <p key={r.vendorId} className="text-[13px] flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full" style={{ background: r.color }} />{r.vendorName}</p>
                ))}
              </div>
            )}

            <div className="border-t border-[#f0eded] pt-3 space-y-2">
              <div className="flex justify-between text-[14px]">
                <span className="text-[#6e7a74] font-medium">{t("Duration")}</span>
                <span className="font-bold">{durationLabel}</span>
              </div>
              <div className="flex justify-between text-[14px]">
                <span className="text-[#6e7a74] font-medium">{t("Schedule")}</span>
                <span className="font-bold">{deliveryDays}</span>
              </div>
              <div className="flex justify-between text-[14px]">
                <span className="text-[#6e7a74] font-medium">{t("Time Slot")}</span>
                <span className="font-bold">{slotLabel}</span>
              </div>
              {plan.startDate && (
                <div className="flex justify-between text-[14px]">
                  <span className="text-[#6e7a74] font-medium">{t("🗓️ Start Date")}</span>
                  <span className="font-bold text-primary">
                    {new Date(plan.startDate).toLocaleDateString(getCurrentLanguage(), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[14px]">
                <span className="text-[#6e7a74] font-medium">{t("Delivery Address")}</span>
                <span className="font-bold text-right max-w-[180px] text-[12px] leading-snug">
                  {plan.addressText || (typeof plan.deliveryAddress === 'object' ? (plan.deliveryAddress?.street || plan.deliveryAddress?.address) : (plan.deliveryAddress || "—"))}
                </span>
              </div>

            </div>

            <QuoteSummary quote={quote} loading={quoting} error={quoteError} />
            <div className="mt-3">
              <CouponBox
                zoneId={plan.zoneId}
                code={couponCode}
                result={couponResult}
                busy={quoting && Boolean(couponCode)}
                money={money}
                onApply={(c) => setCouponCode(c)}
                onRemove={() => setCouponCode("")}
              />
            </div>
            {pointsApplied > 0 && (
              <div className="border-t border-[#f0eded] pt-3 space-y-1 text-[13px]">
                <div className="flex justify-between text-emerald-700">
                  <span>{t("Reward points ({{points}})", { points: pointsApplied.toLocaleString() })}</span>
                  <span className="font-bold">−{money(pointsDiscount)}</span>
                </div>
                <div className="flex justify-between text-[15px]">
                  <span className="font-extrabold">{t("To pay now")}</span>
                  <span className="font-extrabold text-primary">{money(payNow)}</span>
                </div>
              </div>
            )}
            {payMode === "cod" && (
              <CodScheduleSummary offer={codOffer} money={money} onlineTotal={totalPrice} fmtDate={fmtShortDate} slotName={slotName} />
            )}
          </div>
        </section>

        {/* Invoice Preference */}
        <section className="space-y-3">
          <h2 className="text-[13px] font-bold text-[#6e7a74] uppercase tracking-widest">{t("Invoice Preference")}</h2>
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => setInvoicePrefs({ ...invoicePrefs, receiptType: "simple" })}
              className={`py-3 px-4 rounded-xl font-bold text-xs transition-all active:scale-95 flex items-center justify-center gap-2 shadow-sm ${(invoicePrefs?.receiptType || "simple") === "simple"
                  ? "bg-[#1F7A63] text-white"
                  : "border border-primary text-primary bg-white hover:bg-slate-50"
                }`}
            >
              {(invoicePrefs?.receiptType || "simple") === "simple" && (
                <CheckCircle className="text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }} />
              )}
              <span>{t("Simple Receipt")}</span>
            </button>
            <button
              onClick={() => {
                setInvoicePrefs({ ...invoicePrefs, receiptType: "vat" });
                onShowNotificationToast(t("💼 Switched to B2B Full Invoice mode."));
                setTimeout(() => onGoToInvoiceSettings(), 700);
              }}
              className={`py-3 px-4 rounded-xl font-bold text-xs transition-all active:scale-95 flex items-center justify-center gap-2 shadow-sm ${invoicePrefs?.receiptType === "vat"
                  ? "bg-[#1F7A63] text-white"
                  : "border border-primary text-primary bg-white hover:bg-slate-50"
                }`}
            >
              {invoicePrefs?.receiptType === "vat" && (
                <CheckCircle className="text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }} />
              )}
              <span>{t("VAT Invoice (B2B)")}</span>
            </button>
          </div>
        </section>

        {/* Payment Method */}
        <section className="space-y-3">
          <h2 className="text-[13px] font-bold text-[#6e7a74] uppercase tracking-widest">{t("Payment")}</h2>
          <PaymentModeChooser offer={codOffer} mode={payMode} onChange={setPayMode} onlineTotal={totalPrice} money={money}>
            <PaymentMethodPicker
              providers={methods.providers}
              selected={methods.selected}
              onSelect={methods.setSelected}
              loading={methods.loading}
              error={methods.error}
            />
          </PaymentModeChooser>
          <RewardPointsToggle
            offer={loyaltyOffer}
            checked={pointsApplied > 0}
            onChange={setUsePoints}
            money={money}
            disabledReason={payMode === "cod" ? t("Points can be used with online payment only.") : ""}
          />
        </section>

        {/* Special instructions for the kitchen */}
        <section className="space-y-2">
          <h2 className="text-[13px] font-bold text-[#6e7a74] uppercase tracking-widest">{t("Note for the kitchen (optional)")}</h2>
          <textarea
            value={specialInstructions}
            onChange={(e) => setSpecialInstructions(e.target.value.slice(0, 300))}
            rows={3}
            maxLength={300}
            placeholder={t("Allergies, intolerances or other instructions for the kitchen")}
            className="w-full bg-white border-2 border-[#e4e2e1] rounded-xl px-4 py-3 text-[14px] focus:outline-none focus:border-primary resize-none"
          />
          <p className="text-[11px] text-[#6e7a74]">{t("The kitchen must confirm they have read it before preparing your meals.")}</p>
        </section>

        {/* CTA */}
        <div className="pt-2 space-y-4">
          <label className="flex items-start gap-3 text-[13px] text-[#3e4945] cursor-pointer">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="mt-0.5 w-5 h-5 accent-[#1F7A63] shrink-0"
            />
            <span>
              {t("I have read and accept the Terms of Sale")}{" "}
              <button type="button" onClick={() => setShowTerms(true)} className="text-primary font-bold underline">{t("Read")}</button>
            </span>
          </label>
          <button
            onClick={handlePayment}
            disabled={paying || !termsAccepted || !plan.vendorId || (payMode === "online" && (methods.loading || !methods.providers.length)) || !quote || quoting || Boolean(quoteError)}
            className="w-full bg-[#1F7A63] disabled:opacity-60 hover:bg-[#155a49] text-white py-4 rounded-2xl font-extrabold text-[15px] shadow-lg active:scale-[0.98] transition-all flex items-center justify-center gap-2"
          >
            {paying ? (
              <>
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                {t("Processing...")}
              </>
            ) : payMode === "cod" ? (
              <>
                <Banknote className="text-[20px]" />
                {t("Subscribe · pay at the door")}
              </>
            ) : (
              <>
                <Lock className="text-[20px]" />
                {t("Pay {{totalPrice}} & Subscribe", { totalPrice: money(payNow) })}
              </>
            )}
          </button>
          <p className="text-center text-[11px] text-[#6e7a74] leading-relaxed px-4">
            {payMode === "cod"
              ? t("By subscribing, you agree to our Terms of Service. Nothing is charged now: you pay the driver in cash for each delivery, and the plan renews each period until you cancel.")
              : t("🔒 Secure payment · By subscribing, you agree to our Terms of Service and auto-renewal policy.")}
          </p>
        </div>
      </main>

      {showTerms && (
        <div className="fixed inset-0 z-[300] flex items-end md:items-center justify-center bg-black/50" onClick={() => setShowTerms(false)} role="dialog" aria-modal="true">
          <div className="w-full md:max-w-xl max-h-[85vh] flex flex-col bg-white rounded-t-3xl md:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 h-14 border-b border-[#f0eded] shrink-0">
              <h2 className="text-[15px] font-bold text-primary truncate">{termsDoc?.title || t("Terms of Sale")}</h2>
              <button type="button" onClick={() => setShowTerms(false)} className="text-[13px] font-bold text-primary px-2 py-1">{t("Close")}</button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 text-[13px] text-[#3e4945]">
              {termsDoc?.body
                ? <div className="prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: termsDoc.body }} />
                : <p>{t("The Terms of Sale are not available right now. Please try again later.")}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
