import { fetchPlatformConfig, getPlatformTimeZone } from "./usePlatformConfig";

/**
 * Dates and times in the PLATFORM's time zone, never the browser's. Slot windows, cutoffs and delivery days are wall-clock
 * times there, so a device in another time zone (or a UTC date from toISOString) would show or pick the wrong day or hour.
 */

// Load the config once so the real time zone replaces the default as soon as possible.
fetchPlatformConfig().catch(() => { /* the default time zone is used until it loads */ });

const parts = (date = new Date(), timeZone = getPlatformTimeZone()) => {
  const out = {};
  new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).forEach((p) => { out[p.type] = p.value; });
  return out;
};

/** "YYYY-MM-DD" of today (or today + `offsetDays`) in the platform's time zone. */
export const platformDateStr = (offsetDays = 0) => {
  const p = parts();
  const d = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + offsetDays));
  return d.toISOString().slice(0, 10);
};

/** Minutes since midnight now, in the platform's time zone (compare with "HH:MM" slot times). */
export const platformNowMinutes = () => {
  const p = parts();
  return Number(p.hour) * 60 + Number(p.minute);
};

/** Formats an instant as platform wall-clock time, e.g. a cutoff "Mon, 21 Dec, 10:00". */
export const formatPlatformDateTime = (date, locale, options = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) =>
  new Date(date).toLocaleString(locale, { ...options, timeZone: getPlatformTimeZone() });

/** "HH:MM" (24 h, platform wall-clock as stored) → "1:09 PM" style label, without converting any time zone. */
export const formatSlotTime = (hhmm) => {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(String(hhmm))) return hhmm || "";
  const [h, m] = String(hhmm).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

/**
 * The platform zone's city ("Warsaw") when this device is in ANOTHER time zone, else "". Screens add "(Warsaw time)" to
 * clock times then, so nobody reads 10:00 as their own local time.
 */
export const platformZoneCityIfDifferent = () => {
  const tz = getPlatformTimeZone();
  let device = "";
  try { device = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* unknown device zone */ }
  if (!device || device === tz) return "";
  // Same offset right now (e.g. Berlin vs Warsaw) → same wall clock, no label needed.
  const offset = (zone) => new Date().toLocaleString("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (offset(device) === offset(tz)) return "";
  return tz.split("/").pop().replace(/_/g, " ");
};
