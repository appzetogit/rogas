import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { dmbExtraAdminAPI, adminAPI } from "@food/api";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, money, fmtDate, fmtDateTime, saveBlob, fail, CitySelect } from "./ui";

/**
 * Reports on DailyMealBox data. Every report has a date range (default: this month), a city and its own filters, shows
 * totals per currency (never added across currencies) and exports the same rows as CSV.
 */

const monthStart = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const VENDOR_TYPES = [
  ["", "All types"], ["home_cook", "Home cook"], ["cloud_kitchen", "Cloud kitchen"], ["restaurant", "Restaurant"], ["catering", "Catering"], ["pantry_shop", "Pantry shop"],
];
const STATUS_TONE = { delivered: "green", out_for_delivery: "blue", ready: "blue", preparing: "amber", scheduled: "gray", skipped: "gray", cancelled: "red", failed: "red" };

function useVendors() {
  const [vendors, setVendors] = useState([]);
  useEffect(() => {
    adminAPI.getRestaurants({ status: "approved", limit: 1000 })
      .then((r) => setVendors(r?.data?.data?.restaurants || []))
      .catch(() => {});
  }, []);
  return vendors;
}

/** Shared frame: filters on top, totals, table, CSV. `extra` renders report-specific filters. */
function ReportShell({ name, title, subtitle, extra, filters, setFilters, totalsView, children }) {
  const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== "" && v !== null && v !== undefined));
  const key = JSON.stringify(params);
  const { data, error, loading } = useLoad(() => dmbExtraAdminAPI.report(name, params), [key]);
  const [exporting, setExporting] = useState(false);
  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));

  const exportCsv = async () => {
    setExporting(true);
    try {
      const res = await dmbExtraAdminAPI.reportCsv(name, params);
      saveBlob(res, `${name}-${filters.from || "start"}-to-${filters.to || "today"}.csv`, "text/csv");
    } catch (e) {
      fail(e, "Could not export the report");
    } finally {
      setExporting(false);
    }
  };

  return (
    <Page title={title} subtitle={subtitle} actions={<Btn variant="outline" busy={exporting} onClick={exportCsv}><Download className="w-4 h-4" /> Export CSV</Btn>}>
      <Card>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Field label="From"><input type="date" className={inputCls} value={filters.from} max={filters.to || undefined} onChange={set("from")} /></Field>
          <Field label="To"><input type="date" className={inputCls} value={filters.to} min={filters.from || undefined} onChange={set("to")} /></Field>
          {"cityId" in filters && <Field label="City"><CitySelect value={filters.cityId} onChange={set("cityId")} allLabel="All cities" /></Field>}
          {extra?.(filters, set)}
        </div>
      </Card>
      <ErrorBox error={error} />
      {data && totalsView && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {(data.totals?.length ? data.totals : [{ currency: "" }]).map((t) => (
            <Card key={t.currency || "none"} title={t.currency ? `Totals (${t.currency})` : "Totals"}>{totalsView(t, data)}</Card>
          ))}
        </div>
      )}
      <Card title={data ? `${data.count} row${data.count === 1 ? "" : "s"}${data.truncated ? " (first 2000 shown; export for all)" : ""}` : "Loading…"}>
        {children(loading && !data ? null : data?.rows || [], data)}
      </Card>
    </Page>
  );
}

const Stat = ({ label, value, strong }) => (
  <div className="flex justify-between text-sm py-0.5">
    <span className="text-slate-500">{label}</span>
    <span className={strong ? "font-bold text-slate-900" : "font-semibold text-slate-800"}>{value}</span>
  </div>
);

// ─── Transactions ────────────────────────────────────────────────────────────────────────────────────────────

