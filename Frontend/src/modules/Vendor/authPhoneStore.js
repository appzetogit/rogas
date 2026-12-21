import { SUPPORTED_COUNTRIES } from '../../config/countries';

/**
 * The phone number of the vendor sign-in / sign-up in progress, kept in ONE place for the tab (sessionStorage):
 *   { dialCode: "+91", countryName: "India", local: "9999999999", verifiedFor: "+919999999999" | "" }
 * The phone screen, the OTP screen and the registration form all read it, so going back shows exactly the number and
 * country that were used. `verifiedFor` is set only after the OTP of a NEW number was verified in this tab; the
 * registration form opens only for that number. Cleared once the vendor is signed in or has applied.
 *
 * It replaces two keys that used to clash: "vendor_auth_phone" (digits from the phone screen, but the full number from
 * the app) and "vendor_auth_country" (written only when the country was changed by hand, otherwise +48 was assumed).
 */
const KEY = 'vendor_auth';
const LEGACY_PHONE = 'vendor_auth_phone';
const LEGACY_COUNTRY = 'vendor_auth_country';

const storage = () => {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
};

/** "+919999999999" → { dialCode: "+91", countryName: "India", local: "9999999999" } (longest dial code whose length fits). */
export const splitPhone = (full) => {
  const digits = String(full || '').replace(/[^\d+]/g, '');
  if (!digits.startsWith('+')) return null;
  const candidates = SUPPORTED_COUNTRIES.filter((c) => digits.startsWith(c.code));
  if (!candidates.length) return null;
  const fits = candidates.filter((c) => digits.length - c.code.length === c.phoneLength);
  const pick = (fits.length ? fits : candidates).sort((a, b) => b.code.length - a.code.length)[0];
  return { dialCode: pick.code, countryName: pick.name, local: digits.slice(pick.code.length) };
};

export const fullPhoneOf = (entry) => (entry?.dialCode && entry?.local ? `${entry.dialCode}${entry.local}` : '');

/** "+91 9999999999" for display. */
export const displayPhone = (full) => {
  const parts = splitPhone(full);
  return parts ? `${parts.dialCode} ${parts.local}` : String(full || '');
};

export const readAuthPhone = () => {
  const s = storage();
  if (!s) return null;
  try {
    const entry = JSON.parse(s.getItem(KEY) || 'null');
    if (entry?.dialCode) return entry;
  } catch {
    // fall through to the old keys
  }
  // One-time move from the old keys.
  const legacyPhone = s.getItem(LEGACY_PHONE) || '';
  const legacyCountry = s.getItem(LEGACY_COUNTRY) || '';
  s.removeItem(LEGACY_PHONE);
  s.removeItem(LEGACY_COUNTRY);
  const parts = legacyPhone.startsWith('+') ? splitPhone(legacyPhone) : null;
  if (parts) return writeAuthPhone(parts);
  const country = SUPPORTED_COUNTRIES.find((c) => c.code === legacyCountry);
  if (country) return writeAuthPhone({ dialCode: country.code, countryName: country.name, local: legacyPhone.replace(/\D/g, '').slice(0, country.phoneLength) });
  return null;
};

/** Saves the number being typed or used; any change to it drops the "verified" mark. */
export const writeAuthPhone = ({ dialCode, countryName, local, verifiedFor = '' }) => {
  const entry = { dialCode, countryName: countryName || '', local: String(local || '').replace(/\D/g, ''), verifiedFor };
  const s = storage();
  try {
    s?.setItem(KEY, JSON.stringify(entry));
  } catch {
    // private mode: the in-memory state still works for this page
  }
  return entry;
};

/** The OTP of this (new) number was verified: the registration form may open for it. */
export const markPhoneVerified = (full) => {
  const parts = splitPhone(full) || readAuthPhone();
  if (parts) writeAuthPhone({ ...parts, verifiedFor: full });
};

export const isPhoneVerified = (full) => Boolean(full) && readAuthPhone()?.verifiedFor === full;

export const clearAuthPhone = () => {
  const s = storage();
  try {
    s?.removeItem(KEY);
    s?.removeItem(LEGACY_PHONE);
    s?.removeItem(LEGACY_COUNTRY);
  } catch {
    // ignore
  }
};
