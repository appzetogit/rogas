import React, { useEffect, useState } from 'react';
import { ArrowLeft, Clock, Loader2, Info, ChefHat } from 'lucide-react';
import { useTranslation } from "react-i18next";
import { dmbVendorAPI } from '../../../services/api/index';
import { formatPlatformDateTime, platformZoneCityIfDifferent } from "../../../shared/platform/platformTime";
import { getCurrentLanguage } from "../../../shared/i18n";

/**
 * Settings → Cutoffs & Capacity (PRD §13.6–13.7). The vendor picks when its orders lock, within the limits admin set for
 * its vendor type (catering: 1–3 days before, default 2 days before at 18:00), and how many portions it can cook per day
 * (never above the type's maximum). A cutoff change counts after 24 hours.
 */

export default function CutoffCapacitySettings({ onBack, triggerToast }) {
  const { t: tr } = useTranslation("vendor");
  const dayText = (n) => (n === 0 ? tr("On the delivery day") : n === 1 ? tr("The day before") : tr("{{count}} days before", { count: n }));
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [days, setDays] = useState(0);
  const [time, setTime] = useState('');
  const [capacity, setCapacity] = useState('');
  const [saving, setSaving] = useState(false);

  const apply = (d) => {
    setData(d);
    if (d?.rules) {
      setDays(d.cutoff.daysBefore);
      setTime(d.cutoff.time);
      setCapacity(d.dailyCapacity ?? '');
    }
  };

  useEffect(() => {
    dmbVendorAPI.getTypeSettings()
      .then((res) => apply(res.data?.data))
      .catch((e) => setError(e?.response?.data?.message || tr("Could not load your cutoff settings")));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await dmbVendorAPI.updateTypeSettings({
        cutoff: { daysBefore: Number(days), time },
        dailyCapacity: capacity === '' ? null : Number(capacity)
      });
      apply(res.data?.data);
      triggerToast?.(tr("Cutoffs & capacity saved"));
    } catch (e) {
      triggerToast?.(e?.response?.data?.message || tr("Could not save"));
    } finally {
      setSaving(false);
    }
  };

  const resetDefault = async () => {
    setSaving(true);
    try {
      const res = await dmbVendorAPI.updateTypeSettings({ cutoff: null });
      apply(res.data?.data);
      triggerToast?.(tr("Cutoff reset to the default for your vendor type"));
    } catch (e) {
      triggerToast?.(e?.response?.data?.message || tr("Could not save"));
    } finally {
      setSaving(false);
    }
  };

  const typeLabel = { home_cook: tr("Home cook"), cloud_kitchen: tr("Cloud kitchen"), restaurant: tr("Restaurant"), catering: tr("Catering"), pantry_shop: tr("Pantry shop") };
  const rules = data?.rules;
  const dayOptions = rules ? Array.from({ length: rules.maxDays - rules.minDays + 1 }, (_, i) => rules.minDays + i) : [];
  // Cutoffs are platform wall-clock times: show them in the platform's zone, labelled when this device is elsewhere.
  const zoneCity = platformZoneCityIfDifferent();
  const withZone = (text) => (text && zoneCity ? `${text} ${tr("({{city}} time)", { city: zoneCity })}` : text);
  const fmt = (iso) => (iso ? withZone(formatPlatformDateTime(iso, getCurrentLanguage())) : '');

  return (
    <div className="space-y-5 animate-fadeIn text-left pt-2">
      <div className="flex items-center justify-between pb-3 mb-4 text-on-surface">
        <button onClick={onBack} className="flex items-center active:scale-95 transition-transform">
          <ArrowLeft />
        </button>
        <h2 className="text-[16px] font-semibold">{tr("Cutoffs & Capacity")}</h2>
        <div className="w-6"></div>
      </div>

      {error && <p className="text-[13px] text-error">{error}</p>}
      {!data && !error && <div className="flex justify-center py-10"><Loader2 className="animate-spin text-primary" /></div>}

      {data && !rules && (
        <p className="text-[13px] text-on-surface-variant">{tr("Cutoffs and capacity do not apply to pantry shops.")}</p>
      )}

      {data && rules && (
        <div className="space-y-5">
          <section className="p-4 bg-primary/5 border border-primary/15 rounded-2xl space-y-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-outline">{tr("Vendor type")}</p>
            <p className="text-[15px] font-bold text-on-surface flex items-center gap-2"><ChefHat className="w-4 h-4 text-primary" />{typeLabel[data.vendorType] || data.vendorType}</p>
            <p className="text-[12px] text-on-surface-variant">
              {tr("Orders lock: {{day}}, {{time}}. The earliest delivery a customer can still book with you is {{date}}.", { day: dayText(data.cutoffInForce.daysBefore), time: withZone(data.cutoffInForce.time), date: data.earliestOpenDate })}
            </p>
            <p className="text-[12px] text-on-surface-variant">
              {tr("Tomorrow's deliveries lock at {{time}}. Your forecast arrives at {{digest}} the evening before.", { time: fmt(data.tomorrowLocksAt), digest: data.eveningDigestTime })}
            </p>
            <p className="text-[12px] text-on-surface-variant">{tr("Commission: {{pct}}%", { pct: data.commissionPct })}</p>
          </section>

          <section className="space-y-3">
            <h3 className="text-[11px] font-bold text-outline uppercase tracking-wider flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" />{tr("Order cutoff")}</h3>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-[11px] font-semibold text-on-surface-variant">{tr("Day")}</span>
                <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={dayOptions.length === 1}
                  className="w-full h-11 px-3 rounded-lg border border-outline-variant bg-white text-[13px] disabled:bg-surface-container/30">
                  {dayOptions.map((n) => <option key={n} value={n}>{dayText(n)}</option>)}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="text-[11px] font-semibold text-on-surface-variant">{tr("Time")}</span>
                <input type="time" value={time} min={rules.earliestTime} max={rules.latestTime} onChange={(e) => setTime(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-outline-variant bg-white text-[13px]" />
              </label>
            </div>
            <p className="text-[11px] text-outline">
              {tr("Allowed for your type: {{from}} to {{to}}, between {{earliest}} and {{latest}}. Default: {{default}}.", {
                from: dayText(rules.minDays), to: dayText(rules.maxDays), earliest: rules.earliestTime, latest: rules.latestTime,
                default: `${dayText(rules.defaultCutoff.daysBefore)} ${rules.defaultCutoff.time}`
              })}
            </p>
            {data.pendingUntil && (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex gap-2">
                <Info className="w-4 h-4 shrink-0" />
                {tr("Your new cutoff applies from {{date}}. Until then the stricter of your old and new cutoff is used, so no locked delivery opens again.", { date: fmt(data.pendingUntil) })}
              </p>
            )}
            {!data.usesDefaultCutoff && (
              <button type="button" onClick={resetDefault} disabled={saving} className="text-[12px] font-semibold text-primary underline">
                {tr("Use the default cutoff for my vendor type")}
              </button>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-[11px] font-bold text-outline uppercase tracking-wider">{tr("Daily capacity")}</h3>
            <input type="number" min={1} max={rules.maxDailyCapacity} value={capacity} placeholder={String(rules.maxDailyCapacity)}
              onChange={(e) => setCapacity(e.target.value)}
              className="w-full h-11 px-3 rounded-lg border border-outline-variant bg-white text-[13px]" />
            <p className="text-[11px] text-outline">
              {tr("Total portions you can cook per day, all meals together (at most {{max}}). When a day is full, customers see \"Fully booked\" for that day. Now: {{now}} portions.", { max: rules.maxDailyCapacity, now: data.effectiveCapacity })}
            </p>
          </section>

          <button onClick={save} disabled={saving}
            className="w-full h-12 rounded-full bg-primary text-on-primary font-semibold text-[14px] flex items-center justify-center gap-2 disabled:opacity-60">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {tr("Save")}
          </button>
        </div>
      )}
    </div>
  );
}
