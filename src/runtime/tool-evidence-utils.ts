import type { AssetMix } from "../types/market.js";

export function serializeToolValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function truncateToolValue(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/** One asset named by both its provider id and its ticker symbol. */
export interface AssetIdentity {
  id: string;
  symbol: string;
}

/**
 * The provider id and symbol a tool result reports for its asset, such as a
 * crypto quote's `bitcoin` / `btc`. Accepts a `{ content, details }` envelope
 * or bare details.
 */
export function extractAssetIdentity(value: unknown): AssetIdentity | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  const { id, symbol } = details;
  return typeof id === "string" && id && typeof symbol === "string" && symbol
    ? { id, symbol }
    : undefined;
}

/**
 * The asset-class mix a tool result reports for its holding, such as a fund
 * quote's stock and bond shares. Accepts a `{ content, details }` envelope or
 * bare details.
 */
export function extractAssetMix(value: unknown): AssetMix | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  const mix = isPlainRecord(details.assetMix) ? details.assetMix : undefined;
  const { stocks, bonds, other } = mix ?? {};
  return isPercent(stocks) && isPercent(bonds) && isPercent(other)
    ? { stocks, bonds, other }
    : undefined;
}

/** Risk figures a tool result reported, in percent (two decimals). */
export interface RiskStats {
  volatilityPct?: number;
  /** Every risk result reports a drawdown. */
  maxDrawdownPct: number;
  var95Pct?: number;
  annualizedReturnPct?: number;
  /** Dates bounding a drawdown measured on price candles. */
  drawdownPeakDate?: string;
  drawdownTroughDate?: string;
}

/**
 * The risk figures a tool result reports: an `analyze_risk` result's
 * volatility, drawdown, VaR and return (fractions), or a crypto history's
 * candle drawdown (percent). Accepts a `{ content, details }` envelope or bare
 * details.
 */
export function extractRiskStats(value: unknown): RiskStats | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  const { annualizedVolatility, maxDrawdown, var95, annualizedReturn } = details;
  if (isFiniteNumber(annualizedVolatility) && isFiniteNumber(maxDrawdown)) {
    return {
      volatilityPct: toPercent(annualizedVolatility),
      maxDrawdownPct: toPercent(Math.abs(maxDrawdown)),
      ...(isFiniteNumber(var95) ? { var95Pct: toPercent(Math.abs(var95)) } : {}),
      ...(isFiniteNumber(annualizedReturn)
        ? { annualizedReturnPct: toPercent(annualizedReturn) }
        : {}),
    };
  }
  if (isPlainRecord(maxDrawdown) && isFiniteNumber(maxDrawdown.percent)) {
    const peak = isPlainRecord(maxDrawdown.peak) ? maxDrawdown.peak : {};
    const trough = isPlainRecord(maxDrawdown.trough) ? maxDrawdown.trough : {};
    return {
      maxDrawdownPct: Math.round(Math.abs(maxDrawdown.percent) * 100) / 100,
      ...(typeof peak.date === "string" ? { drawdownPeakDate: peak.date } : {}),
      ...(typeof trough.date === "string" ? { drawdownTroughDate: trough.date } : {}),
    };
  }
  return undefined;
}

function toPercent(fraction: number): number {
  return Math.round(fraction * 10_000) / 100;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The contracts an option chain result lists, reduced to what identifies a
 * contract: underlying symbol, expiry and the put and call strikes. Copied
 * onto captured tool evidence so a validator can check that a recommended
 * contract was actually fetched, without re-reading the full chain.
 */
export interface OptionChainSummary {
  symbol: string;
  expiration: string;
  puts: number[];
  calls: number[];
  /** Per-share bid and last price of each call, for a covered call's premium. */
  callQuotes?: OptionQuote[];
  /** The chain's stated currency; absent when the provider states none. */
  currency?: string;
}

export interface OptionQuote {
  strike: number;
  /** Absent when the provider gives no numeric bid. */
  bid?: number;
  /** Absent when the provider gives no numeric last price. */
  lastPrice?: number;
}

/** Summarize an option chain result (`{ content, details }` envelope or bare details). */
export function extractOptionChainSummary(value: unknown): OptionChainSummary | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  const { symbol, expirationDate, puts, calls, currency } = details;
  if (typeof symbol !== "string" || !symbol || typeof expirationDate !== "string") return undefined;
  if (!Array.isArray(puts) || !Array.isArray(calls)) return undefined;
  return {
    symbol,
    expiration: expirationDate,
    puts: strikes(puts),
    calls: strikes(calls),
    callQuotes: quotes(calls),
    ...(typeof currency === "string" && currency ? { currency } : {}),
  };
}

function quotes(contracts: unknown[]): OptionQuote[] {
  const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);
  return contracts.flatMap((contract) => {
    if (!isPlainRecord(contract) || !finite(contract.strike)) return [];
    const { strike, bid, lastPrice } = contract;
    if (!finite(bid) && !finite(lastPrice)) return [];
    return [
      {
        strike,
        ...(finite(bid) ? { bid } : {}),
        ...(finite(lastPrice) ? { lastPrice } : {}),
      },
    ];
  });
}

function strikes(contracts: unknown[]): number[] {
  return contracts.flatMap((contract) =>
    isPlainRecord(contract) &&
    typeof contract.strike === "number" &&
    Number.isFinite(contract.strike)
      ? [contract.strike]
      : [],
  );
}

/** compute_dcf's structured refusal to compare intrinsic value with a price in another currency. */
export interface DcfCurrencyRefusal {
  symbol: string;
  statementCurrency: string | null;
  priceCurrency: string | null;
  reason: string;
  code: string;
}

/**
 * The currency refusal a compute_dcf result carries, null when it compared
 * value and price, or undefined for any other result. Accepts a
 * `{ content, details }` envelope or bare details.
 */
export function extractDcfCurrencyRefusal(value: unknown): DcfCurrencyRefusal | null | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  if (!("currencyRefusal" in details)) return undefined;
  const refusal = isPlainRecord(details.currencyRefusal) ? details.currencyRefusal : {};
  const symbol = refusal.symbol;
  const reason = refusal.reason;
  if (typeof symbol !== "string" || typeof reason !== "string") return null;
  return {
    symbol,
    statementCurrency: stringOrNull(refusal.statementCurrency),
    priceCurrency: stringOrNull(refusal.priceCurrency),
    reason,
    code: typeof refusal.code === "string" ? refusal.code : "",
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
