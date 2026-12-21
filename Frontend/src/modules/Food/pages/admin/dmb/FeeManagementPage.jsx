import { useEffect, useMemo, useState } from "react";
import { dmbExtraAdminAPI } from "@food/api";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, useAction, money } from "./ui";

/**
 * Fee Management: every charge the customer pays, the VAT on it and the commission vendors pay — one page, one source.
 * Prices of existing subscriptions do not change; new checkouts use these values.
 */
const CHARGES = [
  ["deliveryFee", "Delivery fee (per delivery)", "One delivery = one day + one time slot. Several meals in the same slot pay it once. A zone can have its own fee below.", 0.5],
  ["singleMealDeliveryMultiplier", "Single meal delivery fee (× delivery fee)", "A one-off meal (no subscription) pays the delivery fee × this. 1 = same as subscribers.", 0.1],
  ["crossZoneSurcharge", "Cross-zone surcharge (per slot)", "Extra charge when the food comes from a vendor in another zone of the city (it goes through a hub).", 0.5],
  ["pantryDeliveryFee", "Pantry delivery fee (per bag delivery)", "What the customer pays for each pantry bag delivery.", 0.5],
  ["platformFee", "Platform fee (once per order)", "Charged once on every new subscription and every pantry order. Not on single meals. 0 = no platform fee.", 0.5],
];
/** The customer charges a city can set for itself, in its own currency. */
const CITY_CHARGES = [
  ["deliveryFee", "Delivery fee"],
  ["crossZoneSurcharge", "Cross-zone surcharge"],
  ["pantryDeliveryFee", "Pantry delivery fee"],
  ["platformFee", "Platform fee"],
];
const VAT = [
  ["foodRestaurant", "Meals %"],
  ["foodBasic", "Pantry items %"],
  ["delivery", "Delivery %"],
];
const TYPE_LABEL = { home_cook: "Home cook", cloud_kitchen: "Cloud kitchen", restaurant: "Restaurant", catering: "Catering", pantry_shop: "Pantry shop" };
/** PRD §21.8 suggested commission per vendor type (shown as a hint; admin decides — a change needs 15 days' notice to vendors). */
const PRD_TYPE_COMMISSION = { home_cook: 15, cloud_kitchen: 18, restaurant: 20, catering: 18 };
const blank = (v) => v === "" || v === null || v === undefined;

