/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import './index.css';
import { toast } from 'sonner';

import {
  INITIAL_MEALS,
  INITIAL_PROFILE,
  INITIAL_VACATION,
  INITIAL_CUTOFF,
} from
  './mockData';
import { VendorWelcomeScreen } from './components/VendorWelcomeScreen';
import { PhoneScreen, OtpScreen, RegisterFormScreen, UnderReviewScreen } from './components/VendorAuthScreens';
import SignOutConfirmDialog from './components/SignOutConfirmDialog';
import { readAuthPhone, writeAuthPhone, fullPhoneOf, splitPhone, markPhoneVerified, isPhoneVerified, clearAuthPhone } from './authPhoneStore';
import HomeDashboard from './components/HomeDashboard';
import OrdersManager from './components/OrdersManager';
import PantryOrdersManager from './components/PantryOrdersManager';
import MenuManager from './components/MenuManager';
import PantryMenuManager from './components/PantryMenuManager';
import EarningsManager from './components/EarningsManager';
import ProfileSettings from './components/ProfileSettings';
import SubViewsOverlay from './components/SubViewsOverlay';
import SubscribersScreen from './components/SubscribersScreen';
import SubscriptionPlansScreen from './components/SubscriptionPlansScreen';
import useKeyboardOpen from '../../shared/hooks/useKeyboardOpen';
import VendorServicePage from './components/VendorServicePage';
import { VendorLegalPage } from './components/VendorLegalPage';
import VendorHub from './components/amendment/VendorHub';
import HubActivity, { HubEntry } from './components/HubActivity';
import LegalAcceptanceGate from '../../shared/components/LegalAcceptanceGate';
// Import DMB Services & Clients
import { requestRestaurantOtp, verifyRestaurantOtp, getMe, logout } from '../../services/api/auth';
import { isModuleAuthenticated } from '@food/utils/auth';
import useMoney from '../../shared/payments/money';
import { restaurantClient } from '../../services/api/axios';
import { dmbVendorAPI, authAPI, restaurantAPI } from '../../services/api/index';
import { Menu, MoreVertical, Home, Receipt, UtensilsCrossed, Banknote, MoreHorizontal, CheckCircle, ChefHat, LogOut, ArrowLeft, Star, Bell, X } from 'lucide-react';
import useDeliverySlots, { pickCurrentSlot } from '../../shared/hooks/useDeliverySlots';
import { useTranslation } from "react-i18next";
import VendorAvatar, { getProfileImageUrl } from "./components/VendorAvatar";
import { vendorTerm } from "./vendorTerms";

/** Amendment v2 Extra meal fields (hot/cold Gap AL, pre-order Gap M) as the menu screen uses them. */
const amendmentMealFields = (p) => ({
  temperatureType: p.temperatureType || '',
  reheatInstructions: p.reheatInstructions || '',
  isPreOrder: p.status === 'pre_order',
  launchDate: p.launchDate ? String(p.launchDate).slice(0, 10) : '',
  preorderCutoff: p.preorderCutoff ? String(p.preorderCutoff).slice(0, 10) : '',
  planCategory: p.planCategory || '',
});
const amendmentMealPayload = (m) => ({
  temperatureType: m.temperatureType || null,
  reheatInstructions: m.temperatureType === 'cold' ? m.reheatInstructions || '' : '',
  ...(m.isPreOrder ? { launchDate: m.launchDate || null, preorderCutoff: m.preorderCutoff || null } : {}),
});


