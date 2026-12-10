import { getConfig } from "../config.js";
import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { type HttpClientOptions, HttpError, httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import type { CryptoPrice, OHLCV } from "../types/market.js";

const BASE_URL = "https://api.coingecko.com/api/v3";
// CoinGecko counts its limit per minute, 429s included. Wait up to 30s per
// 429 (Retry-After when sent) so the second retry lands in the next minute:
// at most 2 x 30s = 60s of throttle wait per call.
const COINGECKO_HTTP_OPTIONS = {
  headers: {
    Accept: "application/json",
    "User-Agent": "OpenCandle/1.0 (financial analysis agent)",
  },
  maxRetries: 2,
  maxRetryAfterMs: 30_000,
  rateLimitDelayMs: 30_000,
  providerName: "CoinGecko",
} satisfies HttpClientOptions;

/**
 * The keyless API allows 5 to 15 calls/min per IP. An optional demo key
 * (COINGECKO_DEMO_API_KEY) is sent as `x-cg-demo-api-key` on the same base URL
 * and allows 100 calls/min, so it gets its own rate-limit bucket.
 */
function coingeckoRequest(): {
  bucket: string;
  options: HttpClientOptions;
  usesDemoKey: boolean;
} {
  const demoApiKey = getConfig().coingeckoDemoApiKey?.trim();
  if (!demoApiKey) {
    return { bucket: "coingecko", options: COINGECKO_HTTP_OPTIONS, usesDemoKey: false };
  }
  return {
    bucket: "coingecko_demo",
    usesDemoKey: true,
    options: {
      ...COINGECKO_HTTP_OPTIONS,
      headers: { ...COINGECKO_HTTP_OPTIONS.headers, "x-cg-demo-api-key": demoApiKey },
    },
  };
}

/** CoinGecko's GET, saying so when it rejects the configured demo key. */
async function coingeckoGet<T>(url: string): Promise<T> {
  const request = coingeckoRequest();
  await rateLimiter.acquire(request.bucket, url);
  try {
    return await httpGet<T>(url, request.options);
  } catch (error) {
    if (
      request.usesDemoKey &&
      error instanceof HttpError &&
      (error.status === 401 || error.status === 403)
    ) {
      // Never the key itself, nor the response body, which may echo it.
      const rejected = new HttpError(error.status, error.statusText, "");
      rejected.message = `${error.message}: CoinGecko rejected the configured demo API key (COINGECKO_DEMO_API_KEY)`;
      throw rejected;
    }
    throw error;
  }
}

interface CoinGeckoDetailResponse {
  id: string;
  symbol: string;
  name: string;
  market_data: {
    current_price: { usd: number };
    price_change_24h: number;
    price_change_percentage_24h: number;
    market_cap: { usd: number };
    total_volume: { usd: number };
    high_24h: { usd: number };
    low_24h: { usd: number };
    ath: { usd: number };
    ath_date: { usd: string };
    last_updated?: string;
    circulating_supply: number;
    total_supply: number | null;
  };
}

export async function getCryptoPrice(id: string): Promise<CryptoPrice> {
  const cacheKey = `coingecko:price:${id}`;
  const cached = cache.get<CryptoPrice>(cacheKey);
  if (cached) return cached;

  try {
    const url = `${BASE_URL}/coins/${encodeURIComponent(id)}?localization=false&tickers=false&community_data=false&developer_data=false`;
    const data = await coingeckoGet<CoinGeckoDetailResponse>(url);

    const md = data.market_data;
    const result: CryptoPrice = {
      id: data.id,
      symbol: data.symbol,
      name: data.name,
      price: md.current_price.usd,
      change24h: md.price_change_24h,
      changePercent24h: md.price_change_percentage_24h,
      marketCap: md.market_cap.usd,
      volume24h: md.total_volume.usd,
      high24h: md.high_24h.usd,
      low24h: md.low_24h.usd,
      ath: md.ath.usd,
      athDate: md.ath_date.usd,
      circulatingSupply: md.circulating_supply,
      totalSupply: md.total_supply,
      timestamp: Date.now(),
      asOf: md.last_updated,
    };

    cache.set(cacheKey, result, TTL.QUOTE);
    return result;
  } catch (error) {
    const stale = cache.getStale<CryptoPrice>(cacheKey, STALE_LIMIT.QUOTE);
    if (stale) return stale.value;
    throw error;
  }
}

export async function getCryptoHistory(id: string, days: number = 180): Promise<OHLCV[]> {
  const cacheKey = `coingecko:history:${id}:${days}`;
  const cached = cache.get<OHLCV[]>(cacheKey);
  if (cached) return cached;

  try {
    const url = `${BASE_URL}/coins/${encodeURIComponent(id)}/ohlc?vs_currency=usd&days=${days}`;
    const data = await coingeckoGet<number[][]>(url);

    if (!Array.isArray(data)) throw new Error("Invalid CoinGecko OHLC response");
    let previousTimestamp = 0;
    for (const row of data) {
      if (!Array.isArray(row) || row.length < 5) throw new Error("Invalid CoinGecko OHLC row");
      const [ts, open, high, low, close] = row;
      if (
        ![ts, open, high, low, close].every((value) => Number.isFinite(value) && value > 0) ||
        !Number.isFinite(new Date(ts).getTime()) ||
        ts <= previousTimestamp ||
        high < Math.max(open, low, close) ||
        low > Math.min(open, high, close)
      ) {
        throw new Error("Invalid CoinGecko OHLC candle");
      }
      previousTimestamp = ts;
    }

    const ohlcv: OHLCV[] = data.map(([ts, open, high, low, close]) => ({
      date: new Date(ts).toISOString().split("T")[0],
      timestamp: ts / 1000,
      open,
      high,
      low,
      close,
      volume: 0, // OHLC endpoint doesn't include volume
    }));

    cache.set(cacheKey, ohlcv, TTL.HISTORY);
    return ohlcv;
  } catch (error) {
    const stale = cache.getStale<OHLCV[]>(cacheKey, STALE_LIMIT.HISTORY);
    if (stale) return stale.value;
    throw error;
  }
}
