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

/** Decimals a unit price is stated to: four for a currency rate, four significant digits below one. */
export function unitPricePlaces(
  price: number,
  currency: string | null | undefined,
  symbol?: string | null,
): number {
  const magnitude = Math.abs(price);
  if (magnitude > 0 && magnitude < 1) {
    return Math.min(20, 3 - Math.floor(Math.log10(magnitude)));
  }
  return isRateSymbol(symbol) ? 4 : Math.max(currencyDigits(currency), 2);
}

/** Yahoo writes a currency pair as EURUSD=X. */
function isRateSymbol(symbol: string | null | undefined): boolean {
  return symbol?.toUpperCase().endsWith("=X") ?? false;
}

/**
 * Decimals to print for a price, or for a change in `price`: trailing zeros
 * past the usual two are dropped, and a figure that is not zero never reads as
 * zero. The terminal and the browser both format prices with this.
 */
export function unitMoneyDigits(
  value: number,
  currency: string | null | undefined,
  symbol?: string | null,
  price: number = value,
): number {
  let places = unitPricePlaces(price, currency, symbol);
  if (value !== 0 && Number(value.toFixed(places)) === 0) {
    places = unitPricePlaces(value, currency, symbol);
  }
  const used = (value.toFixed(places).split(".")[1] ?? "").replace(/0+$/, "").length;
  const least = isRateSymbol(symbol) ? 2 : currencyDigits(currency);
  return used === 0 ? least : Math.max(used, least, 2);
}

/** A per-unit price or cost. Pass the symbol where it is known, so a currency rate keeps its decimals. */
export function formatUnitMoney(
  value: number,
  currency: string | null | undefined,
  symbol?: string | null,
): string {
  return `${currencyPrefix(currency)}${value.toFixed(unitMoneyDigits(value, currency, symbol))}`;
}

/** A change in a unit price, or a spread between two, at the precision of the price itself. */
export function formatUnitChange(
  change: number,
  price: number,
  currency: string | null | undefined,
  symbol?: string | null,
): string {
  const digits = unitMoneyDigits(change, currency, symbol, price);
  return `${change < 0 ? "-" : ""}${currencyPrefix(currency)}${Math.abs(change).toFixed(digits)}`;
}
