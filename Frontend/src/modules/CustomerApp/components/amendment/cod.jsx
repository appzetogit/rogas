import { useTranslation } from "react-i18next";
import { Banknote, CreditCard } from "lucide-react";

/**
 * Cash on delivery ("Pay per delivery", PRD §8.6). `offer` is the server's quote.cashOnDelivery: whether the customer may
 * choose it, and the exact amount the driver collects for each delivery (the first one includes the one-time platform
 * fee). The app never computes these amounts itself.
 */

/** Why a visible cash option is disabled, in the customer's language. */
export function useCodReason() {
  const { t } = useTranslation("customer");
  return (offer, money) => {
    if (!offer || offer.available) return "";
    if (offer.code === "PHONE_NOT_VERIFIED") return t("Verify your phone number to pay in cash at the door.");
    if (offer.code === "UNPAID_DEBT") return t("You have an unpaid cash delivery. Please contact Customer Service.");
    if (offer.code === "COD_OVER_MAX") {
      return t("Cash payment is limited to {{max}} per delivery. This plan costs up to {{amount}} per delivery.", {
        max: money(offer.maxAmountPerDelivery), amount: money(offer.highestAmount),
      });
    }
    return t("Cash on delivery is not available for this plan.");
  };
}

/**
 * "How do you want to pay?" — online now, or in cash at the door per delivery. Renders nothing for the cash choice
 * while the offer is hidden (switched off, annual plan, blocked account), so the screen looks exactly as before.
 * `children` is rendered under the online choice while it is selected (the payment provider picker).
 */
export function PaymentModeChooser({ offer, mode, onChange, onlineTotal, money, children }) {
  const { t } = useTranslation("customer");
  const reason = useCodReason()(offer, money);
  const showCod = Boolean(offer?.visible);
  const card = (active, disabled) =>
    `w-full flex items-start gap-3 rounded-2xl border bg-white p-4 text-left shadow-sm transition ${
      active ? "border-primary ring-1 ring-primary/40" : "border-[#e4e2e1]/60"
    } ${disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`;
  const dot = (active) => (
    <span aria-hidden="true" className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border ${active ? "border-primary" : "border-gray-300"}`}>
      {active && <span className="h-2.5 w-2.5 rounded-full bg-primary" />}
    </span>
  );

  if (!showCod) return children || null;
  const firstDiffers = offer.firstAmount !== offer.typicalAmount;
  return (
    <div className="space-y-2" role="radiogroup" aria-label={t("How do you want to pay?")}>
      <button type="button" role="radio" aria-checked={mode === "online"} onClick={() => onChange("online")} className={card(mode === "online", false)}>
        {dot(mode === "online")}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-[14px] font-bold text-[#1b1c1c]"><CreditCard className="w-4 h-4 text-primary" />{t("Pay online now")}</span>
          <span className="block text-[12px] text-[#6e7a74]">{t("The whole period, {{amount}}, paid today.", { amount: money(onlineTotal) })}</span>
        </span>
      </button>
      {mode === "online" && children}
      <button
        type="button"
        role="radio"
        aria-checked={mode === "cod"}
        aria-disabled={!offer.available}
        onClick={() => offer.available && onChange("cod")}
        className={card(mode === "cod", !offer.available)}
      >
        {dot(mode === "cod")}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-[14px] font-bold text-[#1b1c1c]"><Banknote className="w-4 h-4 text-amber-600" />{t("Pay per delivery in cash")}</span>
          <span className="block text-[12px] text-[#6e7a74]">
            {t("Pay at the door for each delivery. Amount per delivery: {{amount}}.", { amount: money(offer.typicalAmount) })}
          </span>
          {firstDiffers && (
            <span className="block text-[12px] text-[#6e7a74]">
              {offer.platformFee > 0
                ? t("First delivery: {{amount}} (includes the one-time platform fee of {{fee}}).", { amount: money(offer.firstAmount), fee: money(offer.platformFee) })
                : t("First delivery: {{amount}}.", { amount: money(offer.firstAmount) })}
            </span>
          )}
          {reason && <span className="block text-[12px] font-semibold text-amber-700 mt-1">{reason}</span>}
        </span>
      </button>
    </div>
  );
}

/** Each cash delivery with its amount (checkout, cash mode): what the customer will hand over and when. */
export function CodScheduleSummary({ offer, money, onlineTotal, fmtDate, slotName }) {
  const { t } = useTranslation("customer");
  if (!offer?.available) return null;
  const rounded = Math.abs((onlineTotal ?? offer.total) - offer.total) >= 0.01;
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-2 text-[13px]">
      <p className="font-bold text-amber-900">{t("You pay the driver in cash at each delivery")}</p>
      <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
        {offer.deliveries.map((d) => (
          <div key={`${d.date}|${d.slot}`} className="flex justify-between text-amber-900">
            <span>{fmtDate(d.date)}{slotName ? ` · ${slotName(d.slot)}` : ""}</span>
            <span className="font-bold">{money(d.amount)}</span>
          </div>
        ))}
      </div>
      <div className="border-t border-amber-200 pt-2 flex justify-between text-amber-900">
        <span>{t("Deliveries: {{n}}", { n: offer.deliveryCount })}</span>
      </div>
      <div className="flex justify-between font-extrabold text-amber-900">
        <span>{t("Total over the period")}</span>
        <span>{money(offer.total)}</span>
      </div>
      {rounded && <p className="text-[11px] text-amber-800">{t("Each delivery is rounded to the cent, so the total differs slightly from the online price.")}</p>}
      <p className="text-[11px] text-amber-800">{t("Nothing is charged now. Please have the exact amount ready; you get a receipt for every delivery.")}</p>
    </div>
  );
}

/** On a delivery card: "Pay at door: X" while the cash is due, "Paid in cash: X" once the driver collected it. */
export function PayAtDoorBadge({ order, money, className = "" }) {
  const { t } = useTranslation("customer");
  const p = order?.payment;
  if (p?.mode !== "cod" || !(p.amountDue > 0) || ["skipped", "failed"].includes(order.status)) return null;
  const opts = p.currency ? { currency: p.currency } : undefined;
  return p.collected ? (
    <p className={`inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-bold text-emerald-800 ${className}`}>
      💵 {t("Paid in cash: {{amount}}", { amount: money(p.amountDue, opts) })}
    </p>
  ) : (
    <p className={`inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-[12px] font-bold text-amber-900 ${className}`}>
      💵 {t("Pay at door: {{amount}}", { amount: money(p.amountDue, opts) })}
    </p>
  );
}
