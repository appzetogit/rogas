import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Banknote } from "lucide-react";
import { dmbCustomerAPI } from "@food/api";
import { getCurrentLanguage } from "@/shared/i18n";
import useMoney from "../../../../shared/payments/money";
import usePaymentMethods from "../../../../shared/payments/usePaymentMethods";
import PaymentMethodPicker from "../../../../shared/payments/PaymentMethodPicker";
import { continueHostedPayment, paymentRequestExtras } from "../../../../shared/payments/api";

/**
 * Subscription screen, cash-on-delivery plan: hold / grace notices, "Switch to online payment" (pays the rest of the period
 * from the first delivery that is not yet being prepared — the server computes it) and the cash receipt of every delivered meal.
 */
export function CodSubscriptionPanel({ subscription: sub, onShowToast }) {
  const { t } = useTranslation("customer");
  const { money } = useMoney({ zoneId: sub.zoneId });
  const [plan, setPlan] = useState(null);
  const methods = usePaymentMethods({ zoneId: sub.zoneId, enabled: Boolean(plan) });
  const [planError, setPlanError] = useState("");
  const [busy, setBusy] = useState("");
  const [receipts, setReceipts] = useState(null);
  const fmt = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString(getCurrentLanguage(), { day: "numeric", month: "short", year: "numeric" }) : "");
  const canSwitch = ["active", "paused", "payment_hold"].includes(sub.status) && !sub.cancelRequestedAt;
  const opts = { currency: sub.pricing?.currency };

  const openSwitch = async () => {
    setBusy("preview");
    setPlanError("");
    try {
      const res = await dmbCustomerAPI.codSwitchPreview(sub._id);
      setPlan(res.data?.plan || null);
    } catch (err) {
      setPlanError(err?.response?.data?.message || t("Could not calculate the price"));
    } finally {
      setBusy("");
    }
  };

  const pay = async () => {
    if (!plan) return;
    setBusy("pay");
    try {
      const res = await dmbCustomerAPI.codSwitchToOnline(sub._id, {
        expectedAmount: plan.amount,
        ...paymentRequestExtras({ provider: methods.selected, zoneId: sub.zoneId, returnPath: "/user/subscription", cancelPath: "/user/subscription" }),
      });
      const { redirected } = await continueHostedPayment(res.data?.payment, { panel: "user" });
      if (!redirected) onShowToast?.(t("This payment method is not available. Please choose another one."));
    } catch (err) {
      if (err?.response?.data?.code === "PRICE_CHANGED") {
        setPlan(err.response.data.details?.plan || null);
        onShowToast?.(t("The price has changed. Please review the new total and pay again."));
      } else {
        onShowToast?.(err?.response?.data?.message || t("Failed to initiate payment"));
      }
    } finally {
      setBusy("");
    }
  };

  const loadReceipts = async () => {
    setBusy("receipts");
    try {
      const res = await dmbCustomerAPI.codReceipts(sub._id);
      setReceipts(res.data?.receipts || []);
    } catch (err) {
      onShowToast?.(err?.response?.data?.message || t("Could not load receipts"));
    } finally {
      setBusy("");
    }
  };

  const download = async (r) => {
    setBusy(r._id);
    try {
      const res = await dmbCustomerAPI.downloadCodReceipt(r._id);
      const url = URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${r.receiptNumber}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      onShowToast?.(t("Could not download the receipt"));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="w-full space-y-3">
      <div className="flex items-center gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[12px] font-bold text-amber-900">
        <Banknote className="w-4 h-4" /> {t("Pay per delivery in cash")}
      </div>
      {sub.status === "payment_hold" && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-[12px] text-red-800 space-y-1">
          <p className="font-bold">{t("Your meals are on hold")}</p>
          <p>{sub.paymentHold?.reason === "cod_blocked"
            ? t("Cash on delivery is no longer available on your account. Pay online to keep receiving your meals.")
            : t("Cash on delivery has ended in your area. Pay online to keep receiving your meals.")}</p>
        </div>
      )}
      {sub.status !== "payment_hold" && sub.paymentHold?.graceUntil && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-[12px] text-amber-900">
          {t("Cash on delivery is ending in your area. Switch to online payment by {{date}} to keep your meals coming.", { date: fmt(sub.paymentHold.graceUntil) })}
        </div>
      )}

      {canSwitch && !plan && (
        <button type="button" onClick={openSwitch} disabled={busy === "preview"} className="w-full py-2.5 rounded-xl border border-primary text-primary text-xs font-bold disabled:opacity-60">
          {busy === "preview" ? t("Loading...") : t("Switch to online payment")}
        </button>
      )}
      {planError && <p className="text-[12px] text-red-700">{planError}</p>}
      {plan && (
        <div className="rounded-2xl border border-primary/30 bg-[#1F7A63]/5 p-4 space-y-2 text-[13px]">
          <p className="font-bold text-[#1b1c1c]">{t("Pay online for the rest of this period")}</p>
          <p className="text-[#3e4945]">{t("Deliveries from {{from}} to {{to}}: {{n}}", { from: fmt(plan.boundary), to: fmt(plan.lastDate), n: plan.deliveries })}</p>
          {plan.platformFee > 0 && <p className="text-[#3e4945]">{t("Includes the one-time platform fee of {{fee}}.", { fee: money(plan.platformFee, opts) })}</p>}
          {plan.cashStill?.length > 0 && (
            <div className="text-[12px] text-amber-800">
              <p className="font-semibold">{t("Already being prepared — still paid in cash at the door:")}</p>
              {plan.cashStill.map((c) => <p key={`${c.date}|${c.slot}`}>{fmt(c.date)}: {money(c.amount, opts)}</p>)}
            </div>
          )}
          <div className="flex justify-between font-extrabold text-[15px] border-t border-primary/20 pt-2">
            <span>{t("To pay now")}</span>
            <span className="text-primary">{money(plan.amount, opts)}</span>
          </div>
          <PaymentMethodPicker providers={methods.providers} selected={methods.selected} onSelect={methods.setSelected} loading={methods.loading} error={methods.error} />
          <div className="flex gap-2">
            <button type="button" onClick={() => setPlan(null)} className="flex-1 py-2.5 rounded-xl border border-[#bec9c3] text-xs font-bold">{t("Cancel")}</button>
            <button type="button" onClick={pay} disabled={busy === "pay" || methods.loading || !methods.providers.length} className="flex-1 py-2.5 rounded-xl bg-primary text-white text-xs font-bold disabled:opacity-60">
              {busy === "pay" ? t("Processing...") : t("Pay {{amount}}", { amount: money(plan.amount, opts) })}
            </button>
          </div>
        </div>
      )}

      {receipts === null ? (
        <button type="button" onClick={loadReceipts} disabled={busy === "receipts"} className="w-full py-2.5 rounded-xl border border-[#bec9c3] bg-white text-xs font-bold disabled:opacity-60">
          {busy === "receipts" ? t("Loading...") : t("Cash receipts")}
        </button>
      ) : (
        <div className="rounded-xl border border-[#e4e2e1] bg-white p-3 space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#6e7a74]">{t("Cash receipts")}</p>
          {receipts.length === 0 && <p className="text-[12px] text-[#6e7a74]">{t("You get a receipt for every delivery you pay in cash. None yet.")}</p>}
          {receipts.map((r) => (
            <div key={r._id} className="flex items-center justify-between gap-2 text-[12px]">
              <span>{fmt(r.date)} · {money(r.amount, { currency: r.currency })}</span>
              <button type="button" onClick={() => download(r)} disabled={busy === r._id} className="text-primary font-bold">
                {busy === r._id ? t("Generating...") : t("Download")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
