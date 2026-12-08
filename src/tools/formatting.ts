export function formatLargeNumber(value: number): string {
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}T`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  return value.toLocaleString();
}

export function currencyPrefix(currency: string | null | undefined): string {
  if (!currency) return "";
  return currency === "USD" ? "$" : `${currency} `;
}

export function formatMoney(value: number, currency: string | null | undefined): string {
  return `${currencyPrefix(currency)}${value.toFixed(2)}`;
}