export function TransactionsReportPage() {
  const [filters, setFilters] = useState({ from: monthStart(), to: todayStr(), kind: "" });
  return (
    <ReportShell
      name="transactions"
      title="Transactions"
      subtitle="Money in and out: online payments (subscriptions, single meals, pantry, office plans, tips), refunds, cash collected by drivers and credit notes."
      filters={filters}
      setFilters={setFilters}
      extra={(f, set) => (
        <Field label="Kind">
          <select className={inputCls} value={f.kind} onChange={set("kind")}>
            <option value="">Everything</option>
            <option value="online">Online payments</option>
            <option value="refund">Refunds</option>
            <option value="cash">Cash collected</option>
            <option value="credit_note">Credit notes</option>
          </select>
        </Field>
      )}
      totalsView={(t) => (
        <>
          <Stat label="Online payments" value={money(t.online || 0, t.currency)} />
          <Stat label="Cash collected" value={money(t.cash || 0, t.currency)} />
          <Stat label="Refunds" value={money(t.refunds || 0, t.currency)} />
          <Stat label="Credit notes" value={money(t.creditNotes || 0, t.currency)} />
          <div className="border-t border-slate-100 mt-1 pt-1"><Stat label="Net" value={money(t.net || 0, t.currency)} strong /></div>
        </>
      )}
    >
      {(rows) => (
        <Table
          rows={rows}
          empty="No transactions in this period."
          columns={[
            { label: "Date", render: (r) => <span className="whitespace-nowrap">{fmtDateTime(r.date)}</span> },
            { label: "Kind", render: (r) => <Badge tone={r.kind === "Refund" || r.kind === "Credit note" ? "red" : r.kind === "Cash collected" ? "amber" : "green"}>{r.kind}</Badge> },
            { label: "For", key: "purpose" },
            { label: "Reference", render: (r) => <span className="font-mono text-xs">{r.ref}</span> },
            { label: "Customer / party", key: "party" },
            { label: "Method", key: "method" },
            { label: "Amount", right: true, render: (r) => <span className={`font-semibold whitespace-nowrap ${r.amount < 0 ? "text-red-600" : "text-slate-900"}`}>{money(r.amount, r.currency)}</span> },
          ]}
        />
      )}
    </ReportShell>
  );
}

// ─── Orders ──────────────────────────────────────────────────────────────────────────────────────────────────

