import { unitMoneyDigits } from "../../../../../../src/tools/formatting.js";
import { currencyDigits, epsDigits } from "../../../lib/financial-format.js";

export function extractDetails(message) {
  const details = message?.details;
  // Only UI-run results are wrapped as { source, args, value }; a tool's own details may have a `value`.
  const wrapped = details?.source !== undefined ? details.value : undefined;
  return wrapped ?? details ?? {};
}

export function formatLargeNumber(n) {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toLocaleString();
}

/** A price after its prefix. Pass the symbol where it is known, so a currency rate keeps its decimals. */
export function formatPrice(n, prefix = "$", symbol) {
  if (!Number.isFinite(n)) return "—";
  return `${prefix}${n.toFixed(unitMoneyDigits(n, prefixCurrency(prefix), symbol))}`;
}

/** The size of a change in `price`, at the precision that price is shown to. */
export function formatPriceChange(change, price, prefix = "$", symbol) {
  const reference = Number.isFinite(price) ? price : change;
  const digits = unitMoneyDigits(change, prefixCurrency(prefix), symbol, reference);
  return `${prefix}${Math.abs(change).toFixed(digits)}`;
}

function prefixCurrency(prefix) {
  return prefix === "$" ? "USD" : String(prefix ?? "").trim();
}

/** Minor-unit digits for the currency a prefix names ("$" 2, "JPY " 0); 2 when bare. */
function prefixDigits(prefix) {
  return currencyDigits(prefixCurrency(prefix));
}

/** A per-share figure after its prefix, with two decimals only when it has them in a zero-digit currency. */
export function formatEps(n, prefix) {
  if (!Number.isFinite(n)) return "—";
  return `${prefix}${n.toFixed(epsDigits(n, prefixDigits(prefix)))}`;
}

/** "$" for USD, "GBP " for other ISO codes, nothing when the provider reported none. */
export function currencyPrefix(currency) {
  if (!currency) return "";
  return currency === "USD" ? "$" : `${currency} `;
}

export function formatPercent(n) {
  if (!Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

/** Percent change, or null when the base is zero or negative and a percent would mislead. */
export function growthPercent(current, base) {
  if (!Number.isFinite(current) || !Number.isFinite(base) || base <= 0) return null;
  return ((current - base) / base) * 100;
}

function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: calendarTimeZone(value),
  });
}

/** A date-only value parses as UTC midnight, so it must print in UTC to keep its day. */
function calendarTimeZone(value) {
  return isDateOnly(value) ? "UTC" : undefined;
}

export function formatDateShort(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: calendarTimeZone(value),
  });
}

/** Chart time of a bar in epoch seconds; a bar with only a date sits at its UTC midnight. */
export function barTime(bar) {
  if (Number.isFinite(bar.timestamp)) return bar.timestamp;
  return Date.parse(`${String(bar.date ?? "").slice(0, 10)}T00:00:00.000Z`) / 1000;
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnly(value) {
  return typeof value === "string" && DATE_ONLY_PATTERN.test(value);
}

export function formatCalendarDate(dateOnly) {
  const [year, month, day] = dateOnly.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDateTime(date) {
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function relativeTime(value) {
  if (!value) return "—";
  const d = new Date(value).getTime();
  if (Number.isNaN(d)) return String(value);
  const diff = Date.now() - d;
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "just now";
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return formatDate(value);
}

export function stripOpenCandleTags(text) {
  return String(text || "")
    .replace(/\[OPENCANDLE_[A-Z_]+[^\]]*\]\s*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
