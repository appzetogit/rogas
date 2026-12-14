import { Bell, ShoppingBag, DollarSign, Star, Navigation, Wallet, HeartHandshake, Gift, CalendarCheck, ChevronRight } from "lucide-react";
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { deliveryAPI, dmbDeliveryAPI } from "@food/api";
import { pendingAssignments } from "../components/ShiftAssignmentPrompt";
import { useTranslation } from "react-i18next";
import { PromotionBars } from "./PromotionBars";
import { HubTasks } from "./HubTasks";
import useDriverMoney from "../hooks/useDriverMoney";

const DashboardHome = ({
  stats,
  toggleOnline,
  activeOrder,
  onNavigateToPickup
}) => {
  const { t } = useTranslation("driver");
  const { money } = useDriverMoney();
  const navigate = useNavigate();
  const [addons, setAddons] = useState([]);
  const [pendingShiftCount, setPendingShiftCount] = useState(0);

  useEffect(() => {
    dmbDeliveryAPI.getShifts()
      .then((res) => setPendingShiftCount(pendingAssignments(res?.data?.data?.shifts).length))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const fetchAddons = async () => {
      try {
        const res = await deliveryAPI.getActiveEarningAddons();
        if (res?.data?.success) {
          setAddons(res.data.data?.offers || []);
        }
      } catch (err) {
        console.error("Error fetching addons:", err);
      }
    };
    fetchAddons();
  }, []);

  return <div className="space-y-4 animate-fadeIn">
    {
      /* Top Welcome Header */
    }
    <div className="sticky top-0 z-30 flex items-center justify-between bg-white rounded-2xl p-4 border border-[#e0e3e0] shadow-sm">
      <div className="flex items-center gap-3">
        <div className="relative">
          {stats?.profileImage ? (
            <img
              alt={stats?.name || ""}
              className="w-12 h-12 rounded-full border border-[#bec9c3] object-cover"
              src={stats.profileImage}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-12 h-12 rounded-full border border-[#bec9c3] bg-[#e4e2e1] flex items-center justify-center font-bold text-slate-600">
              {(stats?.name || "").charAt(0).toUpperCase()}
            </div>
          )}
          {stats.online && <span className="absolute bottom-0 right-0 w-3 h-3 bg-[#00604c] border-2 border-white rounded-full" />}
        </div>
        <div>
          <p className="text-xs text-[#3e4945] font-semibold uppercase tracking-wider">{t("DailyMealBox")}</p>
          <h1 className="text-lg font-bold text-[#00604c]">{(() => { const h = new Date().getHours(); return h < 12 ? t("Good morning") : h < 17 ? t("Good afternoon") : t("Good evening"); })()}, {(stats?.name || "Partner").split(" ")[0]}</h1>
        </div>
      </div>

      <button type="button" onClick={() => navigate("/food/delivery/notifications")} aria-label={t("Notifications")} className="relative cursor-pointer p-2 rounded-full hover:bg-[#f1f4f1] active:scale-95 transition-all">
        <Bell className="w-6 h-6 text-[#3e4945]" />
      </button>
    </div>

    {
      /* Online Toggle Card */
    }
    <div
      onClick={toggleOnline}
      className={`p-6 rounded-2xl shadow-md cursor-pointer transition-all active:scale-[0.98] duration-200 border ${stats.online ? "bg-[#00604c] border-[#016b55] text-white" : "bg-[#5d5f5b] border-[#6e7a74] text-white"}`}
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">
            {stats.online ? t("ONLINE") : t("OFFLINE")}
          </h2>
          <p className="text-sm opacity-90 font-medium">
            {stats.online ? t("Receiving delivery requests") : t("Turn on to start receiving orders")}
          </p>
        </div>
        <div className="w-14 h-8 bg-white/20 rounded-full relative flex items-center px-1 transition-colors">
          <div
            className={`w-6 h-6 bg-white rounded-full shadow-md transition-transform duration-300 ${stats.online ? "translate-x-6" : "translate-x-0"}`}
          />
        </div>
      </div>
    </div>

    {
      /* Slot assignments: opens My Shifts to accept or decline */
    }
    <button
      onClick={() => navigate("/food/delivery/shifts")}
      className={`w-full flex items-center justify-between gap-3 p-4 rounded-xl border shadow-sm text-left transition-all active:scale-[0.98] ${pendingShiftCount > 0 ? "bg-amber-50 border-amber-300" : "bg-white border-[#e0e3e0]"}`}
    >
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-[#9ef3d7] flex items-center justify-center text-[#00604c] shrink-0">
          <CalendarCheck className="w-5 h-5" />
        </div>
        <div>
          <p className="text-sm font-bold text-gray-900">{t("My Shifts")}</p>
          <p className="text-xs text-[#3e4945]">
            {pendingShiftCount > 0
              ? t("{{count}} slot assignments waiting for your answer", { count: pendingShiftCount })
              : t("View and accept your assigned slots")}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {pendingShiftCount > 0 && <span className="min-w-6 h-6 px-2 rounded-full bg-[#ba1a1a] text-white text-xs font-bold flex items-center justify-center">{pendingShiftCount}</span>}
        <ChevronRight className="w-5 h-5 text-[#3e4945]" />
      </div>
    </button>

    {
      /* Summary Stats Bento Grid */
    }
    <div className="grid grid-cols-3 gap-2">
      <div className="bg-white p-4 rounded-xl border border-[#e0e3e0] flex flex-col items-center justify-center text-center">
        <ShoppingBag className="w-5 h-5 text-[#00604c] mb-1" />
        <span className="text-lg font-bold text-[#181d1b]">{stats?.today?.deliveries || 0}</span>
        <span className="text-[10px] uppercase font-bold text-[#3e4945] tracking-wider">{t("Deliveries")}</span>
      </div>

      <div className="bg-white p-4 rounded-xl border border-[#e0e3e0] flex flex-col items-center justify-center text-center">
        <DollarSign className="w-5 h-5 text-[#00604c] mb-1" />
        <span className="text-lg font-bold text-[#181d1b]">{money(stats?.today?.earned || 0, { compact: true })}</span>
        <span className="text-[10px] uppercase font-bold text-[#3e4945] tracking-wider">{t("Earned")}</span>
      </div>

      <div className="bg-white p-4 rounded-xl border border-[#e0e3e0] flex flex-col items-center justify-center text-center">
        <Star className="w-5 h-5 text-[#ba1a1a] fill-[#ba1a1a] mb-1" />
        <span className="text-lg font-bold text-[#181d1b]">{stats.rating.toFixed(1)}</span>
        <span className="text-[10px] uppercase font-bold text-[#3e4945] tracking-wider">{t("Rating")}</span>
      </div>
    </div>

    {
      /* Active Order Section */
    }
    <div className="space-y-2">
      <h3 className="text-xs font-bold text-[#3e4945] uppercase tracking-widest px-1">{t("Active Order")}</h3>
      {activeOrder && activeOrder.status !== "delivered" && activeOrder.status !== "failed" ? <div className="bg-white p-4 rounded-xl border-t-4 border-[#ffb300] border-x border-b border-[#e0e3e0] shadow-sm">
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-[#e0e0db] rounded-lg flex items-center justify-center text-[#5d5f5b]">
              <ShoppingBag className="w-6 h-6" />
            </div>
            <div>
              <h4 className="font-bold text-gray-900 text-base">{activeOrder.vendorName}</h4>
              <p className="text-xs text-[#3e4945]">{activeOrder.status === "ready_for_pickup" ? t("Pickup:") + " " : t("Deliver to:") + " "}{activeOrder.status === "ready_for_pickup" ? activeOrder.pickupAddress : activeOrder.deliveryAddress}</p>
            </div>
          </div>
          <span className="bg-[#ffdad5] text-[#74332a] text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider">
            {t("Urgently")}
          </span>
        </div>

        <button
          onClick={onNavigateToPickup}
          disabled={!stats.online}
          className={`w-full h-11 bg-[#00604c] text-white rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] ${!stats.online ? "opacity-50 cursor-not-allowed bg-gray-400" : "hover:bg-[#1f7a63]"}`}
        >
          <Navigation className="w-4 h-4 fill-white" />
          {t("Navigate to Pickup")}
        </button>
      </div> : <div className="bg-white p-6 rounded-xl border border-dashed border-[#bec9c3] text-center text-[#5d5f5b]">
        <p className="text-sm font-medium">{t("No active deliveries right now.")}</p>
        {stats.online ? <p className="text-xs text-[#3e4945] mt-1">{t("Waiting for dispatcher route requests...")}</p> : <p className="text-xs text-[#3e4945] mt-1">{t("Go online to receive assignment offers.")}</p>}
      </div>}
    </div>

    {
      /* Earning Addon Offers */
    }
    {addons.length > 0 ? (
      addons.map((addon) => {
        const progressPercent = Math.min(100, Math.round((addon.currentOrders / addon.targetOrders) * 100)) || 0;
        return (
          <div key={addon.id} className="bg-white p-4 rounded-xl border border-[#e0e3e0] shadow-sm">
            <div className="flex justify-between items-center mb-2">
              <h3 className="font-bold text-gray-900 text-sm">{addon.title}</h3>
              <span className="text-xs font-bold text-[#00604c] bg-[#9ef3d7] px-2 py-0.5 rounded">
                {t("{{progressPercent}}% Complete", { progressPercent })}
              </span>
            </div>
            <div className="w-full h-3 bg-[#e5e9e5] rounded-full overflow-hidden">
              <div
                className="h-full bg-amber-500 rounded-full transition-all duration-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <p className="mt-2.5 text-xs text-[#3e4945]">
              {progressPercent >= 100 
                ? t("Completed! Enjoy your {{targetAmount}} bonus payout.", { targetAmount: money(addon.targetAmount, { compact: true }) }) 
                : t("Deliver {{count}} more order to earn {{targetAmount}} extra", { count: addon.targetOrders - addon.currentOrders, targetAmount: money(addon.targetAmount, { compact: true }) })}
            </p>
          </div>
        );
      })
    ) : (
      <div className="bg-white p-6 rounded-xl border border-dashed border-[#bec9c3] text-center text-[#5d5f5b] shadow-sm">
        <div className="flex justify-center mb-3">
          <Gift className="w-8 h-8 text-[#bec9c3]" />
        </div>
        <h3 className="font-extrabold text-gray-900 text-sm mb-1">{t("No Earning Addon Offers Available")}</h3>
        <p className="text-xs font-medium">{t("Check back later for new bonus challenges and earning opportunities.")}</p>
      </div>
    )}

    <HubTasks />

    <PromotionBars />

    {
      /* Secondary Info Cards */
    }
    <div className="grid grid-cols-2 gap-3">
      {(() => {
        // Cash held against the admin's cash limit: red from 80%, and at 100% no new cash orders until a deposit.
        const held = Number(stats.cashInHand) || 0;
        const limit = Number(stats.cashLimit) || 0;
        const pct = limit ? held / limit : 0;
        const tone = pct >= 0.8 ? "border-red-400 bg-red-50" : "border-amber-300/60 bg-white";
        return (
          <div className={`p-4 rounded-xl border shadow-sm flex flex-col gap-2 ${tone}`}>
            <Wallet className={`w-5 h-5 ${pct >= 0.8 ? "text-red-600" : "text-amber-600"}`} />
            <div>
              <span className="text-[11px] font-semibold text-[#3e4945] block uppercase tracking-wider">{t("Cash (COD)")}</span>
              <span className="text-lg font-bold text-gray-900">{money(held)}</span>
              {limit > 0 && <span className="block text-[11px] text-[#3e4945]">{t("Limit {{limit}}", { limit: money(limit) })}</span>}
              {limit > 0 && pct >= 1 && <span className="block text-[11px] font-bold text-red-700">{t("Deposit cash to continue receiving cash orders")}</span>}
            </div>
          </div>
        );
      })()}

      <div className="bg-white p-4 rounded-xl border border-[#e0e3e0] shadow-sm flex flex-col gap-2">
        <HeartHandshake className="w-5 h-5 text-[#00604c]" />
        <div>
          <span className="text-[11px] font-semibold text-[#3e4945] block uppercase tracking-wider font-sans">{t("Tips Today")}</span>
          <span className="text-lg font-bold text-gray-900">{money(stats.today?.tips || 0)}</span>
        </div>
      </div>
    </div>
  </div>;
};
export {
  DashboardHome
};
