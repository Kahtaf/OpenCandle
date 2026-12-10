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

/** A statement's reporting currency as a major ISO code; null when absent or not a major unit. */
export function parseReportingCurrency(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const unit = normalizeCurrencyUnit(raw.trim());
  return unit?.scale === 1 ? unit.currency : null;
}
