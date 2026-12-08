import { useState } from "react";
import { Link } from "react-router-dom";
import { dmbExtraAdminAPI } from "@food/api";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, useAction, fmtDate, fmtDateTime, money } from "./ui";

/**
 * Cash on delivery (PRD §8.6): today's cash, the cash each driver holds against the limit, and the Accountant's
 * reconciliation — deposits (hub / bank transfer), netting against earnings, Super Admin corrections. The switches
 * themselves are ACM-189 in Admin controls; the cash limit is Delivery Cash Limit.
 */
const ENTRY = { collected: ["Collected", "green"], deposited: ["Deposited", "blue"], netted: ["Settled from earnings", "violet"], adjustment: ["Adjustment", "amber"] };

export default function CodPage() {
  const overview = useLoad(() => dmbExtraAdminAPI.codOverview(), []);
  const drivers = useLoad(() => dmbExtraAdminAPI.codDrivers(), []);
  const [subState, setSubState] = useState("");
  const subs = useLoad(() => dmbExtraAdminAPI.codSubscriptions(subState ? { state: subState } : {}), [subState]);
  const { busy, run } = useAction();
  const [open, setOpen] = useState(null); // driver row being reconciled
  const [ledger, setLedger] = useState(null);
  const [deposit, setDeposit] = useState({ amount: "", method: "cash", note: "" });
  const [adjust, setAdjust] = useState({ amount: "", note: "" });
  const o = overview.data;

  const reloadAll = async () => {
    await Promise.all([overview.reload(), drivers.reload()]);
    if (open) setLedger((await dmbExtraAdminAPI.codDriverLedger(open.driverId)).data);
  };
  const openDriver = async (d) => {
    setOpen(d);
    setDeposit({ amount: "", method: "cash", note: "" });
    setAdjust({ amount: "", note: "" });
    setLedger(null);
    await run("ledger", async () => setLedger((await dmbExtraAdminAPI.codDriverLedger(d.driverId)).data));
  };

  return (
    <Page
      title="Cash on delivery"
      subtitle="Cash subscriptions paid at the door, and the cash drivers hold. Switch COD on per city in Admin controls (ACM-189); the driver cash limit is under Delivery Cash Limit."
      actions={<Link to="/admin/food/dmb/controls" className="text-sm font-semibold text-emerald-700 underline">Admin controls</Link>}
    >
      <ErrorBox error={overview.error || drivers.error} />
      {o && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Card title="Due today"><p className="text-2xl font-extrabold">{money(o.dueToday.amount)}</p><p className="text-xs text-slate-500">{o.dueToday.deliveries} deliveries still to collect</p></Card>
          <Card title="Collected today"><p className="text-2xl font-extrabold text-emerald-700">{money(o.collectedToday.amount)}</p><p className="text-xs text-slate-500">{o.collectedToday.deliveries} deliveries</p></Card>
          <Card title="Cash held by drivers"><p className="text-2xl font-extrabold">{money(o.driverCash.total)}</p><p className="text-xs text-slate-500">{o.driverCash.limit ? `${o.driverCash.atLimit} at the limit of ${money(o.driverCash.limit)}` : "No cash limit set"}</p></Card>
          <Card title="Cash subscriptions"><p className="text-2xl font-extrabold">{o.subscriptions.active}</p><p className="text-xs text-slate-500">{o.subscriptions.onHold} on hold · {o.subscriptions.inGrace} in switch-off grace</p></Card>
        </div>
      )}

      <Card title="Driver cash" subtitle="Cash collected minus deposits and amounts settled from earnings. At the limit a driver gets no new cash deliveries.">
        <Table
          rows={drivers.data?.drivers}
          rowKey={(d) => d.driverId}
          columns={[
            { label: "Driver", render: (d) => <div><p className="font-semibold">{d.name}</p><p className="text-xs text-slate-500">{d.phone}</p></div> },
            { label: "Holds", right: true, render: (d) => <span className="font-bold">{money(d.balance)}</span> },
            { label: "Of limit", right: true, render: (d) => (d.pct === null ? "—" : <Badge tone={d.atLimit ? "red" : d.pct >= 80 ? "amber" : "green"}>{d.pct}%</Badge>) },
            { label: "Collected (all time)", right: true, render: (d) => money(d.collectedTotal) },
            { label: "Last movement", render: (d) => fmtDateTime(d.lastAt) },
            { label: "", right: true, render: (d) => <Btn size="sm" variant="outline" onClick={() => openDriver(d)}>Reconcile</Btn> },
          ]}
          empty="No driver has collected cash yet."
        />
      </Card>

      {open && (
        <Card title={`Reconcile · ${open.name}`} subtitle={ledger ? `Holds ${money(ledger.balance)}${ledger.limit ? ` of ${money(ledger.limit)}` : ""}` : ""} actions={<Btn size="sm" variant="ghost" onClick={() => setOpen(null)}>Close</Btn>}>
          <div className="grid md:grid-cols-3 gap-4 mb-4">
            <div className="space-y-2 border border-slate-200 rounded-xl p-3">
              <p className="text-sm font-bold">Record a deposit</p>
              <Field label="Amount"><input type="number" min="0" step="0.01" className={inputCls} value={deposit.amount} onChange={(e) => setDeposit({ ...deposit, amount: e.target.value })} /></Field>
              <Field label="How">
                <select className={inputCls} value={deposit.method} onChange={(e) => setDeposit({ ...deposit, method: e.target.value })}>
                  <option value="cash">Cash handed in at the hub</option>
                  <option value="bank_transfer">Bank transfer</option>
                </select>
              </Field>
              <Field label="Reference / note"><input className={inputCls} value={deposit.note} onChange={(e) => setDeposit({ ...deposit, note: e.target.value })} /></Field>
              <Btn busy={busy === "deposit"} disabled={!(Number(deposit.amount) > 0)} onClick={() => run("deposit", async () => { await dmbExtraAdminAPI.codDeposit(open.driverId, { ...deposit, amount: Number(deposit.amount) }); setDeposit({ amount: "", method: "cash", note: "" }); await reloadAll(); }, "Deposit recorded")}>Record deposit</Btn>
            </div>
            <div className="space-y-2 border border-slate-200 rounded-xl p-3">
              <p className="text-sm font-bold">Settle from earnings</p>
              <p className="text-xs text-slate-500">Takes the cash the driver holds out of their withdrawable earnings (payout = earnings − cash held). It also happens automatically when the driver requests a withdrawal.</p>
              <Btn variant="outline" busy={busy === "net"} onClick={() => run("net", async () => { const res = await dmbExtraAdminAPI.codNet(open.driverId); await reloadAll(); return res; }, "Settled from earnings")}>Settle now</Btn>
            </div>
            <div className="space-y-2 border border-slate-200 rounded-xl p-3">
              <p className="text-sm font-bold">Correction (Super Admin)</p>
              <Field label="Amount (+ adds, − removes)"><input type="number" step="0.01" className={inputCls} value={adjust.amount} onChange={(e) => setAdjust({ ...adjust, amount: e.target.value })} /></Field>
              <Field label="Reason (required)"><input className={inputCls} value={adjust.note} onChange={(e) => setAdjust({ ...adjust, note: e.target.value })} /></Field>
              <Btn variant="outline" busy={busy === "adjust"} disabled={!Number(adjust.amount) || !adjust.note.trim()} onClick={() => run("adjust", async () => { await dmbExtraAdminAPI.codAdjust(open.driverId, { amount: Number(adjust.amount), note: adjust.note }); setAdjust({ amount: "", note: "" }); await reloadAll(); }, "Correction saved")}>Save correction</Btn>
            </div>
          </div>
          <Table
            rows={ledger?.entries}
            columns={[
              { label: "When", render: (e) => fmtDateTime(e.at) },
              { label: "Type", render: (e) => <Badge tone={ENTRY[e.type]?.[1]}>{ENTRY[e.type]?.[0] || e.type}</Badge> },
              { label: "Delivery", render: (e) => (e.orderNumber ? `${e.orderNumber} · ${fmtDate(e.deliveryDate)}` : "—") },
              { label: "Amount", right: true, render: (e) => <span className={e.amount < 0 ? "text-rose-700 font-semibold" : "font-semibold"}>{money(e.amount)}</span> },
              { label: "Note / by", render: (e) => <span className="text-xs text-slate-500">{[e.note, e.by].filter(Boolean).join(" · ") || "—"}</span> },
            ]}
            empty={busy === "ledger" ? "Loading…" : "No movements yet."}
          />
        </Card>
      )}

      <Card
        title="Cash subscriptions"
        actions={
          <select className={`${inputCls} w-48`} value={subState} onChange={(e) => setSubState(e.target.value)}>
            <option value="">All running</option>
            <option value="hold">On hold</option>
            <option value="grace">In switch-off grace</option>
          </select>
        }
      >
        <ErrorBox error={subs.error} />
        <Table
          rows={subs.data?.subscriptions}
          columns={[
            { label: "Subscription", render: (s) => <div><p className="font-semibold">{s.subscriptionId}</p><p className="text-xs text-slate-500">{s.vendor}</p></div> },
            { label: "Customer", render: (s) => `${s.customer} •••${s.phoneTail}` },
            { label: "Period", render: (s) => `${fmtDate(s.startDate)} – ${fmtDate(s.endDate)}` },
            { label: "State", render: (s) => (
              <div className="flex flex-wrap gap-1">
                <Badge tone={s.status === "payment_hold" ? "red" : s.status === "paused" ? "amber" : "green"}>{s.status === "payment_hold" ? "On hold" : s.status}</Badge>
                {s.holdReason && <Badge tone="red">{s.holdReason === "cod_blocked" ? "Customer blocked" : "COD switched off"}</Badge>}
                {s.graceUntil && s.status !== "payment_hold" && <Badge tone="amber">Grace until {fmtDate(s.graceUntil)}</Badge>}
              </div>
            ) },
            { label: "Platform fee", right: true, render: (s) => (s.platformFee ? `${money(s.platformFee)} ${s.platformFeeCollected ? "✓" : ""}` : "—") },
          ]}
          empty="No cash subscriptions."
        />
      </Card>

      {o?.recentCollections?.length > 0 && (
        <Card title="Latest collections">
          <Table
            rows={o.recentCollections}
            columns={[
              { label: "When", render: (r) => fmtDateTime(r.collectedAt) },
              { label: "Order", key: "orderId" },
              { label: "Delivery", render: (r) => `${fmtDate(r.date)} · ${r.slot}` },
              { label: "Driver", key: "driver" },
              { label: "Amount", right: true, render: (r) => money(r.amount, r.currency) },
            ]}
          />
        </Card>
      )}
    </Page>
  );
}
