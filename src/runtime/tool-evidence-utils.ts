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
}

/** Summarize an option chain result (`{ content, details }` envelope or bare details). */
export function extractOptionChainSummary(value: unknown): OptionChainSummary | undefined {
  const record = isPlainRecord(value) ? value : {};
  const details = isPlainRecord(record.details) ? record.details : record;
  const { symbol, expirationDate, puts, calls } = details;
  if (typeof symbol !== "string" || !symbol || typeof expirationDate !== "string") return undefined;
  if (!Array.isArray(puts) || !Array.isArray(calls)) return undefined;
  return { symbol, expiration: expirationDate, puts: strikes(puts), calls: strikes(calls) };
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

function isPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
