import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { dmbExtraCustomerAPI } from "@food/api";
import { tKey, getCurrentLanguage } from "@/shared/i18n";

/**
 * Reward points at checkout. The server decides how many points an order can take (min points, max share of the
 * total, a minimum left to pay online) and charges the provider the rest; this only shows the offer and the choice.
 */

/** What the customer could spend on `total` (null while unknown). The subscription quote carries its own offer. */
export function useLoyaltyOffer(total, { enabled = true } = {}) {
  const [offer, setOffer] = useState(null);
  useEffect(() => {
    if (!enabled || !(Number(total) > 0) || !localStorage.getItem("user_accessToken")) {
      setOffer(null);
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(() => {
      dmbExtraCustomerAPI.loyaltyOffer(Number(total))
        .then((res) => { if (alive) setOffer(res.data?.offer || null); })
        .catch(() => { if (alive) setOffer(null); });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [total, enabled]);
  return offer;
}

const HISTORY_LABELS = {
  earn: tKey("Meal delivered"),
  redeem: tKey("Used at checkout"),
  release: tKey("Returned (payment not completed)"),
  recharge: tKey("Used at checkout"),
  adjust: tKey("Adjusted by support"),
};
// One-time rewards (ACM-190 milestones), by the source kind of an "earn" row.
const MILESTONE_LABELS = {
  welcome: tKey("Welcome bonus"),
  profile_complete: tKey("Profile completed"),
  first_subscription: tKey("First subscription"),
};

/** Home screen card: balance, progress to the first redemption, and the real points history. */
export function RewardPointsCard({ fallbackBalance = 0, money }) {
  const { t } = useTranslation("customer");
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!localStorage.getItem("user_accessToken")) return undefined;
    let alive = true;
    dmbExtraCustomerAPI.loyalty({ limit: 20 })
      .then((res) => { if (alive) setData(res.data || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const settings = data?.settings;
  if (settings && !settings.enabled) return null;
  const balance = data ? data.balance : fallbackBalance;
  const min = settings?.minRedeemPoints || 100;
  const pct = Math.min((balance / min) * 100, 100);
  const worth = settings ? Math.round(balance * settings.pointValue * 100) / 100 : 0;
  const fmtDate = (d) => new Date(d).toLocaleDateString(getCurrentLanguage(), { day: "numeric", month: "short" });

  return (
    <section className="bg-white rounded-3xl p-5 sm:p-6 shadow-sm border border-slate-100 space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex items-center gap-2.5">
          <span className="text-2xl p-2 rounded-2xl bg-amber-50">⭐</span>
          <div>
            <span className="text-base sm:text-lg font-black text-slate-900">{t("{{points}} Reward Points", { points: balance.toLocaleString() })}</span>
            {settings?.pointsPerDelivery > 0 && (
              <p className="text-xs text-slate-400 font-medium">{t("Earn {{points}} points on every meal delivery", { points: settings.pointsPerDelivery })}</p>
            )}
          </div>
        </div>
        <button onClick={() => setOpen((v) => !v)} className="text-[#1F7A63] hover:underline font-extrabold text-xs cursor-pointer">
          {open ? t("Close") : t("History")}
        </button>
      </div>

      {/* One-time rewards: what the customer already got and what is still to earn */}
      {(data?.milestones || []).length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {data.milestones.map((m) => (
            <div key={m.kind} className={`flex items-center justify-between gap-2 rounded-2xl px-3 py-2 border text-[12px] font-bold ${m.done ? "bg-emerald-50 border-emerald-100 text-emerald-800" : "bg-slate-50 border-slate-100 text-slate-600"}`}>
              <span className="flex items-center gap-1.5 min-w-0">
                <span>{m.done ? "✓" : "○"}</span>
                <span className="truncate">{t(MILESTONE_LABELS[m.kind] || m.label)}</span>
              </span>
              {m.points > 0 && <span className="shrink-0">+{m.points} {t("pts")}</span>}
            </div>
          ))}
        </div>
      )}

      {open ? (
        <div className="bg-slate-50 p-4 rounded-2xl space-y-2 text-xs font-semibold border border-slate-100 max-h-72 overflow-y-auto">
          {(data?.history || []).length === 0 ? (
            <p className="text-slate-500 font-medium">{t("No points yet. You earn points every time a meal is delivered.")}</p>
          ) : (
            data.history.map((h) => (
              <div key={h._id} className="flex justify-between gap-3">
                <span className="min-w-0">
                  <span className="text-slate-800">{t((h.type === "earn" && MILESTONE_LABELS[h.source?.kind]) || HISTORY_LABELS[h.type] || h.type)}</span>
                  <span className="block text-[10px] text-slate-400 font-medium truncate">
                    {fmtDate(h.createdAt)}
                    {h.type === "adjust" && h.note ? ` · ${h.note}` : ""}
                    {h.type === "redeem" && h.amount ? ` · −${money ? money(h.amount) : h.amount}` : ""}
                  </span>
                </span>
                <span className={`font-black shrink-0 ${h.points >= 0 ? "text-emerald-700" : "text-slate-600"}`}>
                  {h.points >= 0 ? `+${h.points}` : h.points} {t("pts")}
                </span>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
            <div className="bg-gradient-to-r from-emerald-500 to-[#1F7A63] h-full rounded-full transition-all duration-1000 ease-out" style={{ width: `${pct}%` }} />
          </div>
          <div className="flex justify-between items-center gap-2 text-[11px] text-slate-500 font-medium">
            {balance >= min ? (
              <>
                <span>{t("Worth {{amount}}", { amount: money ? money(worth) : worth })}</span>
                <span className="text-[#1F7A63] font-bold text-right">{t("Use them for a discount at checkout")}</span>
              </>
            ) : (
              <>
                <span>{balance} / {min} {t("pts")}</span>
                <span className="text-[#1F7A63] font-bold text-right">{t("{{n}} more points to use them at checkout", { n: min - balance })}</span>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** "Use 1,250 points (−12.50)" switch, or why points cannot be used on this order. */
export function RewardPointsToggle({ offer, checked, onChange, money, disabledReason = "" }) {
  const { t } = useTranslation("customer");
  if (!offer || !offer.enabled || !(offer.balance > 0)) return null;

  if (disabledReason || !offer.available) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-[#e4e2e1] bg-white px-4 py-3">
        <span className="text-xl">⭐</span>
        <div className="text-[12px] text-[#6e7a74] leading-snug">
          <p className="font-bold text-[#1b1c1c] text-[13px]">{t("{{points}} reward points", { points: offer.balance.toLocaleString() })}</p>
          <p>
            {disabledReason || (offer.balance < offer.minRedeemPoints
              ? t("Collect {{min}} points to use them at checkout.", { min: offer.minRedeemPoints })
              : t("Points can't be used on this order."))}
          </p>
        </div>
      </div>
    );
  }

  return (
    <label className={`flex items-center gap-3 rounded-2xl border-2 px-4 py-3 cursor-pointer transition-colors ${checked ? "border-primary bg-primary/5" : "border-[#e4e2e1] bg-white"}`}>
      <span className="text-xl">⭐</span>
      <div className="flex-1 min-w-0 text-[12px] text-[#6e7a74] leading-snug">
        <p className="font-bold text-[#1b1c1c] text-[13px]">
          {t("Use {{points}} points (−{{amount}})", { points: offer.maxPoints.toLocaleString(), amount: money(offer.maxAmount) })}
        </p>
        <p>{t("You have {{points}} points. Points can pay up to {{pct}}% of an order.", { points: offer.balance.toLocaleString(), pct: offer.maxRedeemPct })}</p>
      </div>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-5 h-5 accent-[#1F7A63] shrink-0" />
    </label>
  );
}
