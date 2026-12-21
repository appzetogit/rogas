/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect } from 'react';
import { useRestaurantNotifications } from '../../Food/hooks/useRestaurantNotifications';
import { dmbVendorAPI } from '../../../services/api';
import { Bell, X, AlertTriangle, Activity, Clock, User, Phone, BadgeCheck, MapPin, ArrowRight, CheckCircle, BarChart, ChefHat, Truck } from 'lucide-react';
import useDeliverySlots, { pickCurrentSlot } from '../../../shared/hooks/useDeliverySlots';
import { useTranslation } from "react-i18next";
import { getCurrentLanguage } from "../../../shared/i18n";
import useMoney from "@/shared/payments/money";
import ScrollStickyBar from "../../../shared/components/ScrollStickyBar";
import { useNavigate } from 'react-router-dom';
import VendorAvatar, { getProfileImageUrl } from "./VendorAvatar";
import { platformDateStr, platformZoneCityIfDifferent } from "../../../shared/platform/platformTime";

export default function HomeDashboard({
  profile,
  orders,
  meals,
  transactions,
  onMarkAllReady,
  onNavigateToTab,
  onOpenSubView,
  subscriberCount,
  unreadNotifCount = 0,
  onOpenNotifications
}) {
  const { t } = useTranslation("vendor");
  const { acceptedBatch, clearAcceptedBatch } = useRestaurantNotifications();
  const [otpInput, setOtpInput] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [isTrackingDriver, setIsTrackingDriver] = useState(false);
  const [localBatch, setLocalBatch] = useState(null);

  const [timingConfig, setTimingConfig] = useState(null);
  const { slots: slotList } = useDeliverySlots();
  const navigate = useNavigate();

  // Order cutoff of this vendor's type (PRD §13.7): e.g. catering locks 2 days before at 18:00.
  const [typeSettings, setTypeSettings] = useState(null);
  useEffect(() => {
    if (profile?.vendorType === 'pantry_shop') return;
    dmbVendorAPI.getTypeSettings().then((res) => setTypeSettings(res.data?.data || null)).catch(() => {});
  }, [profile?.vendorType]);
  const cutoffDayText = (n) => (n === 0 ? t("On the delivery day") : n === 1 ? t("The day before") : t("{{count}} days before", { count: n }));

  // Today's earnings: the vendor's share (food + food VAT - commission) of today's DELIVERED orders, from the server.
  const { money } = useMoney();
  const [todayEarnings, setTodayEarnings] = useState({ loading: true, error: false, data: null });
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      dmbVendorAPI.getTodayEarnings()
        .then((res) => { if (!cancelled) setTodayEarnings({ loading: false, error: false, data: res.data }); })
        .catch(() => { if (!cancelled) setTodayEarnings((prev) => ({ loading: false, error: !prev.data, data: prev.data })); });
    load();
    const id = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Fetch admin timing config once on mount
  useEffect(() => {
    dmbVendorAPI.getTimingSettings()
      .then(res => {
        if (res?.data?.data) {
          setTimingConfig(res.data.data);
        }
      })
      .catch(() => { /* fail silently */ });
  }, []);

  const hhmmToMin = (str) => {
    if (!str) return null;
    const [h, m] = str.split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  };


  const getCurrentSlot = (config = timingConfig) => pickCurrentSlot(config, slotList);

  // Recover state if page was refreshed
  useEffect(() => {
    const checkActiveBatch = async () => {
      try {
        const todayStr = platformDateStr(0);
        const res = await dmbVendorAPI.getAssignedDriver(todayStr, getCurrentSlot());
        if (res.data?.success && res.data.batchId) {
          // Normalize to match what socket event expects
          setLocalBatch({
            batchId: res.data.batchId,
            driverName: res.data.driver?.name || null,
            driverPhone: res.data.driver?.phone || null,
            driverPhoto: res.data.driver?.profilePhoto || null,
            driverVehicle: res.data.driver?.vehicleNumber || null,
            totalOrders: res.data.boxCount || 0,
            otp: res.data.otp,
            status: res.data.batchStatus || null,
            deliveryDate: res.data.deliveryDate || null,
            slot: res.data.slot || getCurrentSlot(),
            etaMinutes: res.data.etaMinutes ?? null
          });
        } else {
          setLocalBatch(null);
        }
      } catch (err) {
        // Ignore, probably no active batch
      }
    };
    if (!acceptedBatch) checkActiveBatch();
  }, [acceptedBatch, timingConfig]);

  const displayBatch = acceptedBatch || localBatch;
  // A pickup of a later day (e.g. tomorrow's orders marked ready early in Testing Mode) shows its date next to the PIN.
  const batchDay = displayBatch?.deliveryDate ? String(displayBatch.deliveryDate).slice(0, 10) : null;
  const laterDay = batchDay && batchDay > platformDateStr(0)
    ? new Date(`${batchDay}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : null;

  const handleResendBatch = async () => {
    try {
      setIsResending(true);
      const todayStr = platformDateStr(0);
      const res = await dmbVendorAPI.resendBatch(todayStr, getCurrentSlot());
      if (res.data?.success) {
        alert(t("Request resent to delivery boys successfully!"));
      }
    } catch (err) {
      alert(err.response?.data?.message || t("Failed to resend request. Make sure you marked orders as ready."));
    } finally {
      setIsResending(false);
    }
  };

  const [isRegeneratingPin, setIsRegeneratingPin] = useState(false);
  const handleRegeneratePin = async () => {
    if (!displayBatch?.batchId || isRegeneratingPin) return;
    setIsRegeneratingPin(true);
    try {
      const res = await dmbVendorAPI.regenerateBatchPin(displayBatch.batchId);
      if (res.data?.success) setLocalBatch((prev) => (prev ? { ...prev, otp: res.data.otp } : prev));
    } catch (err) {
      alert(err.response?.data?.message || t("Could not generate a new PIN."));
    } finally {
      setIsRegeneratingPin(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!acceptedBatch || !otpInput) return;
    try {
      setIsVerifying(true);
      const res = await dmbVendorAPI.verifyBatchOtp(acceptedBatch.batchId, otpInput);
      if (res.data?.success) {
        alert(t("Batch verified and collected successfully!"));
        clearAcceptedBatch();
      }
    } catch (err) {
      alert("Verification failed: " + (err.response?.data?.message || err.message));
    } finally {
      setIsVerifying(false);
    }
  };

  const handleTrackDriver = async () => {
    try {
      setIsTrackingDriver(true);
      const todayStr = platformDateStr(0);
      const res = await dmbVendorAPI.getAssignedDriver(todayStr, getCurrentSlot());
      if (res.data?.success && res.data.driver) {
        const { lastLat, lastLng, name } = res.data.driver;
        if (lastLat && lastLng) {
          window.open(`https://www.google.com/maps?q=${lastLat},${lastLng}&z=16`, '_blank');
        } else {
          alert(t("Driver {{name}} has not shared their location yet.", { name }));
        }
      }
    } catch (err) {
      alert(t("Driver location not available yet. Please wait for them to go online."));
    } finally {
      setIsTrackingDriver(false);
    }
  };

  // Today's and tomorrow's real work: meal orders plus, for a pantry shop, pantry bag deliveries (each date + slot).
  const isPantryShop = profile?.vendorType === 'pantry_shop';
  const localDate = (offset) => platformDateStr(offset); // delivery days are platform days, not the device's
  const [dayStats, setDayStats] = useState(null);
  useEffect(() => {
    let alive = true;
    const day = async (offset) => {
      const date = localDate(offset);
      const [meals, pantry] = await Promise.all([
        dmbVendorAPI.getDailyOrders({ date }).then((r) => r.data?.orders || []).catch(() => []),
        isPantryShop ? dmbVendorAPI.getVendorPantryOrders({ date }).then((r) => r.data?.orders || []).catch(() => []) : Promise.resolve([]),
      ]);
      const live = meals.filter((o) => !['skipped', 'cancelled'].includes(o.status));
      return { meals: live, pantry };
    };
    const load = () => Promise.all([day(0), day(1)]).then(([today, tomorrow]) => { if (alive) setDayStats({ today, tomorrow }); });
    load();
    const id = setInterval(load, 60000);
    return () => { alive = false; clearInterval(id); };
  }, [isPantryShop]); // eslint-disable-line react-hooks/exhaustive-deps

  const totalOrders = dayStats ? dayStats.today.meals.length + dayStats.today.pantry.length : orders.length;
  const subsCount = dayStats ? dayStats.today.meals.filter((o) => o.orderType === 'subscription').length : 0;
  const oneTimeCount = dayStats ? dayStats.today.meals.filter((o) => o.orderType !== 'subscription').length + dayStats.today.pantry.length : 0;
  const tomorrowCount = dayStats ? dayStats.tomorrow.meals.length + dayStats.tomorrow.pantry.length : null;
  // Portions to cook tomorrow, from tomorrow's actual orders.
  const tomorrowPortions = Object.entries((dayStats?.tomorrow.meals || []).reduce((acc, o) => {
    (o.meals || []).forEach((m) => { const n = m.mealPlanName || m.name || t("Meal"); acc[n] = (acc[n] || 0) + (Number(m.quantity) || 1); });
    return acc;
  }, {}));
  const hour = new Date().getHours();
  const greeting = hour < 12 ? t("Good morning,") : hour < 17 ? t("Good afternoon,") : t("Good evening,");
  const displayName = String(profile?.name || profile?.restaurantName || profile?.ownerName || '').trim().split(' ')[0];

  return (
    <div className="flex-grow pt-0 md:pt-6 pb-20 md:pb-6 font-sans px-4 select-none max-w-7xl mx-auto w-full text-left">
      <ScrollStickyBar title={profile?.name || profile?.restaurantName || t("Dashboard")} />
      {/* Premium Hero Header Banner */}
      <div className="bg-gradient-to-r from-[#00604c] via-[#056f59] to-[#0a7e65] rounded-b-3xl rounded-t-none md:rounded-3xl p-6 md:p-8 text-white shadow-xl relative overflow-hidden mb-6 -mx-4 md:mx-0">
        {/* Decorative glows */}
        <div className="absolute right-0 top-0 w-64 h-64 bg-white/10 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />
        <div className="absolute left-1/3 bottom-0 w-32 h-32 bg-white/5 rounded-full blur-2xl pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
          {/* Greeting & Profile */}
          <div className="flex items-center justify-between w-full md:w-auto">
            <div className="flex items-center gap-3">
              <span className="bg-white/20 p-2.5 rounded-xl backdrop-blur-md inline-flex items-center justify-center">
                <ChefHat className="w-6 h-6 text-white" />
              </span>
              <div>
                <h1 className="text-xl md:text-2xl font-black tracking-tight">{greeting} {displayName}</h1>
                <p className="text-xs text-white/80 font-medium">{new Date().toLocaleDateString(getCurrentLanguage(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 ml-4">
              {onOpenNotifications && (
                <button
                  type="button"
                  onClick={onOpenNotifications}
                  className="relative w-10 h-10 rounded-full bg-white/20 hover:bg-white/30 backdrop-blur-md border border-white/30 text-white flex items-center justify-center shrink-0 cursor-pointer shadow-md transition-all active:scale-95"
                  aria-label={t("Notifications")}
                >
                  <Bell className="w-5 h-5" />
                  {unreadNotifCount > 0 && (
                    <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-red-400 ring-2 ring-[#056f59]" />
                  )}
                </button>
              )}
              {/* Profile Avatar button */}
              <div
                onClick={() => onNavigateToTab('profile')}
                className="w-10 h-10 md:w-11 md:h-11 rounded-full bg-white/20 hover:bg-white/30 backdrop-blur-md border border-white/30 text-white flex items-center justify-center font-bold text-sm overflow-hidden shrink-0 cursor-pointer shadow-md transition-all active:scale-95"
                title={t("Go to Profile")}
              >
                <VendorAvatar src={getProfileImageUrl(profile)} initials={profile?.avatarInitials} alt={t("Profile")} iconSize={18} />
              </div>
            </div>
          </div>

          {/* Stats Segment (Glassmorphic layout) */}
          <div className="grid grid-cols-3 gap-2 bg-white/10 backdrop-blur-md rounded-2xl p-4 border border-white/10 md:w-96 text-center">
            <div className="border-r border-white/10">
              <p className="text-2xl md:text-3xl font-extrabold text-white">{totalOrders || 0}</p>
              <p className="text-[10px] uppercase tracking-wider text-white/70 font-bold mt-0.5">{t("Today")}</p>
            </div>
            {isPantryShop ? (
              <>
                {/* A pantry shop has no meal subscribers: tomorrow's bags, and its order mode (ACM-126, admin-set, read-only). */}
                <div className="border-r border-white/10">
                  <p className="text-2xl md:text-3xl font-extrabold text-white">{tomorrowCount ?? 0}</p>
                  <p className="text-[10px] uppercase tracking-wider text-white/70 font-bold mt-0.5">{t("Tomorrow")}</p>
                </div>
                <div className="flex flex-col items-center justify-center">
                  <p className="text-[13px] md:text-sm font-extrabold text-white leading-8">{profile?.pantryOrderMode === 'ondemand' ? t("On-Demand") : t("Subscription")}</p>
                  <p className="text-[10px] uppercase tracking-wider text-white/70 font-bold mt-0.5">{t("Order mode")}</p>
                </div>
              </>
            ) : (
              <>
                <div className="border-r border-white/10">
                  <p className="text-2xl md:text-3xl font-extrabold text-white">{subscriberCount ?? subsCount}</p>
                  <p className="text-[10px] uppercase tracking-wider text-white/70 font-bold mt-0.5">{t("Subscribers")}</p>
                </div>
                <div>
                  <p className="text-2xl md:text-3xl font-extrabold text-white">{oneTimeCount || 0}</p>
                  <p className="text-[10px] uppercase tracking-wider text-white/70 font-bold mt-0.5">{t("One-time")}</p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Left Column (spans 2 on desktop) */}
        <div className="lg:col-span-2 space-y-5">
          {/* Driver status card */}
          <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-100 space-y-4 text-left transition-all hover:shadow-md duration-300">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-extrabold text-slate-400 uppercase tracking-widest">
                {t("NEXT PICKUP")}
              </h3>
              {displayBatch ? (
                displayBatch.status === 'collected' ? (
                  <span className="bg-blue-50 text-blue-700 border border-blue-100 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">
                    {t("Completed")}
                  </span>
                ) : (
                  <span className="bg-[#e6f7ed] text-[#116e32] border border-[#c2f0d5] px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">
                    {t("Incoming")}
                  </span>
                )
              ) : (
                <span className="bg-amber-50 text-amber-700 border border-amber-100 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider">
                  {t("Waiting for driver")}
                </span>
              )}
            </div>

            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full overflow-hidden flex-shrink-0 bg-slate-50 border-2 border-slate-100 shadow-sm flex items-center justify-center">
                {displayBatch?.driverPhoto ? (
                  <img alt={t("Driver")} className="w-full h-full object-cover" src={displayBatch.driverPhoto} />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-primary/5 text-primary">
                    <User className="w-6 h-6" />
                  </div>
                )}
              </div>
              <div className="flex-grow min-w-0">
                <p className="font-extrabold text-[14px] text-slate-800 leading-tight">
                  {displayBatch 
                    ? (displayBatch.status === 'collected'
                      ? t("Collected by {{driverName}}", { driverName: displayBatch.driverName || 'Driver' })
                      : (displayBatch.driverName 
                        ? (displayBatch.etaMinutes
                          ? t("Driver {{driverName}} is about {{count}} min away", { driverName: displayBatch.driverName, count: displayBatch.etaMinutes })
                          : t("Driver {{driverName}} is assigned", { driverName: displayBatch.driverName }))
                        : t("No driver assigned yet")))
                    : t("No driver assigned yet")}
                </p>
                <p className="text-[12px] text-slate-500 font-medium mt-0.5">
                  {displayBatch
                    ? (displayBatch.status === 'collected'
                      ? t("{{totalOrders}} boxes successfully collected", { totalOrders: displayBatch.totalOrders })
                      : t("{{totalOrders}} boxes ready to hand over", { totalOrders: displayBatch.totalOrders }))
                    : t("Waiting to assign batch")}
                </p>
                {displayBatch?.driverPhone && displayBatch.status !== 'collected' && (
                  <a
                    href={`tel:${displayBatch.driverPhone}`}
                    className="text-[12px] text-primary font-bold flex items-center gap-1 mt-1 hover:underline"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    {t("Call driver")}
                  </a>
                )}
              </div>
            </div>

            {/* Collection PIN slot */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              {displayBatch?.status === 'collected' ? (
                <div className="bg-blue-50/50 border border-blue-100 rounded-xl p-3 flex justify-between items-center transition-all">
                  <span className="text-[12px] text-blue-700 font-bold uppercase tracking-wider">{t("OTP Confirmed")}</span>
                  <BadgeCheck className="text-blue-600 w-6 h-6" />
                </div>
              ) : (
                <div className="bg-emerald-50/50 border border-emerald-100 rounded-xl p-3 flex justify-between items-center transition-all">
                  <span className="text-[12px] text-emerald-800 font-bold uppercase tracking-wider">
                    {t("Collection PIN")}
                    {laterDay && <span className="ml-1.5 normal-case font-semibold text-emerald-700">· {laterDay}</span>}
                  </span>
                  <span className="text-xl font-mono font-black tracking-widest text-emerald-800">
                    {displayBatch?.otp || t("Pending")}
                  </span>
                </div>
              )}
              
              <div className="flex flex-wrap justify-between items-center gap-2">
                <p className="text-[11px] text-slate-400 font-medium leading-normal basis-full">
                  {displayBatch?.status === 'collected'
                    ? t("All meal boxes have been handed over to the driver.")
                    : (displayBatch?.otp 
                        ? t("Share this PIN with the driver to confirm pickup.") 
                        : t("PIN will be available once orders are marked ready."))}
                </p>
                {displayBatch && displayBatch.status !== 'collected' && (
                  <button
                    onClick={handleTrackDriver}
                    disabled={isTrackingDriver}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-primary/20 text-primary font-bold text-[11px] rounded-lg shadow-xs hover:bg-primary/5 active:scale-95 transition-all cursor-pointer whitespace-nowrap"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    {isTrackingDriver ? t("Loading...") : t("Track Driver")}
                  </button>
                )}
                {displayBatch && displayBatch.status !== 'collected' && displayBatch.batchId && (
                  <button
                    onClick={handleRegeneratePin}
                    disabled={isRegeneratingPin}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-primary/20 text-primary font-bold text-[11px] rounded-lg shadow-xs hover:bg-primary/5 active:scale-95 transition-all cursor-pointer whitespace-nowrap disabled:opacity-60"
                  >
                    {isRegeneratingPin ? t("Generating...") : t("New PIN")}
                  </button>
                )}
                {!isPantryShop && displayBatch && displayBatch.status !== 'collected' && !displayBatch.driverName && (
                  <button
                    onClick={handleResendBatch}
                    disabled={isResending}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-white font-bold text-[11px] rounded-lg shadow-xs active:scale-95 transition-all cursor-pointer whitespace-nowrap disabled:opacity-60"
                  >
                    <Truck className="w-3.5 h-3.5" />
                    {isResending ? t("Sending request…") : t("Resend request")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right sidebar column (spans 1 column on desktop) */}
        <div className="space-y-5">
          {/* Today's Net Earnings display */}
          <div className="bg-white rounded-2xl p-4 shadow-xs border border-slate-100 flex justify-between items-center text-left hover:shadow-md transition-all duration-300">
            <div>
              <p className="text-[11px] text-slate-400 font-extrabold uppercase tracking-widest">{t("Today's Earnings")}</p>
              <p className="text-[10px] text-emerald-600 font-bold mt-0.5">
                {todayEarnings.data
                  ? t("{{count}} delivered · {{expected}} expected today", { count: todayEarnings.data.delivered.orders, expected: money(todayEarnings.data.expected.net, { compact: true }) })
                  : t("Updated live")}
              </p>
            </div>
            <p className="text-2xl font-black text-primary">
              {todayEarnings.loading ? '…' : todayEarnings.data ? money(todayEarnings.data.delivered.net, { compact: true }) : '—'}
            </p>
          </div>

          {/* Order cutoff card (vendor type rules) */}
          {typeSettings?.rules && (
            <button
              onClick={() => navigate('/vendor/profile?view=cutoffs')}
              className="w-full bg-white rounded-2xl p-4 shadow-xs border border-slate-100 text-left hover:shadow-md transition-all duration-300 space-y-1 cursor-pointer"
            >
              <p className="text-[11px] text-slate-400 font-extrabold uppercase tracking-widest flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" />{t("Order cutoff")}</p>
              <p className="text-[14px] font-black text-primary">{cutoffDayText(typeSettings.cutoffInForce.daysBefore)}, {typeSettings.cutoffInForce.time}{platformZoneCityIfDifferent() ? ` ${t("({{city}} time)", { city: platformZoneCityIfDifferent() })}` : ""}</p>
              <p className="text-[11px] text-slate-500 font-medium">
                {t("First day customers can still book: {{date}}. Capacity {{n}} portions/day.", { date: typeSettings.earliestOpenDate, n: typeSettings.effectiveCapacity })}
              </p>
            </button>
          )}

          {/* Tomorrow forecast card */}
          <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-100 space-y-4 text-left hover:shadow-md transition-all duration-300">
            <h3 className="text-[11px] font-extrabold text-slate-400 uppercase tracking-widest">
              {t("Tomorrow Forecast")}
            </h3>
            
            <div className="bg-slate-50 rounded-xl p-3 flex justify-between items-center border border-slate-100">
              <span className="text-[13px] text-slate-600 font-bold">{t("Expected orders:")}</span>
              <span className="text-lg font-black text-primary">{tomorrowCount ?? '…'}</span>
            </div>

            {/* Portions to cook tomorrow (meal kitchens only; a pantry shop packs items, see Orders) */}
            {!isPantryShop && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-slate-400 font-extrabold uppercase tracking-wider">{t("Required Portions")}</p>
                {tomorrowPortions.length === 0 ? (
                  <p className="text-[12px] text-slate-500 font-medium">{t("No meals ordered for tomorrow yet.")}</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {tomorrowPortions.map(([name, count]) => (
                      <span key={name} className="inline-flex items-center gap-1 px-2.5 py-1 bg-primary/5 text-primary border border-primary/10 rounded-lg text-[11px] font-bold">
                        <span className="text-primary-900 font-extrabold">{name}</span>
                        <span className="opacity-60 font-semibold">×</span>
                        <span className="text-primary-700 font-extrabold">{count}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            <button
              onClick={() => onNavigateToTab('Orders')}
              className="w-full flex items-center justify-center gap-1 py-2 border border-primary/20 text-primary font-bold text-[12px] rounded-xl hover:bg-primary/5 active:scale-95 transition-all cursor-pointer"
            >
              <span>{t("Open orders")}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

}