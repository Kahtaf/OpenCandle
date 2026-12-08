import { cache } from "../../src/infra/cache.js";
import { rateLimiter } from "../../src/infra/rate-limiter.js";
import {
  readTickerLineSparkline,
  type TickerLineSparkline,
  tickerLineProviderSparklineUrl,
} from "../shared/ticker-line.js";

const CACHE_TTL_MS = 5 * 60_000;

export type TickerLineSparklineResult =
  | { status: "ok"; sparkline: TickerLineSparkline }
  | { status: "invalid_request"; reason: string }
  | { status: "unavailable"; reason: string };

const inFlightSparklines = new Map<string, Promise<TickerLineSparklineResult>>();

export async function fetchTickerLineSparkline(
  symbol: string,
  assetType: string,
): Promise<TickerLineSparklineResult> {
  const providerUrl = tickerLineProviderSparklineUrl(symbol, assetType);
  if (!providerUrl) {
    return { status: "invalid_request", reason: "Unsupported Ticker Line instrument" };
  }

  const cacheKey = `ticker-line:sparkline:${providerUrl}`;
  const cached = cache.get<TickerLineSparkline>(cacheKey);
  if (cached) return { status: "ok", sparkline: cached };

  const existing = inFlightSparklines.get(cacheKey);
  if (existing) return existing;

  const request = fetchAndCacheTickerLineSparkline(providerUrl, cacheKey);
  inFlightSparklines.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (inFlightSparklines.get(cacheKey) === request) inFlightSparklines.delete(cacheKey);
  }
}

async function fetchAndCacheTickerLineSparkline(
  providerUrl: string,
  cacheKey: string,
): Promise<TickerLineSparklineResult> {
  try {
    await rateLimiter.acquire("ticker_line");
    const response = await fetch(providerUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const sparkline = await readTickerLineSparkline(response);
    // Ticker Line refreshes a stale chart in the background, so only a current
    // one is worth holding for the full cache window.
    if (!sparkline.stale) cache.set(cacheKey, sparkline, CACHE_TTL_MS);
    return { status: "ok", sparkline };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof Error ? error.message : "Ticker Line request failed",
    };
  }
}
