import React, { useState, useEffect, useMemo } from 'react';
import { ArrowLeft, MapPin, Receipt, X, ChevronDown, ChevronUp, Plus, Check } from 'lucide-react';
import { usePantryCart } from './PantryCartContext';
import { dmbCustomerAPI } from '@food/api';
import usePaymentMethods from '../../../shared/payments/usePaymentMethods';
import PaymentMethodPicker from '../../../shared/payments/PaymentMethodPicker';
import { continueHostedPayment, paymentRequestExtras } from '../../../shared/payments/api';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useTranslation } from "react-i18next";
import useMoney from "../../../shared/payments/money";
import useDeliverySlots from "../../../shared/hooks/useDeliverySlots";
import { getCurrentLanguage } from "@/shared/i18n";
import { useAddresses, addressTitle, addressLine } from "./amendment/addresses";
import { CouponBox } from "./amendment/coupon";

const formatDateForApi = (d) => {
  const offset = d.getTimezoneOffset();
  const normalized = new Date(d.getTime() - (offset * 60 * 1000));
  return normalized.toISOString().split('T')[0];
};

const generateDates = () => {
  const dates = [];
  const today = new Date();
  for (let i = 0; i < 14; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() + i);
    dates.push(d);
  }
  return dates;
};

// ─── Helper: Date Chip Row ───────────────────────────────────────────────────
function DateChips({ dates, selectedDates, onToggle, disabledDates = [] }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1" style={{ scrollbarWidth: 'none' }}>
      {dates.map((d, i) => {
        const apiDate = formatDateForApi(d);
        const isSelected = selectedDates.includes(apiDate);
        const isDisabled = disabledDates.includes(apiDate) && !isSelected;
        const day = d.toLocaleDateString(getCurrentLanguage(), { weekday: 'narrow' });
        const dateNum = d.getDate();
        return (
          <button
            key={i}
            onClick={() => !isDisabled && onToggle(apiDate)}
            disabled={isDisabled}
            className={`flex flex-col items-center justify-center min-w-[54px] h-[68px] rounded-[14px] transition-all flex-shrink-0 ${isDisabled ? 'opacity-35 cursor-not-allowed ' : ''}${isSelected ? 'bg-[#1F7A63] text-white shadow-[0_6px_16px_rgba(31,122,99,0.3)]' : 'bg-[#f6f8f7] border border-[#e4e2e1]/50 text-[#6e7a74] hover:bg-[#eef0ec]'
              }`}
          >
            <span className={`text-[10px] font-medium uppercase tracking-widest ${isSelected ? 'text-white/90' : 'text-[#a1a8a5]'}`}>{day}</span>
            <span className={`text-[16px] font-semibold mt-0.5 ${isSelected ? 'text-white' : 'text-[#1b1c1c]'}`}>{dateNum}</span>
          </button>
        );
      })}
    </div>
  );
}