/** Legacy rows were saved with these invented defaults; treat exactly this combination as "not provided". */
const isLegacyDefaultNutrition = (n) => n && n.calories === 300 && n.protein === 15 && n.carbs === 25 && n.fats === 10;
const nutritionProvided = (n) => Boolean(n && n.isProvided && n.calories != null && !isLegacyDefaultNutrition(n));
const nutritionText = (n, key, unit) => (nutritionProvided(n) && n[key] != null ? `${n[key]} ${unit}` : '');
const numberOrNull = (v) => {
  const n = parseInt(String(v ?? '').replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
};
/** Builds the nutrition payload from what the vendor typed; null when nothing was entered. */
const nutritionPayload = (m) => {
  const calories = numberOrNull(m.calories);
  const protein = numberOrNull(m.prot);
  const carbs = numberOrNull(m.carb);
  const fats = numberOrNull(m.fat);
  if ([calories, protein, carbs, fats].every((x) => x === null)) return { calories: null, protein: null, carbs: null, fats: null, isProvided: false };
  return { calories, protein, carbs, fats, isProvided: true };
};

/** Server meal plan -> the shape the Menu screens use. */
const mapPlanToMeal = (p) => ({
        id: p._id,
        name: p.name,
        price: p.pricePerDay || 15.00,
        description: p.description,
        imageUrl: p.photos?.[0] || '',
        calories: nutritionText(p.nutrition, 'calories', 'kcal'),
        prot: nutritionText(p.nutrition, 'protein', 'g'),
        carb: nutritionText(p.nutrition, 'carbs', 'g'),
        fat: nutritionText(p.nutrition, 'fats', 'g'),
        allergens: p.allergens || [],
        dietType: (p.dietTags && p.dietTags.length > 0) ? p.dietTags[0].charAt(0).toUpperCase() + p.dietTags[0].slice(1) : 'No preference',
        status: p.status === 'active' ? 'Active' : 'Draft',
        portions: p.capacity || 10,
        ...amendmentMealFields(p)

});

export default function App() {
  const { t: tr } = useTranslation("vendor");
  const { money } = useMoney(); // the vendor's city currency
  const navigate = useNavigate();
  const location = useLocation();

  // Global States
  const [profile, setProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('restaurant_user');
      // A cached profile only counts with a live session: without tokens it is a leftover, not a signed-in vendor.
      if (saved && isModuleAuthenticated('restaurant')) {
        const parsed = JSON.parse(saved);
        return { ...parsed, isRegistered: true };
      }
    } catch (_) { }
    // A saved session without the cached user still counts; the profile is filled in by getMe on mount.
    return { ...INITIAL_PROFILE, isRegistered: isModuleAuthenticated('restaurant') };
  });
  const [meals, setMeals] = useState([]);
  const [pantryItems, setPantryItems] = useState([]);
  const [orders, setOrders] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [vacation, setVacation] = useState({ ...INITIAL_VACATION });
  const [cutoff, setCutoff] = useState({ ...INITIAL_CUTOFF });
  const [subscriberCount, setSubscriberCount] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [showNotifs, setShowNotifs] = useState(false);

  const loadNotifications = async () => {
    try {
      const res = await dmbVendorAPI.getNotifications({ limit: 30 });
      const list = res?.data?.data?.notifications || res?.data?.data?.items || res?.data?.notifications || [];
      setNotifications(Array.isArray(list) ? list : []);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!profile.isRegistered) return;
    loadNotifications();
    const id = setInterval(loadNotifications, 60000);
    return () => clearInterval(id);
  }, [profile.isRegistered]);

  const unreadNotifCount = notifications.filter((n) => !n.isRead).length;

  const handleOpenNotifs = () => {
    setShowNotifs(true);
    loadNotifications();
  };

  const handleClearNotifs = async () => {
    try {
      await dmbVendorAPI.dismissAllNotifications();
      setNotifications([]);
    } catch { /* ignore */ }
  };

  const handleNotifClick = async (n) => {
    try {
      if (!n.isRead && n._id) {
        await dmbVendorAPI.markNotificationRead(n._id);
        setNotifications((prev) => prev.map((x) => (x._id === n._id ? { ...x, isRead: true } : x)));
      }
    } catch { /* ignore */ }
    if (n.type === 'temperature_reminder' || /Hot or Cold/i.test(n.title || '')) {
      setShowNotifs(false);
      navigate('/vendor/menu');
    }
  };
  const [timingConfig, setTimingConfig] = useState(null);
  const { slots: slotList } = useDeliverySlots();

  // The number of the sign-in / sign-up in progress (with its country), from one store shared with the phone screen.
  // It survives refreshes and the back button; it never falls back to an older vendor's number.
  const [authPhone, setAuthPhoneState] = useState(() => fullPhoneOf(readAuthPhone()));
  const setAuthPhone = (full, parts) => {
    setAuthPhoneState(full);
    const p = parts || splitPhone(full);
    if (p) writeAuthPhone(p); // a new number is not verified yet
  };
  const finishAuthPhone = () => {
    clearAuthPhone();
    setAuthPhoneState('');
  };
  // Sub-views (Ingredient planner / Food forecast) live in the URL so refresh and the phone's back button work.
  const subViewMatch = location.pathname.match(/^\/vendor\/view\/([^/]+)$/);
  const showSubView = subViewMatch ? subViewMatch[1] : null;
  const setShowSubView = (v) => {
    if (v) navigate(`/vendor/view/${v}`);
    else if (window.history.state?.idx > 0) navigate(-1);
    else navigate('/vendor/dashboard', { replace: true });
  };
  const keyboardOpen = useKeyboardOpen();
  const [appLogoUrl, setAppLogoUrl] = useState(null);

  useEffect(() => {
    const fetchAppLogo = async () => {
      try {
        const res = await restaurantClient.get('/app-config/restaurant_app');
        const logo = res.data?.data?.logoUrl || res.data?.logoUrl;
        if (logo) {
          setAppLogoUrl(logo);
        }
      } catch (err) {
        console.error("Failed to fetch restaurant_app config:", err);
      }
    };
    fetchAppLogo();
  }, []);

  const [showGlobalToast, setShowGlobalToast] = useState(false);
  const [toastText, setToastText] = useState('');

  // Callers in a catch block pass "error": server messages ("Choose Hot or Cold before publishing…") don't
  // always contain a word the pattern below recognises.
  const triggerGlobalToast = (msg, kind) => {
    if (!msg) return;
    const isError = kind === 'error' || /fail|invalid|error|blocked|rejected|not found|already registered/i.test(msg);
    if (isError) {
      toast.error(msg);
    } else {
      toast.success(msg);
    }
  };

  // Auth Initialization on mount
  useEffect(() => {
    const initAuth = async () => {
      const token = localStorage.getItem('restaurant_accessToken');
      if (token) {
        try {
          const res = await getMe('restaurant');
          const userObj = res.data?.data?.user || res.data?.user || res.data;
          if (userObj) {
            if (userObj.status && userObj.status !== 'approved') {
              localStorage.removeItem('restaurant_accessToken');
              localStorage.removeItem('restaurant_refreshToken');
              localStorage.removeItem('restaurant_authenticated');
              localStorage.removeItem('restaurant_user');
              setProfile((prev) => ({ ...prev, isRegistered: false }));
              localStorage.setItem('restaurant_register_phone', userObj.ownerPhone);
              navigate('/vendor/auth/under-review', {
                state: {
                  phone: userObj.ownerPhone,
                  status: userObj.status,
                  rejectionReason: userObj.rejectionReason,
                  restaurantName: userObj.restaurantName
                }
              });
              return;
            }
            setProfile({
              ...userObj,
              city: userObj.location?.city || userObj.city || '',
              name: userObj.restaurantName || userObj.name || 'Vendor Partner',
              partner: userObj.kitchenPartnerId?.companyName || userObj.kitchenPartnerName || 'Independent Vendor',
              rating: typeof userObj.rating === 'number' ? userObj.rating : 0,
              isRegistered: true,
              avatarInitials: (userObj.restaurantName || userObj.name || '').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
            });

            // Set vacation mode states from backend
            setVacation(prev => ({
              ...prev,
              isKitchenOpen: !userObj.vacationMode,
              fromDate: userObj.vacationStart ? new Date(userObj.vacationStart).toISOString().split('T')[0] : '',
              toDate: userObj.vacationEnd ? new Date(userObj.vacationEnd).toISOString().split('T')[0] : ''
            }));
          }
        } catch (err) {
          console.error("Auth init failed:", err);
          // Only a definitive "not authenticated" answer ends the session. A network error, timeout or a 5xx must never
          // log the vendor out — the saved session stays and the next request simply retries.
          const code = err?.response?.status;
          if (code === 401 || code === 404) {
            localStorage.removeItem('restaurant_accessToken');
            localStorage.removeItem('restaurant_refreshToken');
            localStorage.removeItem('restaurant_authenticated');
            localStorage.removeItem('restaurant_user');
            setProfile((prev) => ({ ...prev, isRegistered: false }));
          }
        }
      }
    };
    initAuth();
  }, []);

  // Check auth route redirection. A signed-in vendor never sees welcome/login (the app wrapper opens the login URL on
  // every launch) until they sign out; the legal pages stay reachable either way.
  const isLegalRoute = location.pathname.includes('/termsandcondition') || location.pathname.includes('/privacy');
  const isSignInRoute = location.pathname.includes('/auth') || location.pathname.includes('/welcome');
  useEffect(() => {
    if (!profile.isRegistered && !isSignInRoute && !isLegalRoute && location.pathname !== '/') {
      navigate('/vendor/welcome', { replace: true });
    } else if (profile.isRegistered && isSignInRoute) {
      navigate('/vendor/dashboard', { replace: true });
    }
  }, [profile.isRegistered, isSignInRoute, isLegalRoute, location.pathname, navigate]);

  // Load vendor timing settings
  useEffect(() => {
    if (!profile.isRegistered) return;
    dmbVendorAPI.getTimingSettings()
      .then(res => {
        if (res?.data?.data) {
          setTimingConfig(res.data.data);
        }
      })
      .catch(() => { /* fail silently */ });
  }, [profile.isRegistered]);

  // Load vendor data from backend
  useEffect(() => {
    if (!profile.isRegistered) return;

    const loadData = async () => {
      try {
        const [ordersRes, plansRes, earningsRes, subscriberRes, pantryRes] = await Promise.all([
          dmbVendorAPI.getOrders(),
          dmbVendorAPI.getMealPlans(),
          dmbVendorAPI.getEarnings(),
          dmbVendorAPI.getSubscriberStats().catch(() => ({ data: { stats: { active: 0 } } })),
          profile.vendorType === 'pantry_shop' ? restaurantAPI.getMenu().catch(() => ({ data: { data: { menu: { sections: [] } } } })) : Promise.resolve({ data: { items: [] } })
        ]);

        if (profile.vendorType === 'pantry_shop' && pantryRes.data?.data?.menu?.sections) {
          const allItems = [];
          pantryRes.data.data.menu.sections.forEach(section => {
            if (section.items && Array.isArray(section.items)) {
              allItems.push(...section.items);
            }
          });
          setPantryItems(allItems);
        }

        if (ordersRes.data?.orders) {
          const mappedOrders = ordersRes.data.orders.map(o => ({
            id: o._id,
            zone: o.userId?.city || 'Ursynow',
            itemsName: o.mealPlanId?.name || (Array.isArray(o.items) && o.items.length ? o.items.map((i) => i.name).filter(Boolean).join(', ') : tr("Order")),
            type: o.orderType === 'subscription' ? 'Subscription' : 'One-time',
            status: o.orderStatus === 'ready_for_pickup' ? 'Ready' : (o.orderStatus === 'preparing' ? 'Preparing' : 'Accepted'),
            code: o.collectionPin || 'C-000',
            day: new Date(o.deliveryDate).toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'short' }),
            deliveryDate: o.deliveryDate,
            deliverySlot: o.deliverySlot
          }));
          setOrders(mappedOrders);
        }

        if (plansRes.data?.plans) {
          const mappedMeals = plansRes.data.plans
            .filter(p => p.status !== 'archived')
            .map(mapPlanToMeal);
          setMeals(mappedMeals);
        }

        if (earningsRes.data?.earnings) {
          const earnings = earningsRes.data.earnings;
          const derivedTransactions = [
            {
              id: 't_earnings',
              date: 'This Week',
              type: 'Delivery',
              amount: parseFloat(earnings.vendorNetPayout) || 0,
              description: tr("{{length}} deliveries completed", { length: ordersRes.data?.orders?.length || 0 }),
              details: tr("Gross revenue: {{gross}}, Commission: {{commission}}", { gross: money(earnings.grossFoodRevenue), commission: money(earnings.platformCommission) })
            }
          ];
          setTransactions(derivedTransactions);
        }

        if (subscriberRes.data?.stats) {
          setSubscriberCount(subscriberRes.data.stats.active ?? 0);
        }
      } catch (err) {
        console.error("Error loading vendor data:", err);
      }

    };

    loadData();
  }, [profile.isRegistered, profile.vendorType]);

  // Actions
  const handleCompleteRegistration = (userData) => {
    setProfile({
      ...userData,
      city: userData.location?.city || userData.city || '',
      name: userData.restaurantName || userData.name || 'Vendor Partner',
      partner: userData.kitchenPartnerId?.companyName || userData.kitchenPartnerName || 'Independent Vendor',
      isRegistered: true,
      avatarInitials: (userData.restaurantName || userData.name || '').split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2)
    });
    triggerGlobalToast(tr("Welcome! Vendor account active 🍳"));
    navigate('/vendor/dashboard');
  };

  // Sign-out buttons ask first; signing out after deleting the account does not.
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const requestSignOut = () => setConfirmSignOut(true);

  const handleSignOut = async () => {
    try {
      const refreshToken = localStorage.getItem('restaurant_refreshToken');
      await logout(refreshToken);
    } catch (_) { }

    localStorage.removeItem('restaurant_accessToken');
    localStorage.removeItem('restaurant_refreshToken');
    localStorage.removeItem('restaurant_authenticated');
    localStorage.removeItem('restaurant_user');
    finishAuthPhone();
    setConfirmSignOut(false);
    setProfile((prev) => ({ ...prev, isRegistered: false }));
    triggerGlobalToast(tr("Signed out of partner session"));
    navigate('/vendor/welcome');
  };

  const handleUpdateVacation = async (v) => {
    try {
      const payload = {
        vacationMode: !v.isKitchenOpen,
        vacationStart: v.fromDate || null,
        vacationEnd: v.toDate || null
      };
      await dmbVendorAPI.updateSettings(payload);
      setVacation((prev) => ({ ...prev, ...v }));
      triggerGlobalToast(v.isKitchenOpen ? tr(vendorTerm(profile?.vendorType, 'nowOpen')) : tr("Vacation mode activated 🌴"));
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to update vacation settings"), 'error');
    }
  };

  const getCurrentSlot = (config = timingConfig) => pickCurrentSlot(config, slotList);

  const handleUpdateCutoff = (c) => {
    setCutoff((prev) => ({ ...prev, ...c }));
    triggerGlobalToast(tr("Cutoff settings updated"));
  };

  const handleMarkAllReady = async () => {
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      await dmbVendorAPI.markAllDailyOrdersReady(todayStr, getCurrentSlot());
      setOrders((prev) => prev.map((o) => ({ ...o, status: 'Ready' })));
      triggerGlobalToast(tr(vendorTerm(profile?.vendorType, 'allOrdersReady')));
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to mark orders ready"), 'error');
    }
  };

  const handleUpdateOrderStatus = async (id, status) => {
    const orderObj = orders.find(o => o.id === id);
    if (orderObj && status === 'Ready') {
      try {
        const dateStr = new Date(orderObj.deliveryDate).toISOString().split('T')[0];
        await dmbVendorAPI.markAllDailyOrdersReady(dateStr, orderObj.deliverySlot || getCurrentSlot());
        setOrders((prev) => prev.map((o) => o.id === id || (o.deliveryDate === orderObj.deliveryDate && o.deliverySlot === orderObj.deliverySlot) ? { ...o, status: 'Ready' } : o));
        triggerGlobalToast(tr("Orders for {{deliverySlot}} marked as Ready", { deliverySlot: orderObj.deliverySlot }));
      } catch (err) {
        triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to update order status"), 'error');
      }
    } else {
      setOrders((prev) => prev.map((o) => o.id === id ? { ...o, status } : o));
      triggerGlobalToast(status === 'Preparing' ? tr("Order status updated to Preparing") : tr("Order status updated to Ready"));
    }
  };

  const handleBatchUpdateStatus = async (from, to) => {
    if (to === 'Ready') {
      try {
        const todayStr = new Date().toISOString().split('T')[0];
        await dmbVendorAPI.markAllDailyOrdersReady(todayStr, getCurrentSlot());
        setOrders((prev) => prev.map((o) => from === 'any' || o.status === from ? { ...o, status: to } : o));
        triggerGlobalToast(tr("Batch update: marked items as READY ✓"));
      } catch (err) {
        triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to mark orders ready"), 'error');
      }
    } else {
      setOrders((prev) => prev.map((o) => from === 'any' || o.status === from ? { ...o, status: to } : o));
      triggerGlobalToast(tr("Batch update: marked items as {{to}}", { to }));
    }
  };

  const handleAddMeal = async (newMeal) => {
    try {
      const payload = {
        name: newMeal.name,
        pricePerDay: newMeal.price,
        description: newMeal.description,
        capacity: newMeal.portions,
        nutrition: nutritionPayload(newMeal),
        allergens: newMeal.allergens,
        dietTags: newMeal.dietType && newMeal.dietType !== 'No preference' ? [newMeal.dietType.toLowerCase()] : [],
        photos: [newMeal.imageUrl],
        status: newMeal.isPreOrder ? 'pre_order' : 'active',
        ...amendmentMealPayload(newMeal),
        city: profile.location?.city || profile.city || undefined,
        availableSlots: profile.mealSlots || [],
        availableDays: ['mon', 'tue', 'wed', 'thu', 'fri']
      };

      const res = await dmbVendorAPI.createMealPlan(payload);
      const created = res.data.plan;

      setMeals((prev) => [...prev, {
        id: created._id,
        name: created.name,
        price: created.pricePerDay || 15.00,
        description: created.description,
        imageUrl: created.photos?.[0] || newMeal.imageUrl,
        calories: nutritionText(created.nutrition, 'calories', 'kcal'),
        prot: nutritionText(created.nutrition, 'protein', 'g'),
        carb: nutritionText(created.nutrition, 'carbs', 'g'),
        fat: nutritionText(created.nutrition, 'fats', 'g'),
        allergens: created.allergens || [],
        dietType: (created.dietTags && created.dietTags.length > 0) ? created.dietTags[0].charAt(0).toUpperCase() + created.dietTags[0].slice(1) : 'No preference',
        status: created.status === 'active' ? 'Active' : 'Draft',
        portions: created.capacity || 10,
        ...amendmentMealFields(created)
      }]);
      // Re-read the list from the server so the new meal is shown exactly as saved.
      try {
        const fresh = await dmbVendorAPI.getMealPlans();
        if (fresh.data?.plans) setMeals(fresh.data.plans.filter((p) => p.status !== 'archived').map(mapPlanToMeal));
      } catch (_) { /* the optimistic row above stays */ }
      triggerGlobalToast(tr("Meal added successfully"));
      return true;
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to add meal plan"), 'error');
      return false;
    }
  };

  const handleEditMeal = async (id, updatedFields) => {
    try {
      const payload = {};
      if (updatedFields.name) payload.name = updatedFields.name;
      if (updatedFields.price) payload.pricePerDay = updatedFields.price;
      if (updatedFields.description) payload.description = updatedFields.description;
      if (updatedFields.portions) payload.capacity = updatedFields.portions;
      if (updatedFields.status) payload.status = updatedFields.isPreOrder ? 'pre_order' : updatedFields.status.toLowerCase();
      if (updatedFields.temperatureType !== undefined) Object.assign(payload, amendmentMealPayload(updatedFields));
      if (updatedFields.imageUrl) payload.photos = [updatedFields.imageUrl];
      if (updatedFields.allergens) payload.allergens = updatedFields.allergens;
      if (updatedFields.dietType !== undefined) {
        payload.dietTags = updatedFields.dietType && updatedFields.dietType !== 'No preference' ? [updatedFields.dietType.toLowerCase()] : [];
      }
      if (updatedFields.calories !== undefined || updatedFields.prot !== undefined || updatedFields.carb !== undefined || updatedFields.fat !== undefined) {
        payload.nutrition = nutritionPayload(updatedFields);
      }

      const res = await dmbVendorAPI.editMealPlan(id, payload);
      const updated = res.data.plan;

      setMeals((prev) => prev.map((m) => m.id === id ? {
        ...m,
        name: updated.name,
        price: updated.pricePerDay || 15.00,
        description: updated.description,
        imageUrl: updated.photos?.[0] || m.imageUrl,
        calories: nutritionText(updated.nutrition, 'calories', 'kcal'),
        prot: nutritionText(updated.nutrition, 'protein', 'g'),
        carb: nutritionText(updated.nutrition, 'carbs', 'g'),
        fat: nutritionText(updated.nutrition, 'fats', 'g'),
        allergens: updated.allergens || [],
        dietType: (updated.dietTags && updated.dietTags.length > 0) ? updated.dietTags[0].charAt(0).toUpperCase() + updated.dietTags[0].slice(1) : 'No preference',
        status: updated.status === 'active' ? 'Active' : 'Draft',
        portions: updated.capacity || 10,
        ...amendmentMealFields(updated)
      } : m));
      triggerGlobalToast(tr("Meal updated successfully"));
      return true;
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to edit meal plan"), 'error');
      return false;
    }
  };

  const handleDeleteMeal = async (id) => {
    try {
      await dmbVendorAPI.editMealPlan(id, { status: 'archived' });
      setMeals((prev) => prev.map((m) => m.id === id ? { ...m, status: 'Removed' } : m));
      triggerGlobalToast(tr("Meal removed from menu"));
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to delete meal plan"), 'error');
    }
  };

  const handleAddTransaction = (t) => setTransactions((prev) => [t, ...prev]);

  // Task 3: Toggle meal status + backend notifies subscribers
  const handleToggleMealStatus = async (mealId) => {
    try {
      const res = await dmbVendorAPI.toggleMealStatus(mealId);
      const updatedPlan = res.data?.plan;
      const newStatus = res.data?.newStatus;
      setMeals((prev) => prev.map((m) => m.id === mealId ? { ...m, status: newStatus === 'active' ? 'Active' : 'Draft' } : m));
      triggerGlobalToast(
        newStatus === 'active'
          ? " " + tr("Meal activated — subscribers notified!") + " "
          : " " + tr("Meal deactivated successfully")
      );
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to toggle meal status"), 'error');
    }
  };

  // A verified number that already has an application: show its review state, then forget the number in progress.
  const showUnderReview = (data) => {
    triggerGlobalToast(data.status === 'rejected' ? tr("Application was rejected.") : tr("Your application is under review."));
    localStorage.setItem('restaurant_register_phone', authPhone);
    const phone = authPhone;
    finishAuthPhone();
    navigate('/vendor/auth/under-review', {
      state: { phone, status: data.status, rejectionReason: data.rejectionReason, restaurantName: data.restaurantName }
    });
  };

  // A verified number with an approved vendor account: sign in.
  const signInVerified = (data) => {
    const { accessToken, refreshToken, user } = data;
    localStorage.setItem('restaurant_accessToken', accessToken);
    localStorage.setItem('restaurant_refreshToken', refreshToken);
    localStorage.setItem('restaurant_authenticated', 'true');
    localStorage.setItem('restaurant_user', JSON.stringify(user));
    finishAuthPhone();
    handleCompleteRegistration(user);
  };

  const resendAuthOtp = async () => {
    try {
      await requestRestaurantOtp(authPhone);
      triggerGlobalToast(tr("OTP sent successfully!"));
      return true;
    } catch (err) {
      triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to send OTP"), 'error');
      return false;
    }
  };

  // If subview
  if (showSubView) {
    return <SubViewsOverlay viewType={showSubView} onClose={() => setShowSubView(null)} />;
  }

  // Signed in = an approved vendor profile AND a live session (tokens can be cleared by a failed refresh or another tab).
  const isSignedIn = profile.isRegistered && isModuleAuthenticated('restaurant');

  // Don't flash the login screen for a signed-in vendor; go straight to the dashboard.
  if (isSignedIn && isSignInRoute) {
    return <Navigate to="/vendor/dashboard" replace />;
  }

  const isAuthView = isSignInRoute || (isLegalRoute && !isSignedIn);

  if (isAuthView) {
    const isAuthCardView = location.pathname.includes('/auth');
    return (
      <div className={`vendor-app-container min-h-screen bg-[#F5F5F0] ${isAuthCardView ? 'md:flex md:flex-col md:justify-center md:items-center md:p-12' : ''}`}>
        <Routes>
          <Route path="/termsandcondition" element={<VendorLegalPage pageType="terms" />} />
          <Route path="/privacy" element={<VendorLegalPage pageType="privacy" />} />
          <Route path="/welcome" element={<VendorWelcomeScreen />} />
          <Route path="/auth/login-phone" element={
            <PhoneScreen mode="login" onBack={() => navigate('/vendor/welcome')} onSendOtp={async (p, parts) => {
              try {
                const fullPhone = p.startsWith('+') ? p : '+48' + p;
                await requestRestaurantOtp(fullPhone);
                setAuthPhone(fullPhone, parts);
                triggerGlobalToast(tr("OTP sent successfully!"));
                navigate('/vendor/auth/login-otp');
              } catch (err) {
                triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to send OTP"), 'error');
              }
            }} />
          } />
          <Route path="/auth/register-phone" element={
            <PhoneScreen mode="register" onBack={() => navigate('/vendor/welcome')} onSendOtp={async (p, parts) => {
              try {
                const fullPhone = p.startsWith('+') ? p : '+48' + p;
                // Pre-validate phone existence
                const checkRes = await authAPI.checkPhoneRegistered(fullPhone, "RESTAURANT");
                if (checkRes.data?.exists || checkRes.exists) {
                  triggerGlobalToast(tr("This phone number is already registered. Please log in using your existing account."));
                  navigate('/vendor/auth/login-phone');
                  return;
                }
                await requestRestaurantOtp(fullPhone);
                setAuthPhone(fullPhone, parts);
                triggerGlobalToast(tr("OTP sent successfully!"));
                navigate('/vendor/auth/register-otp');
              } catch (err) {
                triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to send OTP"), 'error');
              }
            }} />
          } />
          <Route path="/auth/login-otp" element={
            <OtpScreen phone={authPhone} onResend={resendAuthOtp} onBack={() => navigate('/vendor/auth/login-phone')} onVerify={async (otpCode) => {
              try {
                const res = await verifyRestaurantOtp(authPhone, otpCode);
                const data = res.data?.data || res.data;

                if (data.needsRegistration) {
                  triggerGlobalToast(tr("Account not found. Please register."));
                  navigate('/vendor/auth/register-phone');
                  return;
                }

                if (data.pendingApproval) {
                  showUnderReview(data);
                  return;
                }

                signInVerified(data);
              } catch (err) {
                triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to verify OTP"), 'error');
              }
            }} />
          } />
          <Route path="/auth/register-otp" element={
            <OtpScreen phone={authPhone} onResend={resendAuthOtp} onBack={() => navigate('/vendor/auth/register-phone')} onVerify={async (otpCode) => {
              try {
                const res = await verifyRestaurantOtp(authPhone, otpCode);
                const data = res.data?.data || res.data;
                // Only a number without an account goes to the registration form; an existing one signs in or shows its review.
                if (data?.pendingApproval) {
                  showUnderReview(data);
                  return;
                }
                if (data?.accessToken) {
                  triggerGlobalToast(tr("This number already has a vendor account. Signing you in."));
                  signInVerified(data);
                  return;
                }
                markPhoneVerified(authPhone);
                triggerGlobalToast(tr("Phone verified. Please fill in details."));
                navigate('/vendor/auth/register-details');
              } catch (err) {
                // If phone is already registered, verify will return the user or an error
                triggerGlobalToast(err.response?.data?.message || err.message || tr("OTP Verification failed"), 'error');
              }
            }} />
          } />
          <Route path="/auth/register-details" element={!isPhoneVerified(authPhone) ? <Navigate to="/vendor/auth/register-phone" replace /> :
            <RegisterFormScreen phone={authPhone} onBack={() => navigate('/vendor/auth/register-otp')} onContinue={async (p) => {
              try {
                // Construct FormData for multipart/form-data upload
                const formData = new FormData();
                formData.append('restaurantName', p.name);
                formData.append('ownerName', p.name);
                formData.append('ownerPhone', authPhone);
                formData.append('primaryContactNumber', authPhone);
                formData.append('pureVegRestaurant', 'false');
                formData.append('city', p.city || '');
                formData.append('openingTime', '08:00');
                formData.append('closingTime', '22:00');
                formData.append('cuisines', 'Polish, Healthy');
                formData.append('openDays', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun');

                // Map frontend type selection to backend vendorType enum
                let backendVendorType = 'restaurant';
                if (p.type === 'Home Cook') backendVendorType = 'home_cook';
                else if (p.type === 'Cloud Kitchen') backendVendorType = 'cloud_kitchen';
                else if (p.type === 'Restaurant') backendVendorType = 'restaurant';
                else if (p.type === 'Catering') backendVendorType = 'catering';
                else if (p.type === 'Pantry Shop') backendVendorType = 'pantry_shop';
                formData.append('vendorType', backendVendorType);

                // Append foodLicence file
                if (p.licenceFile) {
                  formData.append('foodLicence', p.licenceFile);
                }

                // Append coverImage/banner file
                if (p.coverFile) {
                  formData.append('coverImage', p.coverFile);
                }

                // Append zone and location details
                if (p.zoneId) {
                  formData.append('zoneId', p.zoneId);
                }
                if (p.latitude) {
                  formData.append('latitude', p.latitude);
                }
                if (p.longitude) {
                  formData.append('longitude', p.longitude);
                }
                if (p.formattedAddress) {
                  formData.append('formattedAddress', p.formattedAddress);
                }
                if (p.addressLine1) {
                  formData.append('addressLine1', p.addressLine1);
                }
                if (p.area) {
                  formData.append('area', p.area);
                }
                if (p.state) {
                  formData.append('state', p.state);
                }
                if (p.pincode) {
                  formData.append('pincode', p.pincode);
                }

                // Append onboarding fields
                if (p.vatNumber) {
                  formData.append('vatNumber', p.vatNumber);
                }
                if (p.accountNumber) {
                  formData.append('accountNumber', p.accountNumber);
                }
                if (p.ownerIdFile) {
                  formData.append('ownerIdImage', p.ownerIdFile);
                }
                if (p.mealSlots && p.mealSlots.length > 0) {
                  formData.append('mealSlots', p.mealSlots.join(','));
                }
                if (p.kitchenPartnerId) {
                  formData.append('kitchenPartnerId', p.kitchenPartnerId);
                }

                // Call real backend registration
                const res = await restaurantClient.post("/food/restaurant/register", formData);
                const registeredUser = res.data?.data || res.data;

                setProfile((prev) => ({ ...prev, ...p, phone: authPhone }));
                localStorage.setItem('restaurant_register_phone', authPhone);
                triggerGlobalToast(tr("Registration submitted successfully!"));
                finishAuthPhone();
                navigate('/vendor/auth/under-review', { state: { phone: authPhone, status: 'pending', restaurantName: p.name } });
              } catch (err) {
                triggerGlobalToast(err.response?.data?.message || err.message || tr("Failed to register vendor"), 'error');
              }
            }} />
          } />
          <Route path="/auth/under-review" element={<UnderReviewScreen />} />
          <Route path="*" element={<Navigate to="/vendor/welcome" />} />
        </Routes>
      </div>);
  }

  // Everything below (sidebar, top bar, dashboard, orders, menu …) is for signed-in vendors only. Anyone else —
  // mid-registration, under review, or with an expired session — goes back to the welcome screen.
  if (!isSignedIn) {
    return <Navigate to="/vendor/welcome" replace />;
  }

  const getPageTitle = () => {
    if (location.pathname.includes('/orders')) return tr("Today's Orders");
    if (location.pathname.includes('/menu')) return profile.vendorType === 'pantry_shop' ? tr("My Items") : tr("Meal Plans");
    if (location.pathname.includes('/earnings')) return tr("Earnings Ledger");
    if (location.pathname.includes('/profile')) return tr("My Profile");
    if (location.pathname.includes('/more')) return tr("Growth & compliance");
    return tr("Vendor Hub");
  };

  const isDashboardPage = location.pathname.includes('/dashboard') || location.pathname === '/vendor' || location.pathname === '/vendor/';

  return (
    <div className="vendor-app-container min-h-screen bg-[#F5F5F0]">
      {confirmSignOut && <SignOutConfirmDialog onCancel={() => setConfirmSignOut(false)} onConfirm={handleSignOut} />}
      <div className="w-full md:max-w-none min-h-screen relative flex flex-col md:flex-row bg-surface overflow-x-hidden font-sans mx-auto md:mx-0 shadow-2xl md:shadow-none pb-10 md:pb-0">

        {/* Desktop Sidebar (visible on md and up) */}
        <aside className="hidden md:flex flex-col w-64 fixed left-0 top-0 bottom-0 bg-[#00604c] text-white z-50 p-6">
          <div className="flex items-center gap-3 mb-8 pb-4 border-b border-white/10">
            <div className="w-12 h-12 rounded-xl bg-white flex items-center justify-center p-1 overflow-hidden shrink-0 shadow-xs">
              {appLogoUrl ? (
                <img src={appLogoUrl} alt={tr("App Logo")} className="w-full h-full object-contain rounded-lg" />
              ) : (
                <ChefHat className="w-6 h-6 text-[#00604c]" />
              )}
            </div>
            <div>
              <h2 className="font-extrabold text-[15px] leading-tight tracking-tight text-white truncate max-w-[160px]">
                {profile.name}
              </h2>
              <span className="text-[10px] uppercase font-bold text-white/60 tracking-wider">
                {profile.vendorType?.replace('_', ' ') || tr("Vendor Partner")}
              </span>
            </div>
          </div>

          <nav className="flex-grow space-y-1">
            {[
              { path: '/vendor/dashboard', label: 'Home', icon: Home },
              { path: '/vendor/orders', label: 'Orders', icon: Receipt },
              { path: '/vendor/menu', label: 'Menu', icon: UtensilsCrossed },
              { path: '/vendor/earnings', label: 'Earn', icon: Banknote },
              { path: '/vendor/more', label: 'Growth', icon: Star },
              { path: '/vendor/profile', label: 'Profile', icon: MoreHorizontal }
            ].map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path;
              return (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl font-bold text-[13px] transition-all cursor-pointer ${
                    isActive
                      ? 'bg-white text-primary shadow-sm'
                      : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="pt-4 border-t border-white/10">
            <button
              onClick={requestSignOut}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl font-bold text-[13px] text-white/80 hover:bg-red-500/20 hover:text-red-200 transition-all cursor-pointer"
            >
              <LogOut className="w-5 h-5 shrink-0" />
              <span>{tr("Sign Out")}</span>
            </button>
          </div>
        </aside>

        {/* Mobile Header (hidden on dashboard) */}
        {!isDashboardPage && (
          <header className="fixed top-0 left-0 right-0 w-full md:hidden z-50 h-14 px-4 flex items-center justify-between bg-white border-b border-slate-200/80 shadow-xs">
            <button
              onClick={() => navigate(-1)}
              className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-slate-100 text-[#00604c] transition-colors cursor-pointer shrink-0"
              aria-label={tr("Go back")}
            >
              <ArrowLeft className="w-5 h-5 text-[#00604c]" />
            </button>

            <h1 className="font-extrabold text-[17px] tracking-tight text-[#00604c] text-center flex-1 mx-2 truncate">
              {getPageTitle()}
            </h1>

            {/* Notifications Bell */}
            <button
              type="button"
              onClick={handleOpenNotifs}
              className="relative w-8 h-8 flex items-center justify-center rounded-full hover:bg-slate-100 text-[#00604c] transition-colors cursor-pointer shrink-0"
              aria-label={tr("Notifications")}
            >
              <Bell className="w-5 h-5" />
              {unreadNotifCount > 0 && (
                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500" />
              )}
            </button>
          </header>
        )}

        {/* Content Wrapper next to Desktop Sidebar */}
        <div className="flex-grow flex flex-col md:pl-64 w-full">
          {/* Desktop Topbar (fixed at top, hidden on dashboard) */}
          {!isDashboardPage && (
            <header className="hidden md:flex fixed top-0 right-0 left-64 z-40 h-16 px-8 items-center justify-between bg-white border-b border-slate-200/80 shadow-xs">
              <button
                onClick={() => navigate(-1)}
                className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-slate-100 text-[#00604c] transition-colors cursor-pointer shrink-0"
                aria-label={tr("Go back")}
              >
                <ArrowLeft className="w-5 h-5 text-[#00604c]" />
              </button>

              <h1 className="text-xl font-extrabold tracking-tight text-[#00604c] text-center flex-1 mx-4">
                {getPageTitle()}
              </h1>

              <div
                onClick={() => navigate('/vendor/profile')}
                className="flex items-center gap-3 cursor-pointer hover:opacity-80 transition-opacity"
                title={tr("View Profile")}
              >
                <div className="flex flex-col text-right">
                  <span className="text-sm font-bold text-slate-800">{profile.name || tr("Vendor Partner")}</span>
                  {Number(profile.rating) > 0 && (
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      {tr("Rating: ⭐️ {{rating}}", { rating: Number(profile.rating).toFixed(1) })}
                    </span>
                  )}
                </div>
                <div className="w-9 h-9 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-sm border border-primary/20 overflow-hidden shrink-0 shadow-xs">
                  <VendorAvatar src={getProfileImageUrl(profile)} initials={profile?.avatarInitials} alt={tr("Profile")} iconSize={18} />
                </div>
              </div>
            </header>
          )}

          {/* Main Content Area */}
          <main className={`flex-grow ${isDashboardPage ? 'pt-0 md:pt-6' : 'pt-14 md:pt-16'} pb-[83px] md:pb-6 bg-slate-50/50 flex flex-col`}>
            {isDashboardPage && (
              <div className="px-4 md:px-8 pt-3 max-w-5xl w-full">
                <HubEntry onOpen={() => navigate('/vendor/hub')} />
              </div>
            )}
            <Routes>
              <Route path="/dashboard" element={<HomeDashboard profile={profile} orders={orders} meals={meals} transactions={transactions} onMarkAllReady={handleMarkAllReady} onNavigateToTab={(t) => navigate(`/vendor/${t.toLowerCase()}`)} onOpenSubView={setShowSubView} subscriberCount={subscriberCount} unreadNotifCount={unreadNotifCount} onOpenNotifications={handleOpenNotifs} />} />
              {profile.vendorType === 'pantry_shop' ? (
                <Route path="/orders" element={<PantryOrdersManager orders={orders} onUpdateOrderStatus={handleUpdateOrderStatus} />} />
              ) : (
                <Route path="/orders" element={<OrdersManager orders={orders} onUpdateOrderStatus={handleUpdateOrderStatus} onBatchUpdateStatus={handleBatchUpdateStatus} />} />
              )}
              {profile.vendorType === 'pantry_shop' ? (
                <Route path="/menu" element={<PantryMenuManager items={pantryItems} setItems={setPantryItems} />} />
              ) : (
                <Route path="/menu" element={<MenuManager vendorType={profile.vendorType} meals={meals} onAddMeal={handleAddMeal} onEditMeal={handleEditMeal} onDeleteMeal={handleDeleteMeal} onToggleMealStatus={handleToggleMealStatus} />} />
              )}
              <Route path="/earnings" element={<EarningsManager transactions={transactions} onAddTransaction={handleAddTransaction} />} />
              <Route path="/profile" element={<ProfileSettings profile={profile} vacation={vacation} cutoff={cutoff} onUpdateProfile={(p) => setProfile((pr) => ({ ...pr, ...p }))} onUpdateVacation={handleUpdateVacation} onUpdateCutoff={handleUpdateCutoff} onSignOut={handleSignOut} onRequestSignOut={requestSignOut} />} />
              <Route path="/hub" element={<HubActivity />} />
              {/* Meal subscription screens: a pantry shop has none (its order mode is admin-set, ACM-126). */}
              <Route path="/subscribers" element={profile.vendorType === 'pantry_shop' ? <Navigate to="/vendor/dashboard" replace /> : <SubscribersScreen />} />
              <Route path="/subscription-plans" element={profile.vendorType === 'pantry_shop' ? <Navigate to="/vendor/dashboard" replace /> : <SubscriptionPlansScreen vendorType={profile?.vendorType} />} />
              <Route path="/service" element={<VendorServicePage />} />
              <Route path="/more" element={<VendorHub profile={profile} />} />
              <Route path="/more/:section" element={<VendorHub profile={profile} />} />
              <Route path="/termsandcondition" element={<VendorLegalPage pageType="terms" />} />
              <Route path="/privacy" element={<VendorLegalPage pageType="privacy" />} />
              <Route path="/" element={<Navigate to={profile.isRegistered ? "/vendor/dashboard" : "/vendor/welcome"} />} />
              <Route path="*" element={<Navigate to={profile.isRegistered ? "/vendor/dashboard" : "/vendor/welcome"} />} />
            </Routes>
          </main>
        </div>

        {/* Mobile Navigation Bar (visible only on mobile) */}
        <nav className={`fixed bottom-0 left-0 right-0 w-full md:hidden z-50 h-[83px] bg-white border-t border-outline-variant/15 flex justify-around items-center px-2 pb-safe shadow-[0_-2px_10px_rgba(0,0,0,0.05)] ${keyboardOpen ? "hidden" : ""}`}>
          <button
            onClick={() => navigate('/vendor/dashboard')}
            className={`flex flex-col items-center justify-center p-1 cursor-pointer transition-all duration-200 active:scale-90 ${location.pathname.includes('/dashboard') ? 'text-primary font-bold' : 'text-on-surface-variant'}`}>
            <Home style={{ fontVariationSettings: location.pathname.includes('/dashboard') ? "'FILL' 1" : "'FILL' 0" }} />
            <span className="text-[10px] uppercase font-bold tracking-wider mt-1">{tr("Home")}</span>
          </button>

          <button
            onClick={() => navigate('/vendor/orders')}
            className={`flex flex-col items-center justify-center p-1 cursor-pointer transition-all duration-200 active:scale-90 ${location.pathname.includes('/orders') ? 'text-primary font-bold' : 'text-on-surface-variant'}`}>
            <Receipt style={{ fontVariationSettings: location.pathname.includes('/orders') ? "'FILL' 1" : "'FILL' 0" }} />
            <span className="text-[10px] uppercase font-bold tracking-wider mt-1">{tr("Orders")}</span>
          </button>

          <button
            onClick={() => navigate('/vendor/menu')}
            className={`flex flex-col items-center justify-center p-1 cursor-pointer transition-all duration-200 active:scale-90 ${location.pathname.includes('/menu') ? 'text-primary font-bold' : 'text-on-surface-variant'}`}>
            <UtensilsCrossed style={{ fontVariationSettings: location.pathname.includes('/menu') ? "'FILL' 1" : "'FILL' 0" }} />
            <span className="text-[10px] uppercase font-bold tracking-wider mt-1">{tr("Menu")}</span>
          </button>

          <button
            onClick={() => navigate('/vendor/earnings')}
            className={`flex flex-col items-center justify-center p-1 cursor-pointer transition-all duration-200 active:scale-90 ${location.pathname.includes('/earnings') ? 'text-primary font-bold' : 'text-on-surface-variant'}`}>
            <Banknote style={{ fontVariationSettings: location.pathname.includes('/earnings') ? "'FILL' 1" : "'FILL' 0" }} />
            <span className="text-[10px] uppercase font-bold tracking-wider mt-1">{tr("Earn")}</span>
          </button>

          <button
            onClick={() => navigate('/vendor/profile')}
            className={`flex flex-col items-center justify-center p-1 cursor-pointer transition-all duration-200 active:scale-90 ${location.pathname.includes('/profile') ? 'text-primary font-bold' : 'text-on-surface-variant'}`}>
            <MoreHorizontal style={{ fontVariationSettings: location.pathname.includes('/profile') ? "'FILL' 1" : "'FILL' 0" }} />
            <span className="text-[10px] uppercase font-bold tracking-wider mt-1">{tr("More")}</span>
          </button>
        </nav>

        <LegalAcceptanceGate panel="vendor" enabled={profile.isRegistered} />

        {/* Vendor Notifications Modal (#100) */}
        {showNotifs && (
          <div className="fixed inset-0 bg-black/50 z-[120] flex items-end sm:items-center justify-center" onClick={() => setShowNotifs(false)}>
            <div className="bg-white w-full max-w-md rounded-t-2xl sm:rounded-2xl max-h-[80vh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between">
                <h3 className="font-bold text-[15px] text-slate-900 flex items-center gap-2">
                  <Bell className="w-4 h-4 text-primary" /> {tr("Notifications")}
                </h3>
                <div className="flex items-center gap-2">
                  {notifications.length > 0 && (
                    <button type="button" onClick={handleClearNotifs} className="text-[11px] font-bold text-slate-500 hover:text-red-600 px-2 py-1">
                      {tr("Clear all")}
                    </button>
                  )}
                  <button type="button" onClick={() => setShowNotifs(false)} className="p-1 rounded-full hover:bg-slate-100">
                    <X className="w-4 h-4 text-slate-500" />
                  </button>
                </div>
              </div>
              <div className="p-4 overflow-y-auto space-y-2.5">
                {notifications.length === 0 ? (
                  <p className="text-center text-[13px] text-slate-500 py-8">{tr("No notifications yet.")}</p>
                ) : (
                  notifications.map((n) => (
                    <button
                      key={n._id}
                      type="button"
                      onClick={() => handleNotifClick(n)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors ${n.isRead ? 'bg-white border-slate-100' : 'bg-emerald-50/60 border-emerald-200'}`}
                    >
                      <p className="font-bold text-[13px] text-slate-900">{n.title}</p>
                      {n.body && <p className="text-[12px] text-slate-600 mt-0.5 leading-snug">{n.body}</p>}
                      {n.createdAt && <p className="text-[10px] text-slate-400 mt-1">{new Date(n.createdAt).toLocaleString()}</p>}
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Global Toast notifications overlay */}
        <div
          className={`fixed bottom-24 left-1/2 -translate-x-1/2 bg-inverse-surface text-inverse-on-surface px-6 py-3 rounded-full flex items-center gap-3 transition-all duration-300 shadow-xl z-[150] ${showGlobalToast ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-8 scale-95 pointer-events-none'}`
          }>
          <CheckCircle className="text-green-400" />
          <span className="font-bold text-[13px]">{toastText}</span>
        </div>

      </div>
    </div>
  );

}