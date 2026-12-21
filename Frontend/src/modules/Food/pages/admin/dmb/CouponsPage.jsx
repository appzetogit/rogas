import { useEffect, useMemo, useState } from "react";
import { Plus, Pencil, Trash2, Copy } from "lucide-react";
import { dmbExtraAdminAPI } from "@food/api";
import { platformCurrency } from "@/shared/payments/money";
import { confirmDialog } from "@/shared/components/confirmDialog";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, useAction, money, fmtDate } from "./ui";

/**
 * DailyMealBox coupons: the codes customers and offices enter at checkout (subscriptions, single meals, pantry orders,
 * office plans). The discount only ever reduces the meals/items, never delivery fees or VAT, and is capped by the
 * platform ceiling (ACM-19, "maxDiscountPct").
 */

const EMPTY = {
  code: "", description: "", type: "percent", value: "", currency: "", maxDiscountAmount: "", minOrderAmount: "",
  audience: "both", cityIds: [], validFrom: "", validUntil: "", usageLimit: "", perUserLimit: 1,
  firstOrderOnly: false, isPublic: true, isActive: true,
};

const toInputDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");

const statusOf = (c) => {
  const now = Date.now();
  if (!c.isActive) return { tone: "gray", label: "Paused" };
  if (c.validUntil && new Date(c.validUntil).getTime() < now) return { tone: "red", label: "Expired" };
  if (c.validFrom && new Date(c.validFrom).getTime() > now) return { tone: "blue", label: "Scheduled" };
  if (c.usageLimit && (c.stats?.uses || 0) >= c.usageLimit) return { tone: "amber", label: "Used up" };
  return { tone: "green", label: "Active" };
};

const describe = (c) => {
  const off = c.type === "percent" ? `${c.value}% off` : `${money(c.value, c.currency || platformCurrency())} off`;
  const parts = [off];
  if (c.type === "percent" && c.maxDiscountAmount) parts.push(`max ${money(c.maxDiscountAmount)}`);
  if (c.minOrderAmount > 0) parts.push(`min order ${money(c.minOrderAmount, c.currency || platformCurrency())}`);
  return parts.join(" · ");
};

