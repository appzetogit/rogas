import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Tag, X } from "lucide-react";
import { dmbExtraCustomerAPI } from "@food/api";

/**
 * Coupon field for every checkout (subscription, single meal, pantry). The server prices the code: `result` is what it
 * answered ({ valid, code, discount, message }), so the saving shown is always the one charged. The discount comes off the
 * meals/items only, never delivery fees or VAT.
 */
export function CouponBox({ zoneId, code, result, busy, onApply, onRemove, money }) {
  const { t } = useTranslation("customer");
  const [input, setInput] = useState(code || "");
  const [available, setAvailable] = useState([]);

  useEffect(() => setInput(code || ""), [code]);
  useEffect(() => {
    let alive = true;
    dmbExtraCustomerAPI.availableCoupons(zoneId)
      .then((res) => alive && setAvailable(res.data?.coupons || []))
      .catch(() => alive && setAvailable([]));
    return () => { alive = false; };
  }, [zoneId]);

  const offLabel = (c) => (c.type === "percent" ? t("{{value}}% off", { value: c.value }) : t("{{amount}} off", { amount: money(c.value) }));
  const applied = code && result?.valid;

  return (
    <div className="rounded-2xl border border-[#e4e2e1] bg-white p-3 space-y-2">
      <p className="text-[12px] font-extrabold text-[#1b1c1c] flex items-center gap-1.5"><Tag size={14} /> {t("Coupon code")}</p>
      {applied ? (
        <div className="flex items-center justify-between rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2">
          <div>
            <p className="text-[13px] font-extrabold text-emerald-800">{result.code}</p>
            <p className="text-[11px] text-emerald-700">{t("You save {{amount}} on the meals", { amount: money(result.discount || 0) })}</p>
          </div>
          <button type="button" aria-label={t("Remove coupon")} onClick={onRemove} className="p-1.5 rounded-full hover:bg-emerald-100"><X size={16} /></button>
        </div>
      ) : (
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value.toUpperCase().replace(/\s+/g, ""))}
            placeholder={t("Enter code")}
            maxLength={30}
            className="flex-1 min-w-0 border border-[#d9d6d4] rounded-xl px-3 py-2 text-[13px] font-semibold uppercase"
          />
          <button
            type="button"
            disabled={!input || busy}
            onClick={() => onApply(input)}
            className="px-4 rounded-xl bg-primary text-white text-[13px] font-bold disabled:opacity-50"
          >
            {busy ? t("Checking…") : t("Apply")}
          </button>
        </div>
      )}
      {code && result && !result.valid && <p className="text-[12px] font-semibold text-red-600">{result.message || t("This coupon code is not valid")}</p>}
      {!applied && available.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {available.map((c) => (
            <button
              key={c.code}
              type="button"
              onClick={() => onApply(c.code)}
              title={c.description || ""}
              className="px-2.5 py-1 rounded-full border border-dashed border-primary text-primary text-[11px] font-bold"
            >
              {c.code} · {offLabel(c)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
