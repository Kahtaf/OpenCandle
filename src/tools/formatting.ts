export function formatLargeNumber(value: number): string {
  if (value < 0) return `-${formatLargeNumber(-value)}`;
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  return value.toLocaleString();
}

/** A large money figure with magnitude suffix; a loss reads -$4.17B, not $-4.17B. */
export function formatLargeMoney(value: number, currency: string | null | undefined): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}${currencyPrefix(currency)}${formatLargeNumber(Math.abs(value))}`;
}

export function currencyPrefix(currency: string | null | undefined): string {
  if (!currency) return "";
  return currency === "USD" ? "$" : `${currency} `;
}

/** A currency's minor-unit digits (USD 2, JPY 0, KWD 3); 2 when none is stated. */
export function currencyDigits(currency: string | null | undefined): number {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return 2;
  // A currency-style format always resolves its digits; the lib type is just wider.
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits as number;
}

export function formatMoney(value: number, currency: string | null | undefined): string {
  return `${currencyPrefix(currency)}${value.toFixed(currencyDigits(currency))}`;
}

/** Per-share figures keep two decimals when they have them, even in a currency with none (26.65 yen). */
export function formatEps(value: number, currency: string | null | undefined): string {
  const digits = currencyDigits(currency);
  const scaled = value * 10 ** digits;
  const places = Math.abs(scaled - Math.round(scaled)) < 1e-6 ? digits : Math.max(digits, 2);
  return `${currencyPrefix(currency)}${value.toFixed(places)}`;
}
