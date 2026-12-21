import { useEffect, useState } from "react";
import { Plus, Pencil, Trash2, ImageIcon } from "lucide-react";
import { dmbExtraAdminAPI, adminAPI } from "@food/api";
import { confirmDialog } from "@/shared/components/confirmDialog";
import { Page, Card, Btn, Badge, Table, Field, ErrorBox, inputCls, useLoad, useAction, fmtDate } from "./ui";

/**
 * Home banners of the customer app. A banner shows while it is active, inside its dates and in its cities; when none
 * applies, the app shows no banner area at all.
 */

const LANGS = [
  { code: "en", label: "English" },
  { code: "pl", label: "Polski" },
  { code: "de", label: "Deutsch" },
  { code: "ru", label: "Русский" },
  { code: "uk", label: "Українська" },
];
const LINKS = [
  { value: "none", label: "Nothing (image only)" },
  { value: "plans", label: "Meal plans list" },
  { value: "vendor", label: "A vendor's plans" },
  { value: "single_meal", label: "Order a single meal" },
  { value: "pantry", label: "Pantry shop" },
  { value: "url", label: "Web address" },
];
const EMPTY = { title: {}, subtitle: {}, linkType: "none", linkValue: "", cityIds: [], startAt: "", endAt: "", sortOrder: 0, isActive: true };
const toInputDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");

const statusOf = (b) => {
  const now = Date.now();
  if (!b.isActive) return { tone: "gray", label: "Hidden" };
  if (b.endAt && new Date(b.endAt).getTime() < now) return { tone: "red", label: "Ended" };
  if (b.startAt && new Date(b.startAt).getTime() > now) return { tone: "blue", label: "Scheduled" };
  return { tone: "green", label: "Live" };
};