export default function FeeManagementPage() {
  const load = useLoad(() => dmbExtraAdminAPI.fees(), []);
  const { busy, run } = useAction();
  const d = load.data;
  const s = d?.settings;
  const [form, setForm] = useState({});
  const [vat, setVat] = useState({});
  const [zoneEdit, setZoneEdit] = useState({});
  const [cityCharges, setCityCharges] = useState({});
  const platformCur = d?.platformCurrency || "PLN";
  const [vendorEdit, setVendorEdit] = useState({});
  const [vendorQuery, setVendorQuery] = useState("");

  useEffect(() => {
    if (s) setForm({ ...Object.fromEntries(CHARGES.map(([k]) => [k, s[k]])), commissionPct: s.commissionPct, byType: { ...(s.commissionPctByType || {}) } });
  }, [s]);

  const saveSettings = (keys, label) => run(`settings-${label}`, async () => {
    await dmbExtraAdminAPI.saveFees(Object.fromEntries(keys.map((k) => [k, Number(form[k])])));
    await load.reload();
  }, "Saved");

  const vendors = useMemo(() => {
    const q = vendorQuery.trim().toLowerCase();
    const list = d?.vendors || [];
    return q ? list.filter((v) => `${v.name} ${v.city} ${TYPE_LABEL[v.vendorType] || ""}`.toLowerCase().includes(q)) : list;
  }, [d, vendorQuery]);

  const missingVat = (d?.cities || []).filter((c) => VAT.some(([k]) => blank(c.vat[k])));
  // A city charging in another currency than the platform's must have its own amounts: the platform amounts are in
  // the platform currency and are never converted.
  const needOwnCharges = (d?.cities || []).filter((c) => c.chargeCurrency && c.chargeCurrency !== platformCur && CITY_CHARGES.some(([k]) => blank(c.fees?.[k])));
  const example = useMemo(() => {
    const city = (d?.cities || []).find((c) => !blank(c.vat.foodRestaurant) && !blank(c.vat.delivery));
    if (!city || !s) return null;
    const food = 30;
    const fee = Number(s.deliveryFee) || 0;
    const foodVat = (food * city.vat.foodRestaurant) / 100;
    const deliveryVat = (fee * city.vat.delivery) / 100;
    const commission = (food * (Number(s.commissionPct) || 0)) / 100;
    return { city, food, fee, foodVat, deliveryVat, total: food + fee + foodVat + deliveryVat, commission, vendorGets: food - commission };
  }, [d, s]);

  return (
    <Page
      title="Fee Management"
      subtitle={`Every charge the customer pays, the VAT on it and the commission vendors pay. Platform amounts are in ${platformCur}; a city can set its own amounts in its own currency (card 3). New checkouts use these values; subscriptions already sold keep their price.`}
    >
      <ErrorBox error={load.error} />
      {needOwnCharges.length > 0 && (
        <ErrorBox error={`These cities charge customers in another currency than ${platformCur}: ${needOwnCharges.map((c) => `${c.name} (${c.chargeCurrency})`).join(", ")}. Set their own amounts in card 3 — otherwise the ${platformCur} numbers are charged as ${needOwnCharges[0].chargeCurrency}.`} />
      )}
      {missingVat.length > 0 && (
        <ErrorBox error={`VAT is missing for ${missingVat.map((c) => c.name).join(", ")}. Customers in a city without VAT cannot check out — fill it in under "VAT per city".`} />
      )}

      <Card title={`1. Customer charges (${platformCur})`} subtitle={`Added on top of the food price the vendor sets in their menu. In ${platformCur}; cities with their own amounts (card 3) use those.`}>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {CHARGES.map(([key, label, hint, step]) => (
            <Field key={key} label={label} hint={hint}>
              <input type="number" min={key === "singleMealDeliveryMultiplier" ? 1 : 0} step={step} className={inputCls} value={form[key] ?? ""} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </Field>
          ))}
        </div>
        <div className="mt-4">
          <Btn busy={busy === "settings-charges"} disabled={!s || CHARGES.some(([k]) => blank(form[k]))} onClick={() => saveSettings(CHARGES.map(([k]) => k), "charges")}>Save charges</Btn>
        </div>
      </Card>

      <Card title="2. VAT per city" subtitle="Added on top of the price. Meals % = food VAT on meals, Pantry items % = VAT on pantry products, Delivery % = VAT on every delivery charge. The platform fee carries no VAT.">
        <Table
          rows={d?.cities}
          empty="No cities yet. Add one under City Management."
          columns={[
            { label: "City", render: (c) => <span className="font-semibold">{c.name}</span> },
            { label: "Charged in", render: (c) => <Badge tone={c.chargeCurrency && c.chargeCurrency !== platformCur ? "violet" : "green"}>{c.chargeCurrency || platformCur}</Badge> },
            ...VAT.map(([key, label]) => ({
              label,
              key,
              render: (c) => (
                <div className="flex items-center gap-2">
                  <input type="number" min={0} max={100} step={0.5} className={`${inputCls} max-w-[90px]`} value={vat[c._id]?.[key] ?? c.vat[key] ?? ""} onChange={(e) => setVat({ ...vat, [c._id]: { ...vat[c._id], [key]: e.target.value } })} />
                  {blank(c.vat[key]) && <Badge tone="red">missing</Badge>}
                </div>
              ),
            })),
            {
              label: "",
              right: true,
              render: (c) => (
                <Btn size="sm" busy={busy === `vat-${c._id}`} disabled={!vat[c._id]} onClick={() => run(`vat-${c._id}`, async () => {
                  await dmbExtraAdminAPI.setCityVat(c._id, vat[c._id]);
                  setVat({ ...vat, [c._id]: undefined });
                  await load.reload();
                }, `VAT saved for ${c.name}`)}>Save</Btn>
              ),
            },
          ]}
        />
      </Card>

      <Card title="3. Charges per city (optional)" subtitle="Each city's own amounts, in that city's currency. Leave a field empty to use the platform amount from card 1. Required for a city that charges in another currency.">
        <Table
          rows={d?.cities}
          empty="No cities yet. Add one under City Management."
          columns={[
            { label: "City", render: (c) => <span className="font-semibold">{c.name}</span> },
            { label: "Currency", render: (c) => <Badge tone={c.chargeCurrency && c.chargeCurrency !== platformCur ? "violet" : "green"}>{c.chargeCurrency || platformCur}</Badge> },
            ...CITY_CHARGES.map(([key, label]) => ({
              label,
              key,
              render: (c) => (
                <input
                  type="number" min={0} step={0.5}
                  placeholder={c.chargeCurrency && c.chargeCurrency !== platformCur ? "required" : `${s?.[key] ?? ""} (platform)`}
                  className={`${inputCls} max-w-[120px]`}
                  value={cityCharges[c._id]?.[key] ?? c.fees?.[key] ?? ""}
                  onChange={(e) => setCityCharges({ ...cityCharges, [c._id]: { ...cityCharges[c._id], [key]: e.target.value } })}
                />
              ),
            })),
            {
              label: "",
              right: true,
              render: (c) => (
                <Btn size="sm" busy={busy === `charges-${c._id}`} disabled={!cityCharges[c._id]} onClick={() => run(`charges-${c._id}`, async () => {
                  await dmbExtraAdminAPI.setCityCharges(c._id, cityCharges[c._id]);
                  setCityCharges({ ...cityCharges, [c._id]: undefined });
                  await load.reload();
                }, `Charges saved for ${c.name}`)}>Save</Btn>
              ),
            },
          ]}
        />
      </Card>

      <Card title="4. Delivery fee per zone (optional)" subtitle={s ? `Leave empty to use the delivery fee above (${money(s.deliveryFee)}). Set a number only for zones that should cost more or less.` : ""}>
        <Table
          rows={d?.zones}
          empty="No zones yet."
          columns={[
            { label: "Zone", render: (z) => <span className="font-semibold">{z.name}</span> },
            { label: "City", render: (z) => z.cityName || <span className="text-slate-400">—</span> },
            { label: "Now", render: (z) => (z.fee === null ? <Badge>{money(s?.deliveryFee, z.currency)} (default)</Badge> : <Badge tone="violet">{money(z.fee, z.currency)} (own fee)</Badge>) },
            { label: "Own fee (zone's currency)", render: (z) => <input type="number" min={0} step={0.5} placeholder="default" className={`${inputCls} max-w-[120px]`} value={zoneEdit[z._id] ?? z.fee ?? ""} onChange={(e) => setZoneEdit({ ...zoneEdit, [z._id]: e.target.value })} /> },
            {
              label: "",
              right: true,
              render: (z) => (
                <div className="flex gap-1 justify-end">
                  <Btn size="sm" busy={busy === `zone-${z._id}`} disabled={blank(zoneEdit[z._id])} onClick={() => run(`zone-${z._id}`, async () => {
                    await dmbExtraAdminAPI.setZoneDeliveryFee(z._id, Number(zoneEdit[z._id]));
                    setZoneEdit({ ...zoneEdit, [z._id]: undefined });
                    await load.reload();
                  }, "Zone fee saved")}>Save</Btn>
                  {z.fee !== null && (
                    <Btn size="sm" variant="ghost" busy={busy === `zoneoff-${z._id}`} onClick={() => run(`zoneoff-${z._id}`, async () => {
                      await dmbExtraAdminAPI.setZoneDeliveryFee(z._id, null);
                      setZoneEdit({ ...zoneEdit, [z._id]: undefined });
                      await load.reload();
                    }, "Zone uses the default fee again")}>Use default</Btn>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>

      <Card title="5. Vendor commission" subtitle="The platform's share of the food price (before VAT). Delivery fees, VAT and the platform fee are not shared with vendors. It is deducted in vendor earnings and in the monthly statements of home cooks.">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48">
            <Field label="Commission for all vendors (%)">
              <input type="number" min={0} max={100} step={0.5} className={inputCls} value={form.commissionPct ?? ""} onChange={(e) => setForm({ ...form, commissionPct: e.target.value })} />
            </Field>
          </div>
          <Btn busy={busy === "settings-commission"} disabled={blank(form.commissionPct)} onClick={() => saveSettings(["commissionPct"], "commission")}>Save</Btn>
        </div>
        <p className="text-xs text-slate-500 mt-4 mb-2">Per vendor type — leave empty to use the rate above. PRD suggestion in brackets; tell vendors 15 days before a change.</p>
        <div className="flex flex-wrap items-end gap-3">
          {Object.keys(TYPE_LABEL).map((type) => (
            <div key={type} className="w-36">
              <Field label={`${TYPE_LABEL[type]} (%)${PRD_TYPE_COMMISSION[type] !== undefined ? ` [${PRD_TYPE_COMMISSION[type]}]` : ""}`}>
                <input type="number" min={0} max={100} step={0.5} placeholder={`${form.commissionPct ?? ""} (default)`} className={inputCls}
                  value={form.byType?.[type] ?? ""} onChange={(e) => setForm({ ...form, byType: { ...(form.byType || {}), [type]: e.target.value } })} />
              </Field>
            </div>
          ))}
          <Btn busy={busy === "settings-type-commission"} onClick={() => run("settings-type-commission", async () => {
            await dmbExtraAdminAPI.saveFees({ commissionPctByType: Object.fromEntries(Object.keys(TYPE_LABEL).map((t) => [t, blank(form.byType?.[t]) ? null : Number(form.byType[t])])) });
            await load.reload();
          }, "Saved")}>Save type rates</Btn>
        </div>
        <p className="text-xs text-slate-500 mt-4 mb-2">A vendor with a different agreement can have its own % — leave it empty to use its type's rate.</p>
        <input className={`${inputCls} max-w-sm mb-2`} placeholder="Search vendor, city or type" value={vendorQuery} onChange={(e) => setVendorQuery(e.target.value)} />
        <Table
          rows={d ? vendors : null}
          empty="No vendor found."
          columns={[
            { label: "Vendor", render: (v) => <span className="font-semibold">{v.name}</span> },
            { label: "Type", render: (v) => TYPE_LABEL[v.vendorType] || v.vendorType || "—" },
            { label: "City", render: (v) => v.city || <span className="text-slate-400">—</span> },
            { label: "Now", render: (v) => (v.commissionPct === null ? <Badge>{v.typeCommissionPct ?? s?.commissionPct}% ({s?.commissionPctByType?.[v.vendorType] != null ? "type" : "default"})</Badge> : <Badge tone="violet">{v.commissionPct}% (own)</Badge>) },
            { label: "Own %", render: (v) => <input type="number" min={0} max={100} step={0.5} placeholder="default" className={`${inputCls} max-w-[100px]`} value={vendorEdit[v._id] ?? v.commissionPct ?? ""} onChange={(e) => setVendorEdit({ ...vendorEdit, [v._id]: e.target.value })} /> },
            {
              label: "",
              right: true,
              render: (v) => (
                <div className="flex gap-1 justify-end">
                  <Btn size="sm" busy={busy === `vendor-${v._id}`} disabled={blank(vendorEdit[v._id])} onClick={() => run(`vendor-${v._id}`, async () => {
                    await dmbExtraAdminAPI.setVendorCommission(v._id, Number(vendorEdit[v._id]));
                    setVendorEdit({ ...vendorEdit, [v._id]: undefined });
                    await load.reload();
                  }, "Commission saved")}>Save</Btn>
                  {v.commissionPct !== null && (
                    <Btn size="sm" variant="ghost" busy={busy === `vendoroff-${v._id}`} onClick={() => run(`vendoroff-${v._id}`, async () => {
                      await dmbExtraAdminAPI.setVendorCommission(v._id, null);
                      setVendorEdit({ ...vendorEdit, [v._id]: undefined });
                      await load.reload();
                    }, "Vendor uses the default commission again")}>Use default</Btn>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>

      {example && (
        <Card title="Example" subtitle={`One meal of ${money(example.food)} delivered in ${example.city.name}, with the saved values.`}>
          <div className="grid sm:grid-cols-2 gap-6 text-sm">
            <div className="space-y-1">
              <p className="font-semibold text-slate-700">Customer pays</p>
              <Row label="Food (vendor's price)" value={money(example.food)} />
              <Row label={`Food VAT (${example.city.vat.foodRestaurant}%)`} value={money(example.foodVat)} />
              <Row label="Delivery fee" value={money(example.fee)} />
              <Row label={`Delivery VAT (${example.city.vat.delivery}%)`} value={money(example.deliveryVat)} />
              <Row label="Total" value={money(example.total)} strong />
              <p className="text-[11px] text-slate-400 pt-1">A new subscription adds the platform fee ({money(s.platformFee)}) once.</p>
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-slate-700">Money split</p>
              <Row label={`Vendor gets (food − ${s.commissionPct}%)`} value={money(example.vendorGets)} />
              <Row label="Platform commission" value={money(example.commission)} />
              <Row label="VAT (to the tax office)" value={money(example.foodVat + example.deliveryVat)} />
              <Row label="Delivery fee (platform, pays the driver)" value={money(example.fee)} />
            </div>
          </div>
        </Card>
      )}

      <p className="text-xs text-slate-500">
        Not on this page: what drivers earn (Driver Pay per Order and Driver Rates &amp; Promotions) and reward points (Reward Points).
      </p>
    </Page>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className={`flex justify-between border-b border-slate-100 py-1 ${strong ? "font-bold text-slate-900" : "text-slate-600"}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}
