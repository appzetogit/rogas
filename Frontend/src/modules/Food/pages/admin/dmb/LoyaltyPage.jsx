import { useState } from "react";
import { Link } from "react-router-dom";
import { dmbExtraAdminAPI } from "@food/api";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, useAction, fmtDateTime, money } from "./ui";

/**
 * Reward points: every point movement (earned per delivered meal, spent at checkout, returned when a payment failed,
 * admin corrections) and a form to add or remove points for one customer. The rules (points per delivery, point
 * value, minimum and maximum use) are ACM-190 in Admin controls.
 */
const TYPE = {
  earn: ["Earned", "green"],
  redeem: ["Spent", "blue"],
  release: ["Returned", "gray"],
  recharge: ["Spent again", "violet"],
  adjust: ["Adjusted", "amber"],
};
const STATUS = { held: ["payment open", "amber"], applied: ["paid", "green"], released: ["returned", "gray"] };
const SOURCE = { delivery: "Delivery", subscription: "Subscription", one_time_order: "Single meal", admin: "Admin", welcome: "Welcome bonus", profile_complete: "Profile completed", first_subscription: "First subscription" };

export default function LoyaltyPage() {
  const [filters, setFilters] = useState({ type: "all", search: "", from: "", to: "" });
  const [applied, setApplied] = useState(filters);
  const [page, setPage] = useState(1);
  const list = useLoad(() => dmbExtraAdminAPI.loyaltyTransactions({ ...applied, page, limit: 50 }), [applied, page]);
  const { busy, run } = useAction();
  const [lookup, setLookup] = useState("");
  const [matches, setMatches] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [adjust, setAdjust] = useState({ points: "", note: "" });
  const d = list.data;
  const by = d?.summary?.byType || {};
  const pages = d ? Math.max(1, Math.ceil(d.total / d.limit)) : 1;

  const search = (e) => {
    e?.preventDefault();
    setPage(1);
    setApplied({ ...filters });
  };
  const findCustomers = async (e) => {
    e?.preventDefault();
    if (!lookup.trim()) return;
    await run("lookup", async () => setMatches((await dmbExtraAdminAPI.loyaltyCustomers(lookup.trim())).data.customers || []));
  };
  const submitAdjust = async (e) => {
    e?.preventDefault();
    const res = await run("adjust", () => dmbExtraAdminAPI.loyaltyAdjust({ userId: chosen._id, points: Number(adjust.points), note: adjust.note }), "Points updated");
    if (res) {
      setChosen({ ...chosen, balance: res.data.transaction.balanceAfter });
      setAdjust({ points: "", note: "" });
      list.reload();
    }
  };

  return (
    <Page
      title="Reward points"
      subtitle="Customers earn points for every delivered meal and spend them as a discount at online checkout. Change the rules in Admin controls (ACM-190)."
      actions={<Link to="/admin/food/dmb/controls" className="text-sm font-semibold text-emerald-700 underline">Admin controls</Link>}
    >
      <ErrorBox error={list.error} />
      {d && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Card title="Points customers hold"><p className="text-2xl font-extrabold">{d.summary.outstandingPoints.toLocaleString()}</p><p className="text-xs text-slate-500">{d.summary.customersWithPoints} customers with points</p></Card>
          <Card title="Earned"><p className="text-2xl font-extrabold text-emerald-700">{(by.earn?.points || 0).toLocaleString()}</p><p className="text-xs text-slate-500">{by.earn?.count || 0} deliveries (current filter)</p></Card>
          <Card title="Spent at checkout"><p className="text-2xl font-extrabold">{(-(by.redeem?.points || 0) - (by.release?.points || 0) - (by.recharge?.points || 0)).toLocaleString()}</p><p className="text-xs text-slate-500">{by.redeem?.count || 0} checkouts · {money(by.redeem?.amount || 0)} discount</p></Card>
          <Card title="Admin adjustments"><p className="text-2xl font-extrabold">{(by.adjust?.points || 0).toLocaleString()}</p><p className="text-xs text-slate-500">{by.adjust?.count || 0} changes (net)</p></Card>
        </div>
      )}

      <Card title="Add or remove points" subtitle="For a goodwill gesture or a correction. A reason is required and recorded with your name.">
        <form onSubmit={findCustomers} className="flex gap-2 max-w-xl">
          <input className={inputCls} placeholder="Customer name, phone or email" value={lookup} onChange={(e) => setLookup(e.target.value)} />
          <Btn type="submit" busy={busy === "lookup"}>Find</Btn>
        </form>
        {matches && !chosen && (
          <div className="mt-3 space-y-1">
            {matches.length === 0 && <p className="text-sm text-slate-500">No customer found.</p>}
            {matches.map((c) => (
              <button key={c._id} type="button" onClick={() => setChosen(c)} className="w-full text-left px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-sm flex justify-between">
                <span><span className="font-semibold">{c.name || "—"}</span> <span className="text-slate-500">{c.phone} {c.email}</span></span>
                <span className="font-bold">{c.balance.toLocaleString()} pts</span>
              </button>
            ))}
          </div>
        )}
        {chosen && (
          <form onSubmit={submitAdjust} className="mt-4 grid md:grid-cols-[1fr_140px_2fr_auto] gap-3 items-end">
            <div className="text-sm">
              <p className="font-semibold">{chosen.name || chosen.phone}</p>
              <p className="text-slate-500">Balance: <b>{chosen.balance.toLocaleString()}</b> pts · <button type="button" className="underline" onClick={() => { setChosen(null); setAdjust({ points: "", note: "" }); }}>change</button></p>
            </div>
            <Field label="Points (+/−)"><input className={inputCls} type="number" step="1" placeholder="e.g. 200 or -50" value={adjust.points} onChange={(e) => setAdjust({ ...adjust, points: e.target.value })} /></Field>
            <Field label="Reason"><input className={inputCls} maxLength={300} placeholder="e.g. Apology for a late delivery" value={adjust.note} onChange={(e) => setAdjust({ ...adjust, note: e.target.value })} /></Field>
            <Btn type="submit" busy={busy === "adjust"} disabled={!Number(adjust.points) || !adjust.note.trim()}>Save</Btn>
          </form>
        )}
      </Card>

      <Card title="Point movements">
        <form onSubmit={search} className="grid grid-cols-2 md:grid-cols-[160px_1fr_150px_150px_auto] gap-3 items-end mb-4">
          <Field label="Type">
            <select className={inputCls} value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })}>
              <option value="all">All</option>
              {Object.entries(TYPE).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </Field>
          <Field label="Customer"><input className={inputCls} placeholder="Name, phone or email" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} /></Field>
          <Field label="From"><input className={inputCls} type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></Field>
          <Field label="To"><input className={inputCls} type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></Field>
          <Btn type="submit">Apply</Btn>
        </form>
        <Table
          rows={d?.transactions}
          empty="No point movements yet."
          columns={[
            { label: "When", render: (t) => <span className="whitespace-nowrap">{fmtDateTime(t.createdAt)}</span> },
            { label: "Customer", render: (t) => (t.customer ? <div><p className="font-semibold">{t.customer.name || "—"}</p><p className="text-xs text-slate-500">{t.customer.phone}</p></div> : "—") },
            { label: "Type", render: (t) => <div className="space-x-1"><Badge tone={TYPE[t.type]?.[1]}>{TYPE[t.type]?.[0] || t.type}</Badge>{t.status && <Badge tone={STATUS[t.status]?.[1]}>{STATUS[t.status]?.[0]}</Badge>}</div> },
            { label: "For", render: (t) => <div className="text-xs"><p>{SOURCE[t.source?.kind] || t.source?.kind}{t.source?.label ? ` · ${t.source.label}` : ""}</p>{t.note && <p className="text-slate-500">{t.note}{t.adminEmail ? ` — ${t.adminEmail}` : ""}</p>}</div> },
            { label: "Points", right: true, render: (t) => <span className={`font-bold ${t.points >= 0 ? "text-emerald-700" : ""}`}>{t.points >= 0 ? `+${t.points}` : t.points}</span> },
            { label: "Discount", right: true, render: (t) => (t.type === "redeem" && t.amount ? money(t.amount, t.currency || undefined) : "—") },
            { label: "Balance after", right: true, render: (t) => (t.balanceAfter ?? "—") },
          ]}
        />
        {pages > 1 && (
          <div className="flex justify-end items-center gap-2 mt-4 text-sm">
            <Btn size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Btn>
            <span>Page {page} of {pages}</span>
            <Btn size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Btn>
          </div>
        )}
      </Card>
    </Page>
  );
}