function CouponForm({ initial, maxPct, cities, onCancel, onSaved }) {
  const [f, setF] = useState(initial);
  const { busy, run } = useAction();
  const isNew = !initial._id;
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? (e.target.type === "checkbox" ? e.target.checked : e.target.value) : e }));

  // Live example so the admin sees what the coupon does on a typical order before saving.
  const example = useMemo(() => {
    const base = Math.max(Number(f.minOrderAmount) || 0, 100);
    const v = Number(f.value) || 0;
    let d = f.type === "percent" ? (base * v) / 100 : v;
    if (f.type === "percent" && Number(f.maxDiscountAmount) > 0) d = Math.min(d, Number(f.maxDiscountAmount));
    d = Math.min(d, base, (base * maxPct) / 100);
    return { base, discount: Math.round(d * 100) / 100 };
  }, [f, maxPct]);

  const save = () => run("save", async () => {
    const body = {
      ...f,
      value: Number(f.value),
      maxDiscountAmount: f.type === "percent" && f.maxDiscountAmount !== "" ? Number(f.maxDiscountAmount) : null,
      minOrderAmount: Number(f.minOrderAmount) || 0,
      usageLimit: f.usageLimit === "" ? null : Number(f.usageLimit),
      perUserLimit: Number(f.perUserLimit) || 1,
      validFrom: f.validFrom || null,
      validUntil: f.validUntil ? `${f.validUntil}T23:59:59` : null,
      currency: f.type === "fixed" ? (f.currency || platformCurrency()) : null,
    };
    if (isNew) await dmbExtraAdminAPI.createCoupon(body);
    else await dmbExtraAdminAPI.updateCoupon(initial._id, body);
    onSaved();
  }, isNew ? "Coupon created" : "Coupon saved");

  return (
    <Card title={isNew ? "New coupon" : `Edit ${initial.code}`} subtitle="The discount applies to meals and pantry items only, never to delivery fees or VAT.">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Field label="Code" hint={isNew ? "3–30 letters, digits, - or _. Customers type this at checkout." : "The code cannot be changed after creation."}>
          <input className={inputCls} value={f.code} disabled={!isNew} onChange={(e) => setF((p) => ({ ...p, code: e.target.value.toUpperCase().replace(/\s+/g, "") }))} placeholder="WELCOME10" />
        </Field>
        <Field label="Discount type">
          <select className={inputCls} value={f.type} onChange={set("type")}>
            <option value="percent">Percent of the order</option>
            <option value="fixed">Fixed amount</option>
          </select>
        </Field>
        <Field label={f.type === "percent" ? "Percent off" : "Amount off"} hint={f.type === "percent" ? `At most ${maxPct}% (platform ceiling).` : null}>
          <input className={inputCls} type="number" min="0" step="0.01" value={f.value} onChange={set("value")} />
        </Field>
        {f.type === "percent" ? (
          <Field label="Maximum discount (optional)" hint="Caps a percent coupon on big orders.">
            <input className={inputCls} type="number" min="0" step="0.01" value={f.maxDiscountAmount ?? ""} onChange={set("maxDiscountAmount")} />
          </Field>
        ) : (
          <Field label="Currency" hint="A fixed amount only applies to orders in this currency.">
            <input className={inputCls} value={f.currency || platformCurrency()} onChange={(e) => setF((p) => ({ ...p, currency: e.target.value.toUpperCase() }))} maxLength={3} />
          </Field>
        )}
        <Field label="Minimum order (meals/items)">
          <input className={inputCls} type="number" min="0" step="0.01" value={f.minOrderAmount} onChange={set("minOrderAmount")} />
        </Field>
        <Field label="Who can use it">
          <select className={inputCls} value={f.audience} onChange={set("audience")}>
            <option value="both">Customers and offices</option>
            <option value="customer">Customers only</option>
            <option value="office">Offices (company orders) only</option>
          </select>
        </Field>
        <Field label="Valid from (optional)">
          <input className={inputCls} type="date" value={toInputDate(f.validFrom)} onChange={set("validFrom")} />
        </Field>
        <Field label="Valid until (optional)">
          <input className={inputCls} type="date" value={toInputDate(f.validUntil)} onChange={set("validUntil")} />
        </Field>
        <Field label="Total uses (optional)" hint="Empty = unlimited.">
          <input className={inputCls} type="number" min="1" value={f.usageLimit ?? ""} onChange={set("usageLimit")} />
        </Field>
        <Field label="Uses per customer">
          <input className={inputCls} type="number" min="1" value={f.perUserLimit} onChange={set("perUserLimit")} />
        </Field>
        <Field label="Cities" hint="None selected = every city.">
          <select multiple className={`${inputCls} h-24`} value={f.cityIds.map(String)} onChange={(e) => setF((p) => ({ ...p, cityIds: [...e.target.selectedOptions].map((o) => o.value) }))}>
            {cities.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Description (shown to customers)">
          <input className={inputCls} value={f.description} maxLength={200} onChange={set("description")} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-5 mt-4 text-sm text-slate-700">
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.firstOrderOnly} onChange={set("firstOrderOnly")} /> First order only</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.isPublic} onChange={set("isPublic")} /> Show under "Available coupons" at checkout</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.isActive} onChange={set("isActive")} /> Active</label>
      </div>
      {Number(f.value) > 0 && (
        <p className="mt-4 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
          Example: on meals worth {money(example.base, f.type === "fixed" ? f.currency || platformCurrency() : platformCurrency())} the customer saves{" "}
          <b>{money(example.discount, f.type === "fixed" ? f.currency || platformCurrency() : platformCurrency())}</b>. Delivery fees and VAT are not discounted.
        </p>
      )}
      <div className="flex justify-end gap-2 mt-4">
        <Btn variant="outline" onClick={onCancel}>Cancel</Btn>
        <Btn busy={busy === "save"} disabled={!f.code || !(Number(f.value) > 0)} onClick={save}>{isNew ? "Create coupon" : "Save changes"}</Btn>
      </div>
    </Card>
  );
}

