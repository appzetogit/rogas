/**
 * VAT number and bank account checks for vendor registration, by the country of the vendor's delivery zone
 * (FoodZone.country, e.g. "Poland"). The same rules live in Frontend/src/shared/utils/taxBankValidation.js so the form
 * can say what is wrong before submitting — keep both in step.
 *
 *   EU country   VAT = the country's VAT format (Poland: NIP with its checksum); the country prefix is added when left out.
 *                Bank = an IBAN (length per country + mod-97 checksum); in Poland 26 digits (NRB) count as a PL IBAN.
 *   India        VAT field = GSTIN; bank = a 9–18 digit account number.
 *   other        VAT = 4–20 letters/digits; bank = a valid IBAN or 6–34 letters/digits.
 */

const COUNTRY_CODES = {
    austria: 'AT', belgium: 'BE', bulgaria: 'BG', croatia: 'HR', cyprus: 'CY', czechia: 'CZ', 'czech republic': 'CZ',
    denmark: 'DK', estonia: 'EE', finland: 'FI', france: 'FR', germany: 'DE', greece: 'GR', hungary: 'HU', ireland: 'IE',
    italy: 'IT', latvia: 'LV', lithuania: 'LT', luxembourg: 'LU', malta: 'MT', netherlands: 'NL', poland: 'PL',
    portugal: 'PT', romania: 'RO', slovakia: 'SK', slovenia: 'SI', spain: 'ES', sweden: 'SE', india: 'IN'
};

/** National part of an EU VAT number, keyed by its VAT prefix (Greece uses EL). */
const EU_VAT = {
    AT: /^U\d{8}$/, BE: /^[01]\d{9}$/, BG: /^\d{9,10}$/, CY: /^\d{8}[A-Z]$/, CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/,
    EE: /^\d{9}$/, EL: /^\d{9}$/, ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^\d{8}$/, FR: /^[A-HJ-NP-Z0-9]{2}\d{9}$/, HR: /^\d{11}$/,
    HU: /^\d{8}$/, IE: /^(\d{7}[A-W][A-IW]?|\d[A-Z+*]\d{5}[A-W])$/, IT: /^\d{11}$/, LT: /^(\d{9}|\d{12})$/, LU: /^\d{8}$/,
    LV: /^\d{11}$/, MT: /^\d{8}$/, NL: /^\d{9}B\d{2}$/, PL: /^\d{10}$/, PT: /^\d{9}$/, RO: /^\d{2,10}$/, SE: /^\d{12}$/,
    SI: /^\d{8}$/, SK: /^\d{10}$/
};
const VAT_EXAMPLE = { PL: 'PL5260250274', DE: 'DE123456789', FR: 'FR40303265045', IN: '27AAPFU0939F1ZV' };

const IBAN_LENGTH = {
    AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22,
    DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21,
    HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21,
    MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24,
    RS: 22, SA: 24, SC: 31, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20
};

export const countryCodeOf = (country) => {
    const s = String(country || '').trim();
    if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
    return COUNTRY_CODES[s.toLowerCase()] || '';
};
const isEu = (code) => Boolean(EU_VAT[code === 'GR' ? 'EL' : code]);
const clean = (v) => String(v || '').replace(/[\s.\-_/]/g, '').toUpperCase();

/** Polish NIP checksum (weights 6 5 7 2 3 4 5 6 7, mod 11). */
export const isValidNip = (digits) => {
    if (!/^\d{10}$/.test(digits)) return false;
    const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
    const sum = w.reduce((s, x, i) => s + x * Number(digits[i]), 0);
    return sum % 11 === Number(digits[9]);
};

/** IBAN: known country length + ISO 13616 mod-97 checksum. */
export const isValidIban = (iban) => {
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(iban)) return false;
    const len = IBAN_LENGTH[iban.slice(0, 2)];
    if (len && iban.length !== len) return false;
    const rearranged = iban.slice(4) + iban.slice(0, 4);
    let rest = 0;
    for (const ch of rearranged) {
        const n = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
        for (const d of n) rest = (rest * 10 + Number(d)) % 97;
    }
    return rest === 1;
};

/** Returns { ok, value (normalised), message }. */
export const validateVatNumber = (raw, country) => {
    const code = countryCodeOf(country);
    let v = clean(raw);
    if (!v) return { ok: false, message: 'VAT number is required' };
    if (code === 'IN') {
        return /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v)
            ? { ok: true, value: v }
            : { ok: false, message: `Enter a valid GSTIN (15 characters, e.g. ${VAT_EXAMPLE.IN})` };
    }
    if (isEu(code)) {
        const prefix = code === 'GR' ? 'EL' : code;
        if (v.startsWith(prefix)) v = v.slice(prefix.length);
        else if (/^[A-Z]{2}/.test(v) && EU_VAT[v.slice(0, 2)]) {
            // Another EU country's VAT number (a company registered there) is fine when it is valid for that country.
            const other = v.slice(0, 2);
            return EU_VAT[other].test(v.slice(2)) && (other !== 'PL' || isValidNip(v.slice(2)))
                ? { ok: true, value: v }
                : { ok: false, message: `Enter a valid ${other} VAT number` };
        }
        const example = VAT_EXAMPLE[prefix] ? ` (e.g. ${VAT_EXAMPLE[prefix]})` : '';
        if (!EU_VAT[prefix].test(v)) return { ok: false, message: `Enter a valid ${prefix} VAT number${example}` };
        if (prefix === 'PL' && !isValidNip(v)) return { ok: false, message: `This NIP is not valid — please check the digits${example}` };
        return { ok: true, value: `${prefix}${v}` };
    }
    return /^[A-Z0-9]{4,20}$/.test(v) ? { ok: true, value: v } : { ok: false, message: 'Enter a valid VAT / tax number (4–20 letters or digits)' };
};

/** Returns { ok, value (normalised), message }. */
export const validateBankAccount = (raw, country) => {
    const code = countryCodeOf(country);
    let v = clean(raw);
    if (!v) return { ok: false, message: 'Bank account number is required' };
    if (code === 'IN') {
        return /^\d{9,18}$/.test(v) ? { ok: true, value: v } : { ok: false, message: 'Enter a valid bank account number (9–18 digits)' };
    }
    if (code === 'PL' && /^\d{26}$/.test(v)) v = `PL${v}`; // Polish NRB written without the country code
    if (isValidIban(v)) return { ok: true, value: v };
    if (isEu(code) || /^[A-Z]{2}\d{2}/.test(v)) {
        return { ok: false, message: code === 'PL' ? 'Enter a valid IBAN (PL + 26 digits) — the check digits do not match' : 'Enter a valid IBAN — the length or check digits do not match' };
    }
    return /^[A-Z0-9]{6,34}$/.test(v) ? { ok: true, value: v } : { ok: false, message: 'Enter a valid bank account number or IBAN' };
};
