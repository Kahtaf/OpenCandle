import { buildFreshnessStamp, quoteVenue } from "../../src/infra/freshness.js";
import { searchYahooInstruments } from "../../src/market-state/resolve.js";
import { wrapProvider } from "../../src/providers/wrap-provider.js";
import { getQuote } from "../../src/providers/yahoo-finance.js";
import type { HISTORY_INTERVALS, HISTORY_RANGES } from "../../src/tools/market/stock-history.js";
import type { MarketQuoteResult } from "./market-quote-snapshot.js";

type HistoryRange = (typeof HISTORY_RANGES)[number];
export type HistoryInterval = (typeof HISTORY_INTERVALS)[number];

interface ResolvedHistoryRange {
  range: HistoryRange;
  interval: HistoryInterval;
}

export interface InvalidHistoryRequest {
  status: "invalid_request";
  reason: string;
}

const HISTORY_RANGE_MAP: Record<string, ResolvedHistoryRange> = {
  "1D": { range: "1d", interval: "5m" },
  "5D": { range: "5d", interval: "15m" },
  "1M": { range: "1mo", interval: "1h" },
  "6M": { range: "6mo", interval: "1d" },
  YTD: { range: "ytd", interval: "1d" },
  "1Y": { range: "1y", interval: "1d" },
  "5Y": { range: "5y", interval: "1wk" },
  MAX: { range: "max", interval: "1mo" },
};

export const DAILY_OR_LONGER_INTERVALS = new Set<HistoryInterval>(["1d", "1wk", "1mo"]);

export function resolveHistoryRange(
  rangeLabel: string,
): ResolvedHistoryRange | InvalidHistoryRequest {
  if (!Object.hasOwn(HISTORY_RANGE_MAP, rangeLabel)) {
    return { status: "invalid_request", reason: `Unknown history range: ${rangeLabel}` };
  }
  return HISTORY_RANGE_MAP[rangeLabel];
}

export function historySource(provider: string | undefined) {
  if (provider === "yahoo") return "Yahoo Finance" as const;
  if (provider === "lse") return "London Strategic Edge" as const;
  return null;
}

export async function searchInstrumentCandidates(query: string) {
  const trimmed = query.trim();
  if (!trimmed) return { query: "", candidates: [] };
  try {
    return { query: trimmed, candidates: await searchYahooInstruments(trimmed) };
  } catch (error) {
    return {
      query: trimmed,
      candidates: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getInstrumentQuoteSnapshot(
  symbol: string,
): Promise<{ symbol: string } & MarketQuoteResult> {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) return { symbol: "", status: "unavailable", reason: "symbol is required" };
  return { symbol: normalized, ...(await fetchQuoteSnapshot(normalized)) };
}

export async function fetchQuoteSnapshot(symbol: string): Promise<MarketQuoteResult> {
  const result = await wrapProvider("yahoo", () => getQuote(symbol));
  if (result.status === "unavailable") return { status: "unavailable", reason: result.reason };
  const quote = result.data;
  const freshness = buildFreshnessStamp({
    asOf: quote.asOf,
    cached: result.cached,
    stale: result.stale,
    cachedAt: result.timestamp,
    venue: quoteVenue(quote),
  });
  const unavailable = (reason: string) => ({
    status: "unavailable" as const,
    reason,
    dataAsOf: quote.asOf,
    fetchedAt: result.timestamp,
  });
  if (result.stale) return unavailable("provider returned stale market data");
  if (!Number.isFinite(quote.price) || quote.price <= 0) {
    return unavailable("Yahoo returned no valid market data.");
  }
  if (freshness.isStaleForSession) return unavailable("provider returned stale market data");
  return {
    status: "ok",
    name: quote.name,
    price: quote.price,
    change: quote.change,
    changePercent: quote.changePercent,
    volume: quote.volume,
    high: quote.high,
    low: quote.low,
    previousClose: quote.previousClose,
    week52High: quote.week52High,
    week52Low: quote.week52Low,
    marketCap: quote.marketCap,
    fetchedAt: result.timestamp,
    dataAsOf: freshness.providerDataAt,
    marketTime: freshness.marketTime,
    marketState: quote.marketState,
    exchangeTimezone: quote.exchangeTimezone,
    regularSession: quote.regularSession,
    extendedPrice: quote.extendedPrice,
    extendedChange: quote.extendedChange,
    extendedChangePercent: quote.extendedChangePercent,
    extendedAsOf: quote.extendedAsOf,
    stale: false,
    currency: quote.currency ?? null,
    rawCurrency: quote.rawCurrency,
  };
}
