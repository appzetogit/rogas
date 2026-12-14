import { useState, useEffect } from "react";
import { getCurrentLanguage } from "@/shared/i18n";
import { IMAGES } from "../types";
import { userAPI, dmbCustomerAPI } from "@food/api";
import { Trans, useTranslation } from "react-i18next";
import useMoney from "../../../shared/payments/money";
import LanguageSwitcher from "@/shared/i18n/LanguageSwitcher";
import { useNavigate } from "react-router-dom";
import { Loader2, Camera, User, ArrowRight, Globe, ClipboardList, Building2, HelpCircle, Utensils, Receipt, Wallet, Gift, LogOut, Trash2, ArrowLeft, Info, Mail, Phone, Calendar, Lock, CheckCircle2, Sparkles, ShieldCheck, MapPin, Bell, ShoppingBag } from 'lucide-react';
import { InvoiceDeliveryCard } from "./amendment/settings";

// Local calendar date (YYYY-MM-DD): the latest allowed date of birth.
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function ProfileScreen({
  onGoBack,
  onGoToDietAndAllergens,
  onGoToInvoiceSettings,
  onGoToCheckout,
  onGoToSubscription,
  onGoToSupport,
  onGoToWallet,
  onShowNotificationToast,
  dietaryPrefs,
  invoicePrefs,
  points,
  currentUser,
  onLogout,
  onUpdateProfile,
  onUpdateProfileState
}) {
  const { t } = useTranslation("customer");
  const { money } = useMoney({ dialCode: currentUser?.countryCode });
  const navigate = useNavigate();
  const [walletCredits, setWalletCredits] = useState(0);

  // Fetch wallet balance on mount
  useEffect(() => {
    let active = true;
    if (userAPI.getWallet) {
      userAPI.getWallet()
        .then((res) => {
          if (active) {
            const balance = res?.data?.data?.wallet?.balance ?? res?.data?.wallet?.balance ?? 0;
            setWalletCredits(Number(balance));
          }
        })
        .catch((err) => console.error("Failed to fetch wallet", err));
    }
    return () => { active = false; };
  }, []);

  const [showDangerDialog, setShowDangerDialog] = useState(null);
  // A pending account-deletion request (GDPR, 30 days) is shown instead of offering the action again.
  const [deletion, setDeletion] = useState(null);
  useEffect(() => {
    let alive = true;
    dmbCustomerAPI.accountDeletionStatus()
      .then((res) => { if (alive && res.data?.requested) setDeletion(res.data); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  // Referral reward and progress come from the admin's referral settings (no reward set = no referral card).
  const [referral, setReferral] = useState(null);
  useEffect(() => {
    let alive = true;
    userAPI.getReferralStats()
      .then((res) => { if (alive) setReferral(res.data?.data || res.data || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  const [isEditing, setIsEditing] = useState(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    gender: "",
    dateOfBirth: "",
    profileImage: ""
  });
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState("");

  // Fetch fresh profile details on mount
  useEffect(() => {
    let active = true;
    userAPI.getProfile()
      .then((res) => {
        const u = res?.data?.data?.user || res?.data?.user || res?.data;
        if (u && active && onUpdateProfileState) {
          onUpdateProfileState(u);
        }
      })
      .catch((err) => {
        console.error("Failed to fetch profile on mount", err);
      });
    return () => { active = false; };
  }, []);

  const handleOpenEdit = () => {
    let dobString = "";
    if (currentUser?.dateOfBirth) {
      dobString = new Date(currentUser.dateOfBirth).toISOString().split('T')[0];
    }
    setFormData({
      name: currentUser?.name || "",
      email: currentUser?.email || "",
      gender: currentUser?.gender || "",
      dateOfBirth: dobString,
      profileImage: currentUser?.profileImage || ""
    });
    setFormError("");
    setIsEditing(true);
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageUploading(true);
    setFormLoading(true);
    setFormError("");
    try {
      const res = await userAPI.uploadProfileImage(file);
      const url = res.data?.data?.profileImage || res.data?.profileImage || res.data?.data?.user?.profileImage;
      if (url) {
        setFormData(prev => ({ ...prev, profileImage: url }));
        onShowNotificationToast(t("Profile photo uploaded successfully!"));
      }
    } catch (err) {
      setFormError(err.response?.data?.message || err.message || t("Failed to upload image"));
    } finally {
      setImageUploading(false);
      setFormLoading(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setFormLoading(true);
    setFormError("");
    try {
      if (!formData.name.trim()) {
        throw new Error("Name is required");
      }
      if (formData.dateOfBirth && formData.dateOfBirth > todayIso()) {
        throw new Error(t("Date of birth cannot be in the future"));
      }

      const payload = {
        name: formData.name.trim(),
        email: formData.email.trim() || "",
        gender: formData.gender || "",
        dateOfBirth: formData.dateOfBirth || null,
        profileImage: formData.profileImage.trim() || ""
      };

      if (onUpdateProfile) {
        await onUpdateProfile(payload);
      }
      onShowNotificationToast(t("Profile updated successfully!"));
      setIsEditing(false);
    } catch (err) {
      setFormError(err.response?.data?.message || err.message || t("Failed to update profile"));
    } finally {
      setFormLoading(false);
    }
  };

  const handleShareReferral = async () => {
    // The backend's referral code is the user's own id, so older cached profiles without the field still work.
    const code = currentUser?.referralCode || currentUser?.refCode || currentUser?._id || currentUser?.id;
    // The signup screen reads ?ref= and sends it with the OTP verification, which credits the referrer.
    // Inside the app wrapper the page origin can be file:// ("null"), so a configured public address wins.
    const origin = import.meta.env.VITE_PUBLIC_APP_URL || (/^https?:/.test(window.location.origin) ? window.location.origin : "");
    const link = `${origin.replace(/\/$/, "")}/user/auth/signup${code ? `?ref=${encodeURIComponent(code)}` : ""}`;
    const text = t("Join me on DailyMealBox: {{link}}", { link });
    if (navigator.share) {
      try {
        await navigator.share({ text, url: link });
        return;
      } catch (err) {
        if (err?.name === "AbortError") return; // the customer closed the share sheet
      }
    }
    // App WebViews often have no share sheet and may block the async clipboard API: fall back to a hidden textarea.
    let copied = false;
    try {
      await navigator.clipboard.writeText(link);
      copied = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = link;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        copied = document.execCommand("copy");
        area.remove();
      } catch { /* nothing else to try */ }
    }
    onShowNotificationToast(copied ? t("Referral link copied. Share it with your friends.") : link);
  };

  const handleDangerActionConfirm = async (action) => {
    // Amendment 1 #17: a deletion request starts the 30-day GDPR process (it was only a toast before).
    if (action === "Delete My Account") {
      try {
        const res = await dmbCustomerAPI.requestAccountDeletion();
        const due = res?.data?.dueAt ? new Date(res.data.dueAt).toLocaleDateString(getCurrentLanguage(), { day: "numeric", month: "long", year: "numeric" }) : "";
        if (res?.data?.dueAt) setDeletion({ requested: true, requestedAt: res.data.requestedAt, dueAt: res.data.dueAt });
        onShowNotificationToast(res?.data?.alreadyRequested
          ? t("Your deletion request is already being processed.")
          : t("Deletion requested. Your personal data will be deleted by {{date}}.", { date: due }));
      } catch (err) {
        onShowNotificationToast(err?.response?.data?.message || t("Could not send your deletion request. Please try again."));
      }
      setShowDangerDialog(null);
      return;
    }
    onShowNotificationToast(t("Action '{{action}}' requested and sent to support division.", { action }));
    setShowDangerDialog(null);
  };

  // Render Detailed Edit View
  if (isEditing) {
    return (
      <div className="bg-[#f6f8f7] text-slate-800 min-h-screen pb-20 font-sans">
        {/* Top Fixed Header */}
        <header className="fixed top-0 left-0 w-full md:left-64 md:w-[calc(100%_-_16rem)] z-40 bg-white flex justify-between items-center px-5 h-14 shadow-sm border-b border-[#bec9c3]/20">
          <button 
            type="button"
            onClick={() => setIsEditing(false)} 
            className="text-primary cursor-pointer active:scale-95 transition-all w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100"
            title={t("Go back")}
          >
            <ArrowLeft size={24} />
          </button>
          <h1 className="text-xl font-extrabold text-primary text-center">{t("Customer Details")}</h1>
          <div className="w-8" />
        </header>

        <main className="pt-20 pb-10 px-4 sm:px-8 lg:px-10 w-full max-w-7xl mx-auto">
          <form onSubmit={handleSave} className="space-y-6">
            {/* Unified Profile Card */}
            <div className="bg-white rounded-3xl shadow-sm border border-slate-200/80 overflow-hidden">
              {/* Decorative Top Banner */}
              <div className="h-32 sm:h-40 bg-gradient-to-r from-[#1f7a63] via-[#175d4b] to-[#0f3d32] relative overflow-hidden">
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(255,255,255,0.15),transparent_60%)]" />
                <div className="absolute right-8 top-1/2 -translate-y-1/2 opacity-10 pointer-events-none text-white">
                  <Sparkles size={140} />
                </div>
              </div>

              {/* Profile Avatar Header */}
              <div className="px-6 sm:px-10 pb-6 -mt-16 sm:-mt-20 relative z-10 flex flex-col sm:flex-row items-center sm:items-end justify-between gap-4 border-b border-slate-100">
                <div className="flex flex-col sm:flex-row items-center sm:items-end gap-6 text-center sm:text-left">
                  {/* Avatar Circle with Upload Trigger */}
                  <div className="relative group">
                    <div className={`relative w-28 h-28 sm:w-34 sm:h-34 rounded-full border-4 border-white shadow-lg bg-gradient-to-br from-[#1f7a63]/20 to-[#175d4b]/30 overflow-hidden flex items-center justify-center transition-opacity ${imageUploading ? "opacity-50" : ""} text-[#1f7a63] font-bold text-4xl`}>
                      <span className="z-0 select-none">{formData.name ? formData.name.charAt(0).toUpperCase() : "U"}</span>
                      {formData.profileImage && formData.profileImage.trim() !== "" && (
                        <img
                          alt={t("Profile Avatar")}
                          className="absolute inset-0 w-full h-full object-cover z-10"
                          src={formData.profileImage}
                          onError={(e) => e.target.style.display = 'none'}
                        />
                      )}
                    </div>
                    {imageUploading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-full z-20">
                        <Loader2 className="text-white animate-spin" size={28} />
                      </div>
                    )}
                    <label 
                      className="absolute bottom-1 right-1 bg-[#1f7a63] hover:bg-[#155a49] text-white w-10 h-10 rounded-full border-3 border-white flex items-center justify-center cursor-pointer shadow-md transition-all active:scale-90 z-20 group-hover:scale-105"
                      title={t("Upload Profile Picture")}
                    >
                      <Camera size={18} />
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleImageUpload}
                        className="hidden"
                        disabled={formLoading}
                      />
                    </label>
                  </div>

                  <div className="mb-1">
                    <h2 className="text-2xl font-extrabold text-slate-900">{formData.name || t("Customer Account")}</h2>
                    <p className="text-xs text-slate-500 font-medium flex items-center justify-center sm:justify-start gap-1.5 mt-1">
                      <Camera size={14} className="text-[#1f7a63]" />
                      {t("Click camera icon to upload a new profile photo")}
                    </p>
                  </div>
                </div>
              </div>

              {/* Form Body */}
              <div className="p-6 sm:p-10 space-y-8">
                {formError && (
                  <div className="p-4 bg-red-50/80 border border-red-200 text-red-700 rounded-2xl text-xs font-semibold flex items-center gap-2">
                    <Info size={16} className="flex-shrink-0 text-red-500" />
                    <span>{formError}</span>
                  </div>
                )}

                {/* Personal Information Section */}
                <div className="space-y-4">
                  <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                    <User size={14} className="text-[#1f7a63]" />
                    {t("Personal Details")}
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                    {/* Full Name */}
                    <div className="sm:col-span-2 lg:col-span-1 space-y-1.5">
                      <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                        {t("Full Name")} <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <User className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <input
                          type="text"
                          required
                          value={formData.name}
                          onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                          placeholder={t("Enter your full name")}
                          className="w-full text-sm pl-10 pr-4 py-3 bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:border-[#1f7a63] focus:ring-2 focus:ring-[#1f7a63]/20 focus:bg-white transition-all font-medium text-slate-800 placeholder:text-slate-400"
                          disabled={formLoading}
                        />
                      </div>
                    </div>

                    {/* Gender */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700">{t("Gender")}</label>
                      <select
                        value={formData.gender}
                        onChange={(e) => setFormData(prev => ({ ...prev, gender: e.target.value }))}
                        className="w-full text-sm px-3.5 py-3 bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:border-[#1f7a63] focus:ring-2 focus:ring-[#1f7a63]/20 focus:bg-white transition-all font-medium text-slate-800 cursor-pointer"
                        disabled={formLoading}
                      >
                        <option value="">{t("Select Gender")}</option>
                        <option value="male">{t("Male")}</option>
                        <option value="female">{t("Female")}</option>
                        <option value="other">{t("Other")}</option>
                        <option value="prefer-not-to-say">{t("Prefer not to say")}</option>
                      </select>
                    </div>

                    {/* Date of Birth */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700">{t("Date of Birth")}</label>
                      <div className="relative">
                        <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <input
                          type="date"
                          max={todayIso()}
                          value={formData.dateOfBirth}
                          onChange={(e) => setFormData(prev => ({ ...prev, dateOfBirth: e.target.value }))}
                          className="w-full text-sm pl-10 pr-4 py-3 bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:border-[#1f7a63] focus:ring-2 focus:ring-[#1f7a63]/20 focus:bg-white transition-all font-medium text-slate-800 cursor-pointer"
                          disabled={formLoading}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <hr className="border-slate-100" />

                {/* Contact Information Section */}
                <div className="space-y-4">
                  <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                    <Mail size={14} className="text-[#1f7a63]" />
                    {t("Contact Information")}
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                    {/* Email Address */}
                    <div className="space-y-1.5">
                      <label className="text-xs font-bold text-slate-700">{t("Email Address")}</label>
                      <div className="relative">
                        <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <input
                          type="email"
                          value={formData.email}
                          onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                          placeholder={t("name@example.com")}
                          className="w-full text-sm pl-10 pr-4 py-3 bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:border-[#1f7a63] focus:ring-2 focus:ring-[#1f7a63]/20 focus:bg-white transition-all font-medium text-slate-800 placeholder:text-slate-400"
                          disabled={formLoading}
                        />
                      </div>
                    </div>

                    {/* Phone Number (Read-Only) */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-700">{t("Phone Number (Read-Only)")}</label>
                        <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200/60 flex items-center gap-1">
                          <Lock size={10} /> {t("Read-Only")}
                        </span>
                      </div>
                      <div className="relative">
                        <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <input
                          type="text"
                          value={currentUser?.phone || ""}
                          disabled
                          className="w-full text-sm pl-10 pr-4 py-3 bg-slate-100/80 border border-slate-200 rounded-xl font-semibold text-slate-500 cursor-not-allowed select-none"
                        />
                      </div>
                      <p className="text-[11px] text-slate-500 font-medium flex items-center gap-1 mt-1">
                        <Info size={12} className="text-slate-400 flex-shrink-0" />
                        {t("Phone number is linked to auth and cannot be changed.")}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex items-center justify-end gap-4 pt-6 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="w-full sm:w-auto px-8 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 py-3 rounded-xl font-bold text-sm transition-all active:scale-95 cursor-pointer shadow-xs"
                    disabled={formLoading}
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="submit"
                    className="w-full sm:w-auto px-10 bg-gradient-to-r from-[#1f7a63] to-[#175d4b] hover:from-[#175d4b] hover:to-[#0f3d32] text-white py-3 rounded-xl font-bold text-sm transition-all active:scale-95 flex items-center justify-center gap-2 shadow-md hover:shadow-lg cursor-pointer"
                    disabled={formLoading}
                  >
                    {formLoading ? (
                      <>
                        <Loader2 className="animate-spin" size={18} />
                        <span>{t("Saving...")}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={18} />
                        <span>{t("Save Changes")}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </form>
        </main>
      </div>
    );
  }

  // Render Main Profile Screen
  return (
    <div className="bg-[#f6f8f7] text-slate-800 min-h-screen pb-20 font-sans">
      {/* Top Fixed Header */}
      <header className="fixed top-0 left-0 w-full md:left-64 md:w-[calc(100%_-_16rem)] z-40 bg-white flex justify-between items-center px-5 h-14 shadow-sm border-b border-[#bec9c3]/20">
        <button onClick={onGoBack} className="text-primary cursor-pointer active:scale-95 transition-all w-8 h-8 rounded-full flex items-center justify-center hover:bg-slate-100">
          <ArrowLeft size={24} />
        </button>
        <h1 className="text-xl font-extrabold text-primary text-center">{t("Profile")}</h1>
        <div className="w-8" />
      </header>

      <main className="pt-20 pb-10 px-4 sm:px-8 lg:px-10 w-full max-w-7xl mx-auto">
        {/* Profile green banner (Mobile) */}
        <section className="md:hidden bg-gradient-to-b from-[#1f7a63] to-[#175d4b] px-5 pt-8 pb-10 text-white rounded-3xl shadow-md relative overflow-hidden mb-6">
          <div className="absolute right-[-20px] top-[-10px] opacity-10 pointer-events-none">
            <User className="text-[130px]" style={{ fontVariationSettings: "'FILL' 1" }} />
          </div>

          <div className="relative z-10 flex items-center gap-4">
            <div className="relative flex-shrink-0">
              <div className="relative w-16 h-16 rounded-full border-2 border-white/40 overflow-hidden shadow-sm bg-white/20 flex items-center justify-center font-bold text-white text-[24px]">
                <span className="z-0">{currentUser?.name ? currentUser.name.charAt(0).toUpperCase() : "U"}</span>
                {currentUser?.profileImage && currentUser.profileImage.trim() !== "" && (
                  <img
                    alt={t("Profile")}
                    className="absolute inset-0 w-full h-full object-cover z-10"
                    src={currentUser.profileImage}
                    onError={(e) => e.target.style.display = 'none'}
                  />
                )}
              </div>
            </div>

            <div className="flex flex-col">
              <h2 className="text-[20px] font-extrabold text-white leading-tight">{currentUser?.name || ""}</h2>
              <p className="text-sm text-white/90">
                {currentUser?.city} {currentUser?.createdAt ? <>{t("· Subscriber since")} {new Date(currentUser.createdAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}</> : null}
              </p>
            </div>
          </div>
        </section>

        {/* Content list buttons */}
        <div className="flex flex-col gap-4 relative z-10">
          {/* Customer Details setup */}
          <div onClick={handleOpenEdit} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-primary/10 p-2 rounded-xl text-primary flex items-center justify-center">
                <User className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Customer Details")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">
                  {currentUser?.name || ""} · {currentUser?.email || t("No email set")}
                </p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              {/* <span>View & Edit</span> */}
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* Wallet credit list */}
          <div onClick={onGoToWallet} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer group">
            <div className="flex items-center gap-3">
              <div className="bg-amber-100/35 p-2 rounded-xl text-brand-amber flex items-center justify-center group-active:scale-95 transition-transform">
                <Wallet className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Wallet balance")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">{t("{{walletCredits}} active credits", { walletCredits: money(walletCredits) })}</p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 group-active:translate-x-1 transition-transform">
              {/* <span>View</span> */}
              <ArrowRight className="text-[18px]" />
            </button>
          </div>

          {/* Language Selection Card */}
          <div className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all">
            <div className="flex items-center gap-3 w-full justify-between">
              <div className="flex items-center gap-3">
                <div className="bg-[#1f7a63]/10 p-2 rounded-xl text-primary flex items-center justify-center">
                  <Globe className="text-[22px]" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Change Language")}</h3>
                  <p className="text-xs text-on-surface-variant font-medium">{t("Select your preferred language")}</p>
                </div>
              </div>
              <LanguageSwitcher selectClassName="bg-transparent border border-[#bec9c3]/40 rounded-xl px-2 py-1.5 text-xs font-bold focus:outline-none cursor-pointer text-[#1b1c1c] dark:bg-[#1a1a1a] dark:text-white" />
            </div>
          </div>

          {/* Subscription setup */}
          <div onClick={onGoToSubscription} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-[#1f7a63]/10 p-2 rounded-xl text-primary flex items-center justify-center">
                <ClipboardList className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("My Subscription")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">{t("Change plan, maker, slots or address")}</p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              {/* <span>Manage</span> */}
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* Office Meal Plan */}
          {currentUser?.officeMealPlan && (
            <div className="bg-[#1f7a63] text-white rounded-2xl p-4 shadow-md flex items-center justify-between hover:bg-[#155a49] transition-all cursor-pointer">
              <div className="flex items-center gap-3">
                <div className="bg-white/20 p-2 rounded-xl text-white flex items-center justify-center">
                  <Building2 className="text-[22px]" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-white">{t("Office Meal Plan")}</h3>
                  <p className="text-xs text-white/90 font-medium mt-0.5">
                    {currentUser.officeMealPlan.vendor?.restaurantName} · {currentUser.officeMealPlan.mealPlan?.name}
                  </p>
                </div>
              </div>
              <button className="text-white hover:text-white/80 font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
                <ArrowRight className="text-sm" />
              </button>
            </div>
          )}

          {/* Diet preferences */}
          <div onClick={onGoToDietAndAllergens} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-[#fea619]/10 p-2 rounded-xl text-[#fea619] flex items-center justify-center">
                <Utensils className="text-[22px]" style={{ fontVariationSettings: "'FILL' 1" }} />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Diet & Allergens")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">
                  {dietaryPrefs.dietType} · {dietaryPrefs.allergies.length > 0 ? dietaryPrefs.allergies.slice(0, 2).join(", ") + (dietaryPrefs.allergies.length > 2 ? "..." : "") : t("No allergies")}
                </p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              {/* <span>Edit</span> */}
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* Invoice preferences mappings */}
          <div onClick={onGoToInvoiceSettings} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-[#e4e2e1] p-2 rounded-xl text-[#3e4945] flex items-center justify-center">
                <Receipt className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Invoice Preferences")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">
                  {invoicePrefs.receiptType === "simple" ? t("Simple receipt Only") : t("VAT: {{companyName}}", { companyName: invoicePrefs.companyName })}
                </p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              {/* <span>Change</span> */}
              <ArrowRight className="text-sm" />
            </button>
          </div>


          {/* Amendment v2 Extra: addresses (U/V), notifications & privacy (W/I/H/AI), one-time orders (AG/M), invoices (J) */}
          <InvoiceDeliveryCard onShowToast={onShowNotificationToast} />
          {[
            { to: "/user/addresses", icon: MapPin, title: t("My addresses"), hint: t("Home, office and up to 3 more"), tone: "bg-[#1f7a63]/10 text-primary" },
            { to: "/user/notification-settings", icon: Bell, title: t("Notifications & privacy"), hint: t("Choose what we send you"), tone: "bg-sky-50 text-sky-600" },
            { to: "/user/one-time-orders", icon: ShoppingBag, title: t("Single meals & pre-orders"), hint: t("Orders outside your subscription"), tone: "bg-amber-50 text-amber-600" },
          ].map(({ to, icon: Icon, title, hint, tone }) => (
            <div key={to} onClick={() => navigate(to)} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
              <div className="flex items-center gap-3">
                <div className={`p-2 rounded-xl flex items-center justify-center ${tone}`}>
                  <Icon className="text-[22px]" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-[#1a1c1a]">{title}</h3>
                  <p className="text-xs text-on-surface-variant font-medium">{hint}</p>
                </div>
              </div>
              <ArrowRight className="text-sm text-primary" />
            </div>
          ))}

          <div onClick={onGoToSupport} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-primary/10 p-2 rounded-xl text-primary flex items-center justify-center">
                <HelpCircle className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Help & Support")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">{t("Raise complaints or view tickets")}</p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* Refund Requests */}
          <div onClick={() => navigate("/user/service")} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-amber-50 p-2 rounded-xl text-amber-500 flex items-center justify-center">
                <Receipt className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("Refunds & Complaints")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">{t("Request order refunds or report issues")}</p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* About Us */}
          <div onClick={() => navigate("/user/about", { state: { backTo: "/user/profile" } })} className="bg-white rounded-2xl p-4 shadow-sm flex items-center justify-between border border-[#bec9c3]/20 hover:border-primary/30 transition-all cursor-pointer">
            <div className="flex items-center gap-3">
              <div className="bg-blue-50 p-2 rounded-xl text-blue-500 flex items-center justify-center">
                <Info className="text-[22px]" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-[#1a1c1a]">{t("About Us")}</h3>
                <p className="text-xs text-on-surface-variant font-medium">{t("Learn more about our mission")}</p>
              </div>
            </div>
            <button className="text-primary hover:text-primary-container font-extrabold text-xs flex items-center gap-1 active:scale-95 transition-transform">
              <ArrowRight className="text-sm" />
            </button>
          </div>

          {/* Referral Card */}
          {referral?.rewardAmount > 0 && (
          <div className="bg-primary hover:bg-[#155a49] text-white rounded-2xl p-5 shadow-md flex items-center justify-between overflow-hidden relative transition-all duration-300">
            <div className="flex items-center gap-4 z-10">
              <div className="bg-white/20 p-2.5 rounded-xl">
                <Gift className="text-white text-[24px]" />
              </div>
              <div className="space-y-0.5">
                <h3 className="text-base font-bold text-white">{t("Referral Programme")}</h3>
                <p className="text-xs text-white/80 font-medium">{t("Invite friends and earn {{amount}} in your wallet for each new customer", { amount: money(referral.rewardAmount) })}</p>
                {referral.referralCount > 0 && (
                  <p className="text-[11px] text-white/90 font-bold">{t("{{count}} friends joined · {{amount}} earned", { count: referral.referralCount, amount: money(referral.totalReferralEarnings) })}</p>
                )}
              </div>
            </div>
            <button onClick={handleShareReferral} className="bg-white hover:bg-slate-50 text-primary px-5 py-2 rounded-full font-bold text-xs z-10 transition-transform active:scale-95 shadow">
              {t("Share")}
            </button>
            <div className="absolute right-[-20px] top-[-10px] opacity-10 pointer-events-none">
              <Gift className="text-[120px]" />
            </div>
          </div>
          )}


          {/* Danger zone actions */}
          <div className="mt-6 mb-4 flex flex-col gap-3">
            <h4 className="text-[11px] font-bold text-[#6e7a74] px-1 uppercase tracking-widest">
              {t("Account Actions")}
            </h4>
            <div className="bg-white rounded-2xl overflow-hidden border border-[#bec9c3]/20 shadow-sm divide-y divide-[#bec9c3]/20">
              <button onClick={onLogout} className="w-full flex items-center gap-3 p-4 hover:bg-slate-50 transition-colors active:bg-slate-100 text-left">
                <LogOut className="text-primary" />
                <span className="font-bold text-[13px] text-primary"> {t("Logout")}</span>
              </button>
              {deletion ? (
                <div className="w-full flex items-start gap-3 p-4 bg-red-50/60">
                  <Trash2 className="text-brand-red shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-[13px] text-brand-red">{t("Account deletion requested")}</p>
                    <p className="text-[12px] text-[#3e4945]">
                      {t("Your personal data will be deleted by {{date}}. Contact support if you change your mind.", { date: new Date(deletion.dueAt).toLocaleDateString(getCurrentLanguage(), { day: "numeric", month: "long", year: "numeric" }) })}
                    </p>
                  </div>
                </div>
              ) : (
              <button onClick={() => setShowDangerDialog("Delete My Account")} className="w-full flex items-center gap-3 p-4 hover:bg-slate-50 transition-colors active:bg-slate-100 text-left shadow-inner">
                <Trash2 className="text-brand-red" />
                <span className="font-bold text-[13px] text-brand-red"> {t("Delete My Account")}</span>
              </button>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Confirmation prompt modals */}
      {showDangerDialog && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 z-[100] animate-in fade-in duration-300">
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <h4 className="text-[18px] font-extrabold text-on-surface">{t("Confirm Action")}</h4>
            {showDangerDialog === "Delete My Account" && (
              <p className="text-[13px] text-brand-red font-semibold leading-relaxed">
                {t("Your personal data will be deleted within 30 days. Financial records are kept in anonymous form, as EU tax law requires.")}
              </p>
            )}
            <p className="text-[13px] text-on-surface-variant font-medium leading-relaxed">
              <Trans t={t} i18nKey={"Are you sure you want to proceed with <0>\"{{showDangerDialog}}\"</0>? This may affect your automated weekly billing cycle."} defaults={"Are you sure you want to proceed with <0>\"{{showDangerDialog}}\"</0>? This may affect your automated weekly billing cycle."} values={{ showDangerDialog }} components={[<strong />]} />
            </p>
            <div className="flex gap-3 pt-2">
              <button onClick={() => setShowDangerDialog(null)} className="flex-1 border border-[#bec9c3] text-[#3e4945] py-2.5 rounded-xl font-bold text-xs active:scale-95 transition-transform">
                {t("Cancel")}
              </button>
              <button onClick={() => handleDangerActionConfirm(showDangerDialog)} className="flex-1 bg-brand-red text-white py-2.5 rounded-xl font-bold text-xs active:scale-95 transition-transform shadow-md">
                {t("Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