export function PantryCheckoutScreen() {
  const { t } = useTranslation("customer");
  const navigate = useNavigate();
  const { cart, updateItemDates, updateItemSlots, addItem, removeItem } = usePantryCart();

  const [dates] = useState(generateDates);
  // Global dates — applied to items that have no custom dates
  const [globalDates, setGlobalDates] = useState([formatDateForApi(new Date())]);
  // Global slots (the first slot the platform offers, once they are loaded)
  const [globalSlots, setGlobalSlots] = useState([]);
  const [loading, setLoading] = useState(false);
  const methods = usePaymentMethods({ vendorId: cart?.vendorId });
  const { money } = useMoney({ vendorId: cart?.vendorId });
  // The admin's delivery slots (not a fixed list): the server refuses slots the platform does not run.
  const { offeredSlots, label: slotName, window: slotWindow } = useDeliverySlots();
  // Delivery goes to one of the customer's saved addresses (pinned and zone-checked), the same book subscriptions use.
  const { addresses, loading: addressesLoading } = useAddresses();
  const [addressId, setAddressId] = useState("");
  const [showAddressPicker, setShowAddressPicker] = useState(false);
  const selectedAddress = addresses.find((a) => String(a._id) === String(addressId)) || null;
  const [customerNote, setCustomerNote] = useState("");
  // Which items' date pickers are expanded
  const [expandedItemIds, setExpandedItemIds] = useState([]);
  // ACM-126: the admin sets each pantry shop to On-Demand (one delivery per order) or Subscription (repeat days).
  const [orderMode, setOrderMode] = useState("subscription");
  const onDemand = orderMode === "ondemand";

  useEffect(() => {
    if (!cart?.vendorId) return undefined;
    let alive = true;
    dmbCustomerAPI.getVendorPricingConfig(cart.vendorId)
      .then((res) => { if (alive) setOrderMode(res.data?.orderMode || "subscription"); })
      .catch(() => {});
    return () => { alive = false; };
  }, [cart?.vendorId]);

  // Slots whose booking already closed (drivers are planned or the slot has started): the server refuses them.
  const [closed, setClosed] = useState({});
  useEffect(() => {
    let alive = true;
    dmbCustomerAPI.pantryClosedSlots()
      .then((res) => { if (alive) setClosed(res.data?.closed || {}); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const isClosed = (dateStr, slotKey) => (closed[dateStr] || []).includes(slotKey);
  // A day is closed when every slot the platform offers is closed on it.
  const closedDates = useMemo(
    () => (offeredSlots.length ? Object.keys(closed).filter((d) => offeredSlots.every((s) => isClosed(d, s.key))) : []),
    [closed, offeredSlots], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Keep the default schedule bookable: drop closed days (fall back to the first open day) and closed slots.
  useEffect(() => {
    if (!closedDates.length && !Object.keys(closed).length) return;
    setGlobalDates((prev) => {
      const open = prev.filter((d) => !closedDates.includes(d));
      if (open.length) return open.length === prev.length ? prev : open;
      const first = dates.map(formatDateForApi).find((d) => !closedDates.includes(d));
      return first ? [first] : prev;
    });
  }, [closedDates]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!offeredSlots.length) return;
    setGlobalSlots((prev) => {
      const open = prev.filter((k) => !globalDates.some((d) => isClosed(d, k)));
      if (open.length) return open.length === prev.length ? prev : open;
      const first = offeredSlots.find((s) => !globalDates.some((d) => isClosed(d, s.key)));
      return first ? [first.key] : prev;
    });
  }, [globalDates, closed, offeredSlots]); // eslint-disable-line react-hooks/exhaustive-deps

  // On-demand: one day and one slot for the whole cart, no per-item schedules.
  useEffect(() => {
    if (!onDemand) return;
    setGlobalDates((prev) => prev.slice(0, 1));
    setGlobalSlots((prev) => prev.slice(0, 1));
    setExpandedItemIds([]);
  }, [onDemand]);

  useEffect(() => {
    if (!cart || cart.items.length === 0) navigate('/user/plans');
  }, [cart, navigate]);

  useEffect(() => {
    if (addressId || !addresses.length) return;
    setAddressId(String((addresses.find((a) => a.isDefault) || addresses[0])._id));
  }, [addresses, addressId]);

  useEffect(() => {
    if (!offeredSlots.length) return;
    setGlobalSlots((prev) => {
      const keep = prev.filter((k) => offeredSlots.some((s) => s.key === k));
      return keep.length ? keep : [offeredSlots[0].key];
    });
  }, [offeredSlots]);

  // ─── Date helpers ────────────────────────────────────────────────────────────
  const toggleGlobalDate = (dateStr) => {
    if (onDemand) { setGlobalDates([dateStr]); return; }
    setGlobalDates(prev => {
      if (prev.includes(dateStr)) {
        if (prev.length === 1) { toast.error(t("At least one date required.")); return prev; }
        return prev.filter(d => d !== dateStr);
      }
      return [...prev, dateStr];
    });
  };

  const toggleItemDate = (itemId, dateStr) => {
    const item = cart.items.find(i => i.pantryItemId === itemId);
    if (!item) return;
    const current = item.deliveryDates && item.deliveryDates.length > 0 ? item.deliveryDates : [...globalDates];
    let next;
    if (current.includes(dateStr)) {
      if (current.length === 1) { toast.error(t("At least one date required.")); return; }
      next = current.filter(d => d !== dateStr);
    } else {
      next = [...current, dateStr];
    }
    updateItemDates(itemId, next);
  };

  const resetItemDates = (itemId) => {
    updateItemDates(itemId, []); // back to global
  };

  // ─── Slot helper ─────────────────────────────────────────────────────────────
  const toggleItemSlot = (itemId, slotId) => {
    const item = cart.items.find(i => i.pantryItemId === itemId);
    if (!item) return;
    const current = item.deliverySlots && item.deliverySlots.length > 0 ? item.deliverySlots : [...globalSlots];
    let next;
    if (current.includes(slotId)) {
      if (current.length === 1) { toast.error(t("At least one slot required.")); return; }
      next = current.filter(s => s !== slotId);
    } else {
      next = [...current, slotId];
    }
    updateItemSlots(itemId, next);
  };

  const resetItemSlots = (itemId) => {
    updateItemSlots(itemId, []); // back to global
  };

  const getItemDates = (item) =>
    !onDemand && item.deliveryDates && item.deliveryDates.length > 0 ? item.deliveryDates : globalDates;

  const getItemSlots = (item) =>
    !onDemand && item.deliverySlots && item.deliverySlots.length > 0 ? item.deliverySlots : globalSlots;

  // Items grouped by identical days + slots: one pending order per group, exactly what checkout sends.
  const groups = useMemo(() => {
    const byKey = {};
    (cart?.items || []).forEach((item) => {
      const itemDates = getItemDates(item);
      const itemSlots = getItemSlots(item);
      const key = [...itemDates].sort().join(',') + '|' + [...itemSlots].sort().join(',');
      if (!byKey[key]) byKey[key] = { deliveryDates: itemDates, deliverySlots: itemSlots, items: [] };
      byKey[key].items.push({ pantryItemId: item.pantryItemId, quantity: item.quantity });
    });
    return Object.values(byKey);
  }, [cart, globalDates, globalSlots, onDemand]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Price: the server's quote ───────────────────────────────────────────────
  // The server prices the cart (no second fee for a delivery the customer already has coming, cross-zone surcharges,
  // VAT); the screen shows that price and checkout charges exactly it.
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  // Coupon: priced by the server on the items (before VAT); a code that cannot be used is explained and left out.
  const [couponCode, setCouponCode] = useState("");
  const [couponResult, setCouponResult] = useState(null);
  const quoteBody = useMemo(
    () => JSON.stringify({ vendorId: cart?.vendorId, groups, addressId: addressId || undefined }),
    [cart?.vendorId, groups, addressId],
  );
  const canQuote = Boolean(cart?.vendorId) && groups.length > 0 && groups.every((g) => g.deliverySlots.length && g.deliveryDates.length);
  const loadQuote = (code) => dmbCustomerAPI.quotePantryCart({ ...JSON.parse(quoteBody), couponCode: code || undefined });
  useEffect(() => {
    // An incomplete schedule has no price: drop the old one so Pay cannot use it.
    if (!canQuote) { setQuote(null); setQuoteError(""); return undefined; }
    let alive = true;
    setQuoting(true);
    const timer = setTimeout(async () => {
      try {
        const res = await loadQuote(couponCode);
        if (!alive) return;
        const q = res.data?.quote || null;
        setQuote(q);
        setQuoteError("");
        setCouponResult(couponCode ? { valid: true, code: q?.coupon?.code || couponCode, discount: q?.coupon?.discount || 0 } : null);
      } catch (err) {
        if (!alive) return;
        if (couponCode && String(err?.response?.data?.code || "").startsWith("COUPON")) {
          setCouponResult({ valid: false, code: couponCode, message: err?.response?.data?.message });
          try {
            const res = await loadQuote("");
            if (alive) { setQuote(res.data?.quote || null); setQuoteError(""); }
          } catch (e2) {
            if (alive) { setQuote(null); setQuoteError(e2?.response?.data?.message || t("Could not price your cart. Please try again.")); }
          }
        } else {
          setQuote(null);
          setQuoteError(err?.response?.data?.message || t("Could not price your cart. Please try again."));
        }
      } finally {
        if (alive) setQuoting(false);
      }
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [quoteBody, canQuote, couponCode]); // eslint-disable-line react-hooks/exhaustive-deps

  const deliveriesOf = (item) => new Set(getItemDates(item)).size * new Set(getItemSlots(item)).size;
  const lineTotal = (item) => {
    const line = quote?.lines?.find((l) => l.ref === String(item.pantryItemId));
    return line ? line.total : item.price * item.quantity * deliveriesOf(item);
  };
  const uniqueDates = new Set();
  const uniqueSlots = new Set();
  (cart?.items || []).forEach((item) => {
    getItemDates(item).forEach((d) => uniqueDates.add(d));
    getItemSlots(item).forEach((sl) => uniqueSlots.add(sl));
  });
  const totalDeliveryDays = uniqueDates.size;
  const totalDeliverySlots = uniqueSlots.size;

  // ─── Payment & Grouped Order Placement ───────────────────────────────────────
  const handlePayment = async () => {
    if (!selectedAddress) { toast.error(t("Please select a delivery address.")); return; }
    if (!quote) return;

    setLoading(true);
    try {
      // One request creates every group's order and ONE payment for the whole cart. The server prices the cart again and
      // refuses a different total than the one shown (PRICE_CHANGED), so the customer always pays what they saw.
      const res = await dmbCustomerAPI.createPantryCheckout({
        vendorId: cart.vendorId,
        groups,
        addressId: selectedAddress._id,
        customerNote: customerNote.trim() || undefined,
        couponCode: couponResult?.valid ? couponCode : undefined,
        expectedTotal: quote.total,
        ...paymentRequestExtras({ provider: methods.selected, returnPath: '/user/orders', cancelPath: '/user/pantry-checkout' }),
      });
      if (!res.data?.success) throw new Error(res.data?.message || 'Failed to create order');

      // Przelewy24 / Stripe: continue on the provider's page. The webhook marks the orders paid; the return page
      // brings the customer back and the cart is cleared there.
      const { redirected } = await continueHostedPayment(res.data.payment, { panel: 'user' });
      if (redirected) return;

      // No hosted page came back: the server offered no payment method this screen can open.
      toast.error(t("This payment method is not available. Please choose another one."));
    } catch (err) {
      console.error(err);
      if (err?.response?.data?.code === 'PRICE_CHANGED') {
        loadQuote().then((r) => setQuote(r.data?.quote || null)).catch(() => {});
        toast.error(t("The price has changed. Please review the new total and pay again."));
      } else {
        toast.error(err.response?.data?.message || t("Payment initiation failed."));
      }
    } finally {
      setLoading(false);
    }
  };

  if (!cart || cart.items.length === 0) return null;

  return (
    <div className="flex flex-col min-h-screen bg-[#F5F5F0] pb-[220px]">
      {/* Header */}
      <div className="sticky top-0 z-20 bg-white border-b border-[#e4e2e1]/60 px-5 pt-6 pb-4 flex items-center justify-center relative">
        <button onClick={() => navigate(-1)} className="absolute left-5 p-2 -ml-2 text-[#1F7A63] active:scale-95 transition-transform flex items-center justify-center">
          <ArrowLeft className="w-6 h-6" strokeWidth={2.5} />
        </button>
        <h1 className="text-[18px] font-extrabold text-[#1F7A63] tracking-wide uppercase">{t("Checkout")}</h1>
      </div>

      <div className="px-5 space-y-6 mt-6">

        {/* ── DEFAULT SCHEDULE (items without their own schedule) ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50 space-y-4">
          <h2 className="text-[16px] font-extrabold text-[#1b1c1c]">{t("Delivery schedule")}</h2>
          {onDemand && (
            <p className="text-[12px] font-semibold text-[#1F7A63] bg-[#eef0ec] rounded-xl px-3 py-2">{t("This shop takes on-demand orders: one delivery day and one slot per order.")}</p>
          )}
          <div>
            <p className="text-[12px] font-extrabold text-[#1b1c1c] uppercase tracking-wide mb-2">{t("Delivery Dates")}</p>
            <DateChips dates={dates} selectedDates={globalDates} onToggle={toggleGlobalDate} disabledDates={closedDates} />
          </div>
          <div>
            <p className="text-[12px] font-extrabold text-[#1b1c1c] uppercase tracking-wide mb-2">{t("Delivery Slots")}</p>
            <div className="flex flex-wrap gap-2">
              {offeredSlots.map((slotObj) => {
                const on = globalSlots.includes(slotObj.key);
                const slotClosed = !on && globalDates.some((d) => isClosed(d, slotObj.key));
                return (
                  <button
                    key={slotObj.key}
                    disabled={slotClosed}
                    title={slotClosed ? t("Orders for this slot are closed on a selected day") : undefined}
                    onClick={() => setGlobalSlots((prev) => (onDemand ? [slotObj.key] : on ? (prev.length === 1 ? prev : prev.filter((k) => k !== slotObj.key)) : [...prev, slotObj.key]))}
                    className={`px-3 py-2 rounded-xl text-[12px] font-bold transition-all ${slotClosed ? 'opacity-35 cursor-not-allowed ' : ''}${on ? 'bg-[#1F7A63] text-white shadow-sm' : 'bg-white border border-[#e4e2e1] text-[#6e7a74]'}`}
                  >
                    {slotName(slotObj.key)}{slotWindow(slotObj.key) ? ` · ${slotWindow(slotObj.key)}` : ""}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* ── ITEMS with per-item date override ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50">
          <h2 className="text-[16px] font-extrabold text-[#1b1c1c] mb-4 flex items-center gap-2">
            <Receipt className="text-[18px] text-primary" />
            {t("Items & Schedules")}
          </h2>
          <div className="space-y-4">
            {cart.items.map(item => {
              const resolvedDates = getItemDates(item);
              const resolvedSlots = getItemSlots(item);
              const hasCustomDates = !onDemand && ((item.deliveryDates && item.deliveryDates.length > 0) || (item.deliverySlots && item.deliverySlots.length > 0));
              const hasCustomDateList = item.deliveryDates && item.deliveryDates.length > 0;
              const hasCustomSlots = item.deliverySlots && item.deliverySlots.length > 0;
              const isExpanded = expandedItemIds.includes(item.pantryItemId);

              return (
                <div key={item.pantryItemId} className="rounded-2xl border border-[#ebebeb] overflow-hidden bg-white">

                  {/* ── Top Row: Title | Price | Expand ── */}
                  <div className="flex items-center px-4 py-3 gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-bold text-[#1b1c1c] truncate">{item.title}</p>
                      <p className="text-[11px] mt-0.5">
                        {hasCustomDates
                          ? <span className="text-[#1F7A63] font-semibold">{t("Custom Schedule")}</span>
                          : <span className="text-[#a0a8a5]">{t("Global Schedule")}</span>
                        }
                      </p>
                    </div>

                    {/* Price for all of this item's own deliveries */}
                    <span className="font-extrabold text-[14px] text-[#1F7A63] shrink-0 text-right">
                      {money(lineTotal(item))}
                      <span className="block text-[10px] font-semibold text-[#a0a8a5]">{t("Deliveries: {{count}}", { count: deliveriesOf(item) })}</span>
                    </span>

                    {!onDemand && (
                    <button
                      onClick={() => setExpandedItemIds(prev =>
                        prev.includes(item.pantryItemId)
                          ? prev.filter(id => id !== item.pantryItemId)
                          : [...prev, item.pantryItemId]
                      )}
                      className="w-8 h-8 rounded-full bg-[#f5f5f0] flex items-center justify-center shrink-0 active:scale-90 transition-transform"
                    >
                      {isExpanded
                        ? <ChevronUp className="w-4 h-4 text-[#1F7A63]" />
                        : <ChevronDown className="w-4 h-4 text-[#9a9a9a]" />}
                    </button>
                    )}
                  </div>

                  {/* ── Qty Stepper row (always visible) ── */}
                  <div className="flex items-center justify-between px-4 pb-3">
                    <span className="text-[12px] text-[#a0a8a5]">{t("{{price}} / unit", { price: money(item.price) })}</span>
                    <div className="flex items-center gap-2 bg-[#f5f5f0] rounded-full px-3 py-1">
                      <button
                        onClick={() => removeItem(item.pantryItemId)}
                        className="w-6 h-6 rounded-full bg-white flex items-center justify-center text-[#1F7A63] font-bold text-[16px] shadow-sm active:scale-90 transition-transform"
                      >−</button>
                      <span className="text-[14px] font-extrabold text-[#1b1c1c] min-w-[20px] text-center">{item.quantity}</span>
                      <button
                        onClick={() => addItem({ _id: item.pantryItemId, title: item.title, price: item.price }, cart.vendorId)}
                        className="w-6 h-6 rounded-full bg-[#1F7A63] flex items-center justify-center text-white font-bold text-[16px] shadow-sm active:scale-90 transition-transform"
                      >+</button>
                    </div>
                  </div>

                  {/* ── Expanded: Dates + Slots ── */}
                  {isExpanded && !onDemand && (
                    <div className="border-t border-[#f0f0f0] bg-[#fafaf9] px-4 pt-4 pb-5 space-y-5">
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-[12px] font-extrabold text-[#1b1c1c] uppercase tracking-wide">{t("Delivery Dates")}</p>
                          {hasCustomDateList && (
                            <button onClick={() => resetItemDates(item.pantryItemId)} className="text-[11px] text-[#1F7A63] font-semibold">{t("Reset")}</button>
                          )}
                        </div>
                        <DateChips
                          dates={dates}
                          selectedDates={resolvedDates}
                          onToggle={(d) => toggleItemDate(item.pantryItemId, d)}
                          disabledDates={closedDates}
                        />
                      </div>

                      <div className="h-px bg-[#ebebeb]" />

                      <div>
                        <div className="flex items-center justify-between mb-3">
                          <p className="text-[12px] font-extrabold text-[#1b1c1c] uppercase tracking-wide">{t("Delivery Slots")}</p>
                          {hasCustomSlots && (
                            <button onClick={() => resetItemSlots(item.pantryItemId)} className="text-[11px] text-[#1F7A63] font-semibold">{t("Reset")}</button>
                          )}
                        </div>
                        <div className="flex flex-col gap-2">
                          {offeredSlots.map(slotObj => (
                            <button
                              key={slotObj.key}
                              onClick={() => toggleItemSlot(item.pantryItemId, slotObj.key)}
                              className={`w-full py-2.5 rounded-xl text-[13px] font-bold transition-all ${
                                resolvedSlots.includes(slotObj.key)
                                  ? 'bg-[#1F7A63] text-white shadow-sm'
                                  : 'bg-white border border-[#e4e2e1] text-[#6e7a74]'
                              }`}
                            >
                              {slotName(slotObj.key)}{slotWindow(slotObj.key) ? ` (${slotWindow(slotObj.key)})` : ""}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ── ADDRESS (saved address book) ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50">
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-[16px] font-extrabold text-[#1b1c1c] flex items-center gap-2">
              <MapPin className="text-[18px] text-primary" />
              {t("Delivery Address")}
            </h2>
            {addresses.length > 0 && (
              <button onClick={() => setShowAddressPicker(true)} className="text-[#1F7A63] text-[11px] font-extrabold tracking-widest uppercase hover:underline">
                {t("Change")}
              </button>
            )}
          </div>
          {addressesLoading ? (
            <div className="h-16 rounded-2xl bg-[#eef0ec] animate-pulse" />
          ) : selectedAddress ? (
            <div className="bg-[#eef0ec] rounded-2xl p-4">
              <p className="text-[14px] font-bold text-[#1b1c1c]">{addressTitle(selectedAddress, t)}</p>
              <p className="text-[13px] text-[#6e7a74] mt-1 line-clamp-2">{addressLine(selectedAddress)}</p>
            </div>
          ) : (
            <button onClick={() => navigate('/user/addresses')} className="w-full py-3 border-2 border-dashed border-primary/30 rounded-2xl text-primary font-bold text-[14px] flex items-center justify-center gap-2">
              <Plus className="w-4 h-4" /> {t("Add a delivery address")}
            </button>
          )}
        </div>

        {/* ── NOTE ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50 space-y-2">
          <h2 className="text-[16px] font-extrabold text-[#1b1c1c]">{t("Note for the shop and driver (optional)")}</h2>
          <textarea
            value={customerNote}
            onChange={(e) => setCustomerNote(e.target.value.slice(0, 300))}
            rows={3}
            maxLength={300}
            placeholder={t("E.g. gate code, where to leave the bag, allergies")}
            className="w-full bg-[#f9f9f7] border border-[#e4e2e1] rounded-xl px-4 py-3 text-[14px] focus:outline-none focus:border-primary resize-none"
          />
        </div>

        {/* ── PRICING SUMMARY (server quote) ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50">
          <h2 className="text-[16px] font-extrabold text-[#1b1c1c] mb-3">{t("Price Summary")}</h2>
          {quoteError ? (
            <p className="text-[13px] text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{quoteError}</p>
          ) : !canQuote ? (
            <p className="text-[13px] text-[#6e7a74] bg-[#f6f8f7] rounded-xl px-3 py-2">{t("Choose a delivery day and slot to see the price.")}</p>
          ) : !quote ? (
            <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="h-4 bg-[#eef0ec] rounded animate-pulse" />)}</div>
          ) : (
            <div className={`space-y-2 ${quoting ? "opacity-60" : ""}`}>
              <div className="flex justify-between text-[14px] text-[#6e7a74]">
                <span>{t("Items Total")}</span>
                <span className="font-semibold text-[#1b1c1c]">{money(quote.itemsTotal)}</span>
              </div>
              {quote.coupon?.discount > 0 && (
                <div className="flex justify-between text-[14px] text-emerald-700">
                  <span>{t("Coupon {{code}}", { code: quote.coupon.code })}</span>
                  <span className="font-semibold">−{money(quote.coupon.discount)}</span>
                </div>
              )}
              {quote.foodVatPercent > 0 && (
                <div className="flex justify-between text-[14px] text-[#6e7a74]">
                  <span>{t("Food VAT ({{foodVatPercent}}%)", { foodVatPercent: quote.foodVatPercent })}</span>
                  <span className="font-semibold text-[#1b1c1c]">{money(quote.foodVatAmount)}</span>
                </div>
              )}
              {quote.deliveryFee > 0 && (
                <div className="flex justify-between text-[14px] text-[#6e7a74]">
                  <span>{t("Delivery Fee (deliveries: {{count}})", { count: quote.deliveries })}</span>
                  <span className="font-semibold text-[#1b1c1c]">{money(quote.deliveryFee)}</span>
                </div>
              )}
              {quote.crossZoneSurcharge > 0 && (
                <div className="flex justify-between text-[14px] text-[#6e7a74]">
                  <span>{t("Cross-zone delivery")}</span>
                  <span className="font-semibold text-[#1b1c1c]">{money(quote.crossZoneSurcharge)}</span>
                </div>
              )}
              {quote.deliveryVatAmount > 0 && (
                <div className="flex justify-between text-[14px] text-[#6e7a74]">
                  <span>{t("Delivery VAT ({{pct}}%)", { pct: quote.deliveryVatPercent })}</span>
                  <span className="font-semibold text-[#1b1c1c]">{money(quote.deliveryVatAmount)}</span>
                </div>
              )}
              {quote.platformFee > 0 && (
                <div className="flex justify-between text-[14px] text-[#6e7a74]">
                  <span>{t("Platform Fee")}</span>
                  <span className="font-semibold text-[#1b1c1c]">{money(quote.platformFee)}</span>
                </div>
              )}
              <div className="h-[1px] bg-[#f0f0f0] my-1" />
              <div className="flex justify-between text-[16px] font-extrabold text-[#1b1c1c]">
                <span>{t("Grand Total")}</span>
                <span className="text-primary">{money(quote.total)}</span>
              </div>
            </div>
          )}
          {canQuote && (
            <div className="mt-3">
              <CouponBox
                zoneId={selectedAddress?.zoneId}
                code={couponCode}
                result={couponResult}
                busy={quoting && Boolean(couponCode)}
                money={money}
                onApply={(c) => setCouponCode(c)}
                onRemove={() => { setCouponCode(""); setCouponResult(null); }}
              />
            </div>
          )}
        </div>

        {/* ── PAYMENT ── */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-[#e4e2e1]/50">
          <h2 className="text-[16px] font-extrabold text-[#1b1c1c] mb-3">{t("Payment")}</h2>
          <PaymentMethodPicker
            providers={methods.providers}
            selected={methods.selected}
            onSelect={methods.setSelected}
            loading={methods.loading}
            error={methods.error}
          />
        </div>

      </div>

      {/* ── Saved address picker ── */}
      {showAddressPicker && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end md:items-center justify-center" onClick={() => setShowAddressPicker(false)}>
          <div className="bg-white rounded-t-3xl md:rounded-3xl w-full max-w-md max-h-[75vh] flex flex-col shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-[#f0eded] flex justify-between items-center">
              <h2 className="text-[17px] font-extrabold text-[#1b1c1c]">{t("Deliver to")}</h2>
              <button onClick={() => setShowAddressPicker(false)} className="w-8 h-8 rounded-full bg-[#f5f5f0] flex items-center justify-center"><X className="w-4 h-4" /></button>
            </div>
            <div className="overflow-y-auto overscroll-contain p-4 space-y-2">
              {addresses.map((a) => {
                const active = String(a._id) === String(addressId);
                return (
                  <button
                    key={a._id}
                    onClick={() => { setAddressId(String(a._id)); setShowAddressPicker(false); }}
                    className={`w-full text-left rounded-2xl p-4 border-2 flex items-start gap-3 ${active ? "border-[#1F7A63] bg-[#1F7A63]/5" : "border-[#e4e2e1]"}`}
                  >
                    <MapPin className="w-4 h-4 mt-0.5 text-[#1F7A63] shrink-0" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-[14px] font-bold">{addressTitle(a, t)}</span>
                      <span className="block text-[12px] text-[#6e7a74] line-clamp-2">{addressLine(a)}</span>
                    </span>
                    {active && <Check className="w-4 h-4 text-[#1F7A63] shrink-0" />}
                  </button>
                );
              })}
              <button onClick={() => navigate('/user/addresses')} className="w-full rounded-2xl p-3 border-2 border-dashed border-primary/30 text-primary font-bold text-[13px] flex items-center justify-center gap-2">
                <Plus className="w-4 h-4" /> {t("Add a new address")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Sticky Bottom Bar ── */}
      <div className="fixed bottom-0 left-0 right-0 md:left-64 md:right-auto md:w-[calc(100%_-_16rem)] max-w-[480px] mx-auto bg-white px-5 py-4 border-t border-[#f0f0f0] shadow-[0_-12px_24px_rgba(0,0,0,0.06)] z-20">
        <div className="flex justify-between items-center mb-4">
          <div>
            <p className="text-[12px] text-[#6e7a74] font-medium">{t("Total for {{days}} · {{slots}}", { days: t("{{count}} Day", { count: totalDeliveryDays }), slots: t("{{count}} slot", { count: totalDeliverySlots }) })}</p>
            <p className="text-[11px] text-[#1F7A63] font-bold mt-0.5">{quote?.foodVatPercent > 0 ? t("Includes {{foodVatAmount}} Food VAT", { foodVatAmount: money(quote.foodVatAmount) }) : t("All charges included")}</p>
          </div>
          <span className="text-[24px] font-extrabold text-[#1b1c1c]">{quote ? money(quote.total) : "—"}</span>
        </div>
        <button
          onClick={handlePayment}
          disabled={loading || !selectedAddress || !quote || quoting || Boolean(quoteError) || methods.loading || !methods.providers.length}
          className="w-full h-[54px] bg-[#1F7A63] hover:bg-[#155a49] disabled:bg-[#bec9c3] disabled:text-white/70 text-white rounded-[14px] font-extrabold text-[16px] shadow-[0_8px_24px_rgba(31,122,99,0.25)] active:scale-[0.98] transition-all flex items-center justify-center gap-2"
        >
          {loading ? (
            <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
          ) : (
            <>{t("Pay & Order")} <ArrowLeft className="w-5 h-5 rotate-180 ml-1" /></>
          )}
        </button>
      </div>
    </div>
  );
}
