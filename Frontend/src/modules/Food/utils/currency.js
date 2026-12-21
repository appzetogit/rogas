import { formatMoney, platformCurrency } from "@/shared/payments/money";

/**
 * Format an amount for the admin panel.
 * @param {number} amount - Amount to format
 * @param {string} [currency] - ISO currency code of this particular record (e.g. a payment/order/withdrawal's own
 *   `currency` field). Pass it whenever the data has one — admin lists can span more than one country/currency.
 *   Falls back to the platform's own currency (its default country's, see platformCurrency) when
 *   the record doesn't carry one.
 * @returns {string} - Formatted amount string, e.g. "12,50 zł" / "PLN 12.50"
 */
export const formatCurrency = (amount, currency) => formatMoney(amount, currency || platformCurrency());
