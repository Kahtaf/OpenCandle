const DASH = "—";
const MINUS = "−";
const formatterCache = new Map();

function getFormatter(options) {
  const key = JSON.stringify(options);
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-US", options);
    formatterCache.set(key, formatter);
  }
  return formatter;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * An ISO currency code, or null when the data stated none. Case matters:
 * Yahoo's GBp is pence, so it is not upper-cased into pounds.
 */
function currencyCode(currency) {
  const code = typeof currency === "string" ? currency.trim() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** A plain US ticker, including hyphenated share classes such as BRK-B. */
const PLAIN_US_TICKER = /^[A-Z]{1,5}(?:-[A-Z]{1,2})?$/;

/**
 * "USD" for a plain US ticker, null for anything else. Only for labels whose
 * data states no currency: a US listing is quoted in dollars, while a symbol
 * with an exchange suffix stays unlabelled rather than guessed.
 */
export function plainUsTickerCurrency(symbol) {
  return typeof symbol === "string" && PLAIN_US_TICKER.test(symbol.trim().toUpperCase())
    ? "USD"
    : null;
}

function normalizeSpacing(value) {
  return value.replaceAll("\u00a0", " ");
}

function signFor(value) {
  return value > 0 ? "+" : value < 0 ? MINUS : "";
}

/** A currency's minor-unit digits (USD 2, JPY 0, KWD 3); 2 when none is stated. */
export function currencyDigits(currency) {
  const code = currencyCode(currency);
  if (!code) return 2;
  return getFormatter({ style: "currency", currency: code }).resolvedOptions()
    .maximumFractionDigits;
}

function formatMoneyWithDigits(value, currency, digits) {
  const code = currencyCode(currency);
  if (!code) {
    return formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  return normalizeSpacing(
    getFormatter({
      style: "currency",
      currency: code,
      currencyDisplay: code === "USD" ? "narrowSymbol" : "code",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value),
  );
}

/** A money amount in its currency's own digits; a bare amount when no currency is stated. */
export function formatMoney(value, currency) {
  if (!isFiniteNumber(value)) return DASH;
  return formatMoneyWithDigits(value, currency, currencyDigits(currency));
}

/** Digits for a per-share figure: the currency's own, or two when the figure has a finer fraction. */
export function epsDigits(value, digits) {
  const scaled = value * 10 ** digits;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6 ? digits : Math.max(digits, 2);
}

/** EPS keeps two decimals when it has them, even in a currency with none (26.65 yen). */
export function formatEps(value, currency) {
  if (!isFiniteNumber(value)) return DASH;
  return formatMoneyWithDigits(value, currency, epsDigits(value, currencyDigits(currency)));
}

export function formatPrice(value, currency) {
  if (!isFiniteNumber(value)) return DASH;
  return currency
    ? formatMoney(value, currency)
    : formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatCompactMoney(value, currency) {
  if (!isFiniteNumber(value)) return DASH;
  const code = currencyCode(currency);
  return normalizeSpacing(
    getFormatter({
      ...(code
        ? {
            style: "currency",
            currency: code,
            currencyDisplay: code === "USD" ? "narrowSymbol" : "code",
          }
        : {}),
      notation: "compact",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value),
  );
}

export function formatNumber(value, options = {}) {
  if (!isFiniteNumber(value)) return DASH;
  return getFormatter({
    minimumFractionDigits: options.minimumFractionDigits ?? 0,
    maximumFractionDigits: options.maximumFractionDigits ?? 2,
  }).format(value);
}

export function formatQuantity(value) {
  return formatNumber(value, { maximumFractionDigits: 8 });
}

export function formatCompactNumber(value) {
  if (!isFiniteNumber(value)) return DASH;
  return getFormatter({ notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function formatPercent(value, options = {}) {
  if (!isFiniteNumber(value)) return DASH;
  const decimals = options.decimals ?? 2;
  const numericValue = options.ratio ? value * 100 : value;
  const sign = options.signed ? signFor(numericValue) : "";
  return `${sign}${formatNumber(Math.abs(numericValue), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}%`;
}

export function formatSignedMoney(value, currency) {
  if (!isFiniteNumber(value)) return DASH;
  return `${signFor(value)}${formatMoney(Math.abs(value), currency)}`;
}

export function formatSignedMoneyChange(value, percent, currency) {
  if (!isFiniteNumber(value) || !isFiniteNumber(percent)) return DASH;
  return `${formatSignedMoney(value, currency)} (${formatPercent(percent, {
    decimals: 1,
    signed: true,
  })})`;
}

export function formatChartPrice(value) {
  if (!isFiniteNumber(value)) return DASH;
  const decimals = Math.abs(value) >= 1000 ? 0 : 2;
  return formatNumber(value, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
