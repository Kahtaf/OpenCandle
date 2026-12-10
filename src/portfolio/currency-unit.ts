/** Units are case-sensitive: GBp is pence, while GBP is pounds. */
export interface CurrencyUnit {
  raw: string;
  currency: string;
  scale: number;
}

const majorCurrencies = new Set(Intl.supportedValuesOf("currency"));

/** Yahoo minor units: pence, South African cents, and Israeli agorot. */
const MINOR_UNITS = new Map([
  ["GBp", "GBP"],
  ["GBX", "GBP"],
  ["ZAc", "ZAR"],
  ["ILA", "ILS"],
]);

export function normalizeCurrencyUnit(raw: string | null | undefined): CurrencyUnit | null {
  const major = raw ? MINOR_UNITS.get(raw) : undefined;
  if (raw && major) return { raw, currency: major, scale: 0.01 };
  if (!raw || !majorCurrencies.has(raw)) return null;
  return { raw, currency: raw, scale: 1 };
}

/** A plain US ticker, including hyphenated share classes such as BRK-B. */
const PLAIN_US_TICKER = /^[A-Z]{1,5}(?:-[A-Z]{1,2})?$/;

/**
 * "USD" for a plain US ticker, null for anything else. Only for figures whose
 * data states no currency (Alpha Vantage earnings): a US listing reports them in
 * dollars, while a symbol with an exchange suffix stays unlabelled, not guessed.
 */
export function plainUsTickerCurrency(symbol: string | null | undefined): "USD" | null {
  return typeof symbol === "string" && PLAIN_US_TICKER.test(symbol.trim().toUpperCase())
    ? "USD"
    : null;
}

/** A statement's reporting currency as a major ISO code; null when absent or not a major unit. */
export function parseReportingCurrency(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const unit = normalizeCurrencyUnit(raw.trim());
  return unit?.scale === 1 ? unit.currency : null;
}