export function OrdersReportPage() {
  const vendors = useVendors();
  const [filters, setFilters] = useState({ from: monthStart(), to: todayStr(), cityId: "", vendorId: "", type: "", status: "", payment: "" });
  return (
    <ReportShell
      name="orders"
      title="Orders report"
      subtitle="Every delivery in the period by delivery date: subscription deliveries, single meals, pre-orders and pantry bags."
      filters={filters}
      setFilters={setFilters}
      extra={(f, set) => (
        <>
          <Field label="Vendor">
            <select className={inputCls} value={f.vendorId} onChange={set("vendorId")}>
              <option value="">All vendors</option>
              {vendors.map((v) => <option key={v._id} value={v._id}>{v.restaurantName}</option>)}
            </select>
          </Field>
          <Field label="Type">
            <select className={inputCls} value={f.type} onChange={set("type")}>
              <option value="">All types</option>
              <option value="subscription">Subscription</option>
              <option value="one_time_select">Single meal</option>
              <option value="pre_order">Pre-order</option>
              <option value="pantry">Pantry</option>
            </select>
          </Field>
          <Field label="Status">
            <select className={inputCls} value={f.status} onChange={set("status")}>
              <option value="">All statuses</option>
              {["scheduled", "preparing", "ready", "out_for_delivery", "delivered", "skipped", "failed", "cancelled"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
            </select>
          </Field>
          <Field label="Payment">
            <select className={inputCls} value={f.payment} onChange={set("payment")}>
              <option value="">All</option>
              <option value="online">Online</option>
              <option value="cod">Cash on delivery</option>
              <option value="office">Office (invoice)</option>
            </select>
          </Field>
        </>
      )}
      totalsView={(t, data) => (
        <>
          <Stat label="Order value (not skipped / failed / cancelled)" value={money(t.value || 0, t.currency)} strong />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {Object.entries(data.byStatus || {}).map(([s, n]) => <Badge key={s} tone={STATUS_TONE[s] || "gray"}>{s.replace(/_/g, " ")}: {n}</Badge>)}
          </div>
        </>
      )}
    >
      {(rows) => (
        <Table
          rows={rows}
          rowKey={(r, i) => `${r.ref}-${r.date}-${i}`}
          empty="No orders in this period."
          columns={[
            { label: "Date", render: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
            { label: "Order", render: (r) => <span className="font-mono text-xs">{r.ref}</span> },
            { label: "Type", key: "type" },
            { label: "Customer", key: "customer" },
            { label: "Vendor", key: "vendor" },
            { label: "City", key: "city" },
            { label: "Items", render: (r) => <span className="text-xs text-slate-600">{r.items}</span> },
            { label: "Status", render: (r) => <Badge tone={STATUS_TONE[r.status] || "gray"}>{String(r.status || "").replace(/_/g, " ")}</Badge> },
            { label: "Payment", key: "payment" },
            { label: "Total", right: true, render: (r) => <span className="font-semibold whitespace-nowrap">{money(r.total, r.currency)}</span> },
          ]}
        />
      )}
    </ReportShell>
  );
}

// ─── Vendors ─────────────────────────────────────────────────────────────────────────────────────────────────

export function VendorsReportPage() {
  const [filters, setFilters] = useState({ from: monthStart(), to: todayStr(), cityId: "", vendorType: "" });
  return (
    <ReportShell
      name="vendors"
      title="Vendors report"
      subtitle="Per vendor: delivered orders, gross food sales, platform commission and what the vendor earns. Commission uses each vendor's own rate (Fee Management)."
      filters={filters}
      setFilters={setFilters}
      extra={(f, set) => (
        <Field label="Vendor type">
          <select className={inputCls} value={f.vendorType} onChange={set("vendorType")}>
            {VENDOR_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
      )}
      totalsView={(t) => (
        <>
          <Stat label="Gross food sales" value={money(t.gross || 0, t.currency)} />
          <Stat label="Platform commission" value={money(t.commission || 0, t.currency)} />
          <div className="border-t border-slate-100 mt-1 pt-1"><Stat label="Net to vendors" value={money(t.net || 0, t.currency)} strong /></div>
        </>
      )}
    >
      {(rows) => (
        <Table
          rows={rows}
          rowKey={(r) => `${r.vendorId}-${r.currency}`}
          empty="No approved vendors match."
          columns={[
            { label: "Vendor", render: (r) => <span className="font-semibold text-slate-900">{r.vendor}</span> },
            { label: "Type", render: (r) => VENDOR_TYPES.find(([v]) => v === r.type)?.[1] || r.type },
            { label: "City", key: "city" },
            { label: "Delivered", right: true, key: "delivered" },
            { label: "Not delivered", right: true, key: "notDelivered" },
            { label: "Gross", right: true, render: (r) => money(r.gross, r.currency) },
            { label: "Commission", right: true, render: (r) => <span className="whitespace-nowrap">{money(r.commission, r.currency)} <span className="text-slate-400">({r.commissionPct}%)</span></span> },
            { label: "Net to vendor", right: true, render: (r) => <span className="font-semibold">{money(r.net, r.currency)}</span> },
            { label: "Meal rating", right: true, render: (r) => (r.rating ? `${r.rating} ★` : "—") },
          ]}
        />
      )}
    </ReportShell>
  );
}

// ─── Tax / VAT ───────────────────────────────────────────────────────────────────────────────────────────────

export function TaxReportPage() {
  const [filters, setFilters] = useState({ from: monthStart(), to: todayStr(), cityId: "" });
  return (
    <ReportShell
      name="tax"
      title="Tax / VAT report"
      subtitle="VAT on delivered sales per city and month, split by category and VAT rate (meals, delivery, pantry items, platform fee), less credit notes. Use it for the monthly VAT return."
      filters={filters}
      setFilters={setFilters}
      totalsView={(t) => (
        <>
          <Stat label="Net sales" value={money(t.net || 0, t.currency)} />
          <Stat label="VAT" value={money(t.vat || 0, t.currency)} />
          <div className="border-t border-slate-100 mt-1 pt-1"><Stat label="Gross" value={money(t.gross || 0, t.currency)} strong /></div>
        </>
      )}
    >
      {(rows) => (
        <Table
          rows={rows}
          rowKey={(r) => `${r.month}-${r.city}-${r.category}-${r.ratePct}-${r.currency}`}
          empty="No delivered sales in this period."
          columns={[
            { label: "Month", key: "month" },
            { label: "City", key: "city" },
            { label: "Category", key: "category" },
            { label: "VAT rate", right: true, render: (r) => `${r.ratePct}%` },
            { label: "Net", right: true, render: (r) => money(r.net, r.currency) },
            { label: "VAT", right: true, render: (r) => money(r.vat, r.currency) },
            { label: "Gross", right: true, render: (r) => <span className="font-semibold">{money(r.gross, r.currency)}</span> },
          ]}
        />
      )}
    </ReportShell>
  );
}

// ─── Feedback ────────────────────────────────────────────────────────────────────────────────────────────────

const stars = (n) => (n ? `${n} ★` : "—");

export function FeedbackReportPage() {
  const vendors = useVendors();
  const [filters, setFilters] = useState({ from: monthStart(), to: todayStr(), cityId: "", vendorId: "", maxRating: "" });
  return (
    <ReportShell
      name="feedback"
      title="Feedback report"
      subtitle="Customer ratings of their deliveries: meal quality (for the vendor), delivery (for the driver) and overall, with comments and vendor replies."
      filters={filters}
      setFilters={setFilters}
      extra={(f, set) => (
        <>
          <Field label="Vendor">
            <select className={inputCls} value={f.vendorId} onChange={set("vendorId")}>
              <option value="">All vendors</option>
              {vendors.map((v) => <option key={v._id} value={v._id}>{v.restaurantName}</option>)}
            </select>
          </Field>
          <Field label="Overall rating">
            <select className={inputCls} value={f.maxRating} onChange={set("maxRating")}>
              <option value="">Any</option>
              <option value="2">2 ★ or lower</option>
              <option value="3">3 ★ or lower</option>
            </select>
          </Field>
        </>
      )}
      totalsView={(t, data) => (
        <>
          <Stat label="Average meal quality" value={stars(data.averages?.meal)} />
          <Stat label="Average delivery" value={stars(data.averages?.delivery)} />
          <Stat label="Average overall" value={stars(data.averages?.overall)} strong />
        </>
      )}
    >
      {(rows) => (
        <Table
          rows={rows}
          rowKey={(r) => r.ref}
          empty="No ratings in this period."
          columns={[
            { label: "Date", render: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
            { label: "Order", render: (r) => <span className="font-mono text-xs">{r.ref}</span> },
            { label: "Customer", key: "customer" },
            { label: "Vendor", key: "vendor" },
            { label: "Meal", right: true, render: (r) => stars(r.meal) },
            { label: "Delivery", right: true, render: (r) => stars(r.delivery) },
            { label: "Overall", right: true, render: (r) => <span className={r.overall && r.overall <= 2 ? "font-bold text-red-600" : ""}>{stars(r.overall)}</span> },
            { label: "Comment", render: (r) => <span className="text-xs text-slate-600">{r.comment || "—"}</span> },
            { label: "Vendor reply", render: (r) => <span className="text-xs text-slate-500">{r.reply || "—"}</span> },
          ]}
        />
      )}
    </ReportShell>
  );
}