export default function CouponsPage() {
  const { data, error, reload } = useLoad(() => dmbExtraAdminAPI.coupons());
  const [editing, setEditing] = useState(null);
  const [cities, setCities] = useState([]);
  const [query, setQuery] = useState("");
  const { busy, run } = useAction();
  useEffect(() => {
    dmbExtraAdminAPI.cities().then((r) => setCities(r?.data?.data?.cities || [])).catch(() => {});
  }, []);

  const coupons = data?.coupons || null;
  const maxPct = data?.maxDiscountPct ?? 50;
  const rows = coupons && coupons.filter((c) => !query || `${c.code} ${c.description}`.toLowerCase().includes(query.toLowerCase()));
  const cityName = (id) => cities.find((c) => String(c._id) === String(id))?.name || "—";

  const remove = async (c) => {
    const used = (c.stats?.uses || 0) > 0;
    if (!(await confirmDialog({ title: `Delete ${c.code}?`, message: used ? "This coupon was used, so it is paused and kept for the records instead of deleted." : "The code stops working at once.", confirmLabel: used ? "Pause coupon" : "Delete coupon", danger: true }))) return;
    return removeNow(c);
  };
  const removeNow = (c) => run(`del-${c._id}`, async () => {
    const res = await dmbExtraAdminAPI.deleteCoupon(c._id);
    reload();
    return res;
  }, (c.stats?.uses || 0) > 0 ? "Coupon paused (it was used, so it is kept for the record)" : "Coupon deleted");

  return (
    <Page
      title="Coupons"
      subtitle={`Codes customers and offices enter at checkout. Discounts apply to meals and pantry items only and never exceed ${maxPct}% of an order (platform ceiling, Admin Controls ACM-19).`}
      actions={!editing && <Btn onClick={() => setEditing({ ...EMPTY })}><Plus className="w-4 h-4" /> New coupon</Btn>}
    >
      <ErrorBox error={error} />
      {editing && (
        <CouponForm initial={editing} maxPct={maxPct} cities={cities} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
      )}
      <Card
        title="All coupons"
        actions={<input className={`${inputCls} w-56`} placeholder="Search code" value={query} onChange={(e) => setQuery(e.target.value)} />}
      >
        <Table
          rows={rows}
          empty="No coupons yet. Create one with “New coupon”."
          columns={[
            { label: "Code", render: (c) => (
              <div>
                <div className="font-mono font-bold text-slate-900 flex items-center gap-1.5">
                  {c.code}
                  <button type="button" title="Copy" onClick={() => navigator.clipboard?.writeText(c.code)} className="text-slate-400 hover:text-slate-600"><Copy className="w-3.5 h-3.5" /></button>
                </div>
                {c.description && <div className="text-xs text-slate-500 max-w-[220px] truncate">{c.description}</div>}
              </div>
            ) },
            { label: "Discount", render: (c) => <span className="text-slate-800">{describe(c)}</span> },
            { label: "For", render: (c) => (
              <div className="text-xs text-slate-600">
                <div>{c.audience === "both" ? "Customers & offices" : c.audience === "office" ? "Offices" : "Customers"}{c.firstOrderOnly ? " · first order" : ""}</div>
                <div>{c.cityIds?.length ? c.cityIds.map(cityName).join(", ") : "All cities"}</div>
              </div>
            ) },
            { label: "Valid", render: (c) => <span className="text-xs text-slate-600 whitespace-nowrap">{c.validFrom ? fmtDate(c.validFrom) : "Now"} – {c.validUntil ? fmtDate(c.validUntil) : "no end"}</span> },
            { label: "Used", right: true, render: (c) => (
              <div className="text-xs text-right whitespace-nowrap">
                <div className="font-semibold text-slate-800">{c.stats?.uses || 0}{c.usageLimit ? ` / ${c.usageLimit}` : ""}</div>
                {(c.stats?.discounts || []).map((d) => <div key={d.currency} className="text-slate-500">−{money(d.amount, d.currency || platformCurrency())}</div>)}
              </div>
            ) },
            { label: "Status", render: (c) => { const s = statusOf(c); return <Badge tone={s.tone}>{s.label}</Badge>; } },
            { label: "", right: true, render: (c) => (
              <div className="flex justify-end gap-1">
                <Btn size="sm" variant="ghost" title="Edit" onClick={() => setEditing({ ...EMPTY, ...c, maxDiscountAmount: c.maxDiscountAmount ?? "", usageLimit: c.usageLimit ?? "", cityIds: (c.cityIds || []).map(String) })}><Pencil className="w-4 h-4" /></Btn>
                <Btn size="sm" variant="ghost" title="Delete" busy={busy === `del-${c._id}`} onClick={() => remove(c)}><Trash2 className="w-4 h-4 text-red-600" /></Btn>
              </div>
            ) },
          ]}
        />
      </Card>
    </Page>
  );
}