function BannerForm({ initial, cities, vendors, onCancel, onSaved }) {
  const [f, setF] = useState(initial);
  const [lang, setLang] = useState("en");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(initial.imageUrl || "");
  const { busy, run } = useAction();
  const isNew = !initial._id;

  useEffect(() => {
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const setText = (key) => (e) => setF((p) => ({ ...p, [key]: { ...p[key], [lang]: e.target.value } }));

  const save = () => run("save", async () => {
    const fd = new FormData();
    fd.append("title", JSON.stringify(f.title));
    fd.append("subtitle", JSON.stringify(f.subtitle));
    fd.append("linkType", f.linkType);
    fd.append("linkValue", f.linkType === "vendor" || f.linkType === "url" ? f.linkValue : "");
    fd.append("cityIds", JSON.stringify(f.cityIds));
    fd.append("startAt", f.startAt ? `${toInputDate(f.startAt)}T00:00:00` : "");
    fd.append("endAt", f.endAt ? `${toInputDate(f.endAt)}T23:59:59` : "");
    fd.append("sortOrder", String(Number(f.sortOrder) || 0));
    fd.append("isActive", String(Boolean(f.isActive)));
    if (file) fd.append("image", file);
    if (isNew) await dmbExtraAdminAPI.createBanner(fd);
    else await dmbExtraAdminAPI.updateBanner(initial._id, fd);
    onSaved();
  }, isNew ? "Banner created" : "Banner saved");

  return (
    <Card title={isNew ? "New banner" : "Edit banner"} subtitle="Wide image, 2:1 (for example 1200 × 600 px), JPG / PNG / WebP.">
      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-5">
        <div className="space-y-2">
          <div className="aspect-[2/1] rounded-2xl border border-dashed border-slate-300 bg-slate-50 overflow-hidden flex items-center justify-center">
            {preview ? <img src={preview} alt="" className="w-full h-full object-cover" /> : <ImageIcon className="w-10 h-10 text-slate-300" />}
          </div>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} className="text-sm" />
        </div>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {LANGS.map((l) => (
              <button key={l.code} type="button" onClick={() => setLang(l.code)}
                className={`px-3 py-1 rounded-full text-xs font-semibold border ${lang === l.code ? "bg-emerald-700 text-white border-emerald-700" : "bg-white text-slate-700 border-slate-300"}`}>
                {l.label}{f.title?.[l.code] ? " ✓" : ""}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label={`Title (${lang.toUpperCase()})`} hint={lang === "en" ? "Required. Other languages fall back to English." : "Optional."}>
              <input className={inputCls} maxLength={120} value={f.title?.[lang] || ""} onChange={setText("title")} />
            </Field>
            <Field label={`Subtitle (${lang.toUpperCase()})`}>
              <input className={inputCls} maxLength={120} value={f.subtitle?.[lang] || ""} onChange={setText("subtitle")} />
            </Field>
            <Field label="When tapped, open">
              <select className={inputCls} value={f.linkType} onChange={(e) => setF((p) => ({ ...p, linkType: e.target.value, linkValue: "" }))}>
                {LINKS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Field>
            {f.linkType === "vendor" && (
              <Field label="Vendor">
                <select className={inputCls} value={f.linkValue} onChange={(e) => setF((p) => ({ ...p, linkValue: e.target.value }))}>
                  <option value="">Choose a vendor</option>
                  {vendors.map((v) => <option key={v._id} value={v._id}>{v.restaurantName}</option>)}
                </select>
              </Field>
            )}
            {f.linkType === "url" && (
              <Field label="Web address" hint="Must start with https://">
                <input className={inputCls} value={f.linkValue} onChange={(e) => setF((p) => ({ ...p, linkValue: e.target.value }))} placeholder="https://" />
              </Field>
            )}
            <Field label="Show from (optional)">
              <input className={inputCls} type="date" value={toInputDate(f.startAt)} onChange={(e) => setF((p) => ({ ...p, startAt: e.target.value }))} />
            </Field>
            <Field label="Show until (optional)">
              <input className={inputCls} type="date" value={toInputDate(f.endAt)} onChange={(e) => setF((p) => ({ ...p, endAt: e.target.value }))} />
            </Field>
            <Field label="Cities" hint="None selected = every city.">
              <select multiple className={`${inputCls} h-24`} value={f.cityIds.map(String)} onChange={(e) => setF((p) => ({ ...p, cityIds: [...e.target.selectedOptions].map((o) => o.value) }))}>
                {cities.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Order" hint="Lower numbers show first.">
              <input className={inputCls} type="number" min="0" value={f.sortOrder} onChange={(e) => setF((p) => ({ ...p, sortOrder: e.target.value }))} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={f.isActive} onChange={(e) => setF((p) => ({ ...p, isActive: e.target.checked }))} /> Show this banner
          </label>
          <div className="flex justify-end gap-2">
            <Btn variant="outline" onClick={onCancel}>Cancel</Btn>
            <Btn busy={busy === "save"} disabled={!f.title?.en || (isNew && !file)} onClick={save}>{isNew ? "Create banner" : "Save changes"}</Btn>
          </div>
        </div>
      </div>
    </Card>
  );
}

export default function BannersPage() {
  const { data, error, reload } = useLoad(() => dmbExtraAdminAPI.banners());
  const [editing, setEditing] = useState(null);
  const [cities, setCities] = useState([]);
  const [vendors, setVendors] = useState([]);
  const { busy, run } = useAction();
  useEffect(() => {
    dmbExtraAdminAPI.cities().then((r) => setCities(r?.data?.data?.cities || [])).catch(() => {});
    adminAPI.getRestaurants({ status: "approved", limit: 500 })
      .then((r) => setVendors(r?.data?.data?.restaurants || r?.data?.restaurants || []))
      .catch(() => {});
  }, []);
  const cityName = (id) => cities.find((c) => String(c._id) === String(id))?.name || "—";
  const linkLabel = (b) => {
    if (b.linkType === "vendor") return `Vendor: ${vendors.find((v) => String(v._id) === String(b.linkValue))?.restaurantName || "—"}`;
    if (b.linkType === "url") return b.linkValue;
    return LINKS.find((l) => l.value === b.linkType)?.label || "—";
  };

  const remove = async (b) => {
    if (!(await confirmDialog({ title: "Delete this banner?", message: "It disappears from the customer app at once.", confirmLabel: "Delete banner", danger: true }))) return;
    await run(`del-${b._id}`, async () => { await dmbExtraAdminAPI.deleteBanner(b._id); reload(); }, "Banner deleted");
  };

  return (
    <Page
      title="Banners"
      subtitle="Banners on the customer app's home screen. Only live banners for the customer's city are shown; with none, the app shows no banner area."
      actions={!editing && <Btn onClick={() => setEditing({ ...EMPTY })}><Plus className="w-4 h-4" /> New banner</Btn>}
    >
      <ErrorBox error={error} />
      {editing && <BannerForm initial={editing} cities={cities} vendors={vendors} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      <Card title="All banners">
        <Table
          rows={data?.banners || null}
          empty="No banners yet. Create one with “New banner”."
          columns={[
            { label: "Banner", render: (b) => (
              <div className="flex items-center gap-3">
                <img src={b.imageUrl} alt="" className="w-28 aspect-[2/1] object-cover rounded-lg border border-slate-200" />
                <div>
                  <div className="font-semibold text-slate-900">{b.title?.en || Object.values(b.title || {})[0] || "—"}</div>
                  {b.subtitle?.en && <div className="text-xs text-slate-500">{b.subtitle.en}</div>}
                </div>
              </div>
            ) },
            { label: "Opens", render: (b) => <span className="text-xs text-slate-600">{linkLabel(b)}</span> },
            { label: "Cities", render: (b) => <span className="text-xs text-slate-600">{b.cityIds?.length ? b.cityIds.map(cityName).join(", ") : "All cities"}</span> },
            { label: "Dates", render: (b) => <span className="text-xs text-slate-600 whitespace-nowrap">{b.startAt ? fmtDate(b.startAt) : "Now"} – {b.endAt ? fmtDate(b.endAt) : "no end"}</span> },
            { label: "Order", right: true, key: "sortOrder" },
            { label: "Status", render: (b) => { const s = statusOf(b); return <Badge tone={s.tone}>{s.label}</Badge>; } },
            { label: "", right: true, render: (b) => (
              <div className="flex justify-end gap-1">
                <Btn size="sm" variant="ghost" title="Edit" onClick={() => setEditing({ ...EMPTY, ...b, cityIds: (b.cityIds || []).map(String) })}><Pencil className="w-4 h-4" /></Btn>
                <Btn size="sm" variant="ghost" title="Delete" busy={busy === `del-${b._id}`} onClick={() => remove(b)}><Trash2 className="w-4 h-4 text-red-600" /></Btn>
              </div>
            ) },
          ]}
        />
      </Card>
    </Page>
  );
}
