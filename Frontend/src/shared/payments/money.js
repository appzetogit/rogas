import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchPaymentMethods } from "./api";

/**
 * Shows amounts in the currency a customer actually pays in.
 *
 * The server decides that currency from the city of the zone (or the vendor's zone, or a city, or the phone country) and
 * the platform's default country, exactly as it does when it charges, so what is shown and what is charged can never
 * disagree. An answer is reused for a few minutes and asked again when the app comes back to the foreground, so a
 * currency the admin changes on a city reaches open apps without a reload. Until an answer arrives the last known
 * currency is used, so numbers never flash a wrong symbol twice.
 */

const REMEMBER_KEY = "dmb_display_currency";
const FALLBACK_CURRENCY = "PLN";

const known = new Map(); // scope -> { currency, at }
const pending = new Map(); // scope -> Promise<string | null>
const FRESH_MS = 5 * 60 * 1000; // an answer is reused this long
const RECHECK_MS = 30 * 1000; // coming back to the app re-asks answers older than this

const scopeKey = ({ zoneId, vendorId, cityId, country, dialCode } = {}) => [zoneId || "", vendorId || "", country || "", dialCode || "", cityId || ""].join("|");
const isDefaultScope = (key) => key === "||||";
const knownCurrency = (key) => known.get(key)?.currency;

const remembered = () => {
  try {
    const v = localStorage.getItem(REMEMBER_KEY);
    return /^[A-Z]{3}$/.test(v || "") ? v : null;
  } catch {
    return null;
  }
};
const remember = (currency) => {
  try {
    localStorage.setItem(REMEMBER_KEY, currency);
  } catch {
    /* private mode: the answer is simply asked for again next visit */
  }
};

const resolveCurrency = (scope, key, maxAge = FRESH_MS) => {
  const hit = known.get(key);
  if (hit && Date.now() - hit.at < maxAge) return Promise.resolve(hit.currency);
  if (pending.has(key)) return pending.get(key);
  const request = fetchPaymentMethods(scope)
    .then((data) => {
      const currency = /^[A-Z]{3}$/.test(data?.currency || "") ? data.currency : null;
      if (currency) {
        known.set(key, { currency, at: Date.now() });
        if (isDefaultScope(key)) remember(currency);
      }
      return currency || hit?.currency || null;
    })
    .catch(() => null)
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
};

/**
 * The platform's own currency (its default country's), for code outside React or for admin totals across cities: the
 * last answer for the default scope, else the remembered one, else PLN. `useMoney()` keeps it up to date.
 */
export const platformCurrency = () => knownCurrency("||||") || remembered() || FALLBACK_CURRENCY;

/** The platform currency's symbol ("zł", "€", "₹") for screens that print a symbol before a number they format themselves. */
export const platformCurrencySymbol = () => currencySymbol(platformCurrency());

/** Formats `amount` in `currency` for `language`. Empty or non-numeric input shows a dash. `compact` drops the decimals of whole amounts. */
export const formatMoney = (amount, currency = FALLBACK_CURRENCY, language = "en", { compact = false } = {}) => {
  if (amount === null || amount === undefined || amount === "") return "—";
  const value = Number(amount);
  if (!Number.isFinite(value)) return "—";
  // Whole amounts lose their empty decimals ("12 zł"); anything else keeps the currency's normal ones ("12,50 zł").
  const digits = compact && Number.isInteger(value) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {};
  for (const locale of [language, "en"]) {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency, ...digits }).format(value);
    } catch {
      /* unknown locale code: try English next */
    }
  }
  return `${value.toFixed(2)} ${currency}`;
};

/** The symbol alone ("zł", "€", "₹"), for an input adornment. */
export const currencySymbol = (currency = FALLBACK_CURRENCY, language = "en") => {
  for (const locale of [language, "en"]) {
    try {
      const part = new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency");
      if (part) return part.value;
    } catch {
      /* try English next */
    }
  }
  return currency;
};

/**
 * `const { money, currency, symbol } = useMoney({ zoneId })`
 * `money(12.5)` -> "12,50 zł" (Polish) / "PLN 12.50" (English); `money(12, { compact: true })` -> "12 zł" (whole amounts only);
 * `money(12.5, { currency: "EUR" })` forces a currency.
 * Scope is optional: without it the platform's default country decides.
 */
/**
 * Without a scope, the vendor, driver and customer apps use the signed-in vendor / driver's zone / customer's area: an Indian shop must see ₹,
 * not the platform's default currency.
 */
const panelScope = () => {
  try {
    const path = window.location.pathname || "";
    if (path.startsWith("/vendor") || path.startsWith("/restaurant") || path.includes("/food/restaurant")) {
      const u = JSON.parse(localStorage.getItem("restaurant_user") || "null");
      const id = u?._id || u?.id || u?.restaurantId;
      if (id) return { vendorId: String(id) };
    }
    if (path.startsWith("/user")) {
      const u = JSON.parse(localStorage.getItem("user_user") || "null");
      const zoneId = localStorage.getItem("userZoneId");
      if (zoneId) return { zoneId };
      if (u?.countryCode) return { dialCode: String(u.countryCode) };
    }
    if (path.includes("/delivery")) {
      const u = JSON.parse(localStorage.getItem("delivery_user") || "null");
      const zoneId = u?.primaryZoneId || (Array.isArray(u?.zoneIds) && u.zoneIds[0]) || u?.zoneId;
      if (zoneId) return { zoneId: String(zoneId?._id || zoneId) };
    }
  } catch { /* no saved session */ }
  return {};
};

export default function useMoney(scopeArg = {}) {
  const { i18n } = useTranslation("common");
  const scope = isDefaultScope(scopeKey(scopeArg)) ? panelScope() : scopeArg;
  const key = scopeKey(scope);
  const [currency, setCurrency] = useState(() => knownCurrency(key) || remembered() || FALLBACK_CURRENCY);

  useEffect(() => {
    let cancelled = false;
    const refresh = (maxAge) => resolveCurrency(scope, key, maxAge).then((resolved) => {
      if (!cancelled && resolved) setCurrency(resolved);
    });
    refresh(FRESH_MS);
    // Live: re-check when the app comes back to the foreground, and every few minutes while it stays open.
    const onVisible = () => { if (document.visibilityState === "visible") refresh(RECHECK_MS); };
    const onFocus = () => refresh(RECHECK_MS);
    const timer = setInterval(() => refresh(FRESH_MS), FRESH_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
    // `scope` is an object literal on every render; its content is captured by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const language = i18n.language;
  // `options.currency` overrides the scope's currency, for a record that stored the currency it was paid in.
  const money = useCallback(
    (amount, options) => formatMoney(amount, /^[A-Z]{3}$/.test(options?.currency || "") ? options.currency : currency, language, options),
    [currency, language]
  );
  return { money, currency, symbol: currencySymbol(currency, language) };
}
