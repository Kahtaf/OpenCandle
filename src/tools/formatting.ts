const LARGE_UNITS = [
  { scale: 1e6, suffix: "M" },
  { scale: 1e9, suffix: "B" },
  { scale: 1e12, suffix: "T" },
];

export function formatLargeNumber(value: number): string {
  if (value < 0) return `-${formatLargeNumber(-value)}`;
  // Also turns -0 into 0.
  if (value === 0) return "0";
  // The largest unit the value reaches, then the next one up when rounding to
  // two places would show 1000 of it (999,999,999 is 1.00B, not 1000.00M).
  let index = LARGE_UNITS.filter((unit) => value >= unit.scale).length - 1;
  if (index < 0) return value.toLocaleString();
  const shown = (i: number) => (value / LARGE_UNITS[i].scale).toFixed(2);
  if (Number(shown(index)) >= 1000 && index < LARGE_UNITS.length - 1) index += 1;
  return `${shown(index)}${LARGE_UNITS[index].suffix}`;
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

/** A per-unit price or cost. Below one it keeps four significant digits, so a sub-cent coin is never 0.00. */
export function formatUnitMoney(value: number, currency: string | null | undefined): string {
  const magnitude = Math.abs(value);
  if (magnitude === 0 || magnitude >= 1) return formatEps(value, currency);
  const places = Math.min(20, 3 - Math.floor(Math.log10(magnitude)));
  const trimmed = value.toFixed(places).replace(/(\.\d{2}\d*?)0+$/, "$1");
  return `${currencyPrefix(currency)}${trimmed}`;
}

/** A coin price with enough decimals that a tiny one never reads as zero. */
export function formatCryptoPrice(price: number): string {
  if (price >= 1) return price.toFixed(2);
  if (price >= 0.01) return price.toFixed(4);
  if (price <= 0) return price.toFixed(8);
  // Four significant digits once eight decimals would show fewer.
  return price.toFixed(Math.min(100, Math.max(8, 3 - Math.floor(Math.log10(price)))));
}
