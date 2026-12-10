import { throwIfHostCoolingDown } from "./http-client.js";
import { formatWaitSeconds, reportToolStatus } from "./throttle.js";

/** Shortest queue wait worth a status line on the waiting tool. */
const QUEUE_STATUS_MIN_WAIT_MS = 2_000;

interface BucketConfig {
  maxTokens: number;
  refillRate: number; // tokens per second
}

interface Bucket {
  tokens: number;
  lastRefill: number;
  config: BucketConfig;
  label: string;
  /** Calls currently waiting for a token, so a status line counts the calls ahead. */
  waiting: number;
}

export const ALPHA_VANTAGE_RATE_LIMIT = {
  maxTokens: 1,
  refillRate: 0.083,
} as const;

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  /**
   * `label` is the provider's display name in status lines. Re-configuring a
   * bucket without one keeps its current label.
   */
  configure(provider: string, maxTokens: number, refillRate: number, label?: string): void {
    const existingLabel = this.buckets.get(provider)?.label;
    this.buckets.set(provider, {
      tokens: maxTokens,
      lastRefill: Date.now(),
      config: { maxTokens, refillRate },
      label: label ?? existingLabel ?? provider,
      waiting: 0,
    });
  }

  /**
   * Waits for a request slot. Pass the request's `url` when the HTTP client
   * makes it: while the current run skips that host after a 429, the call
   * then fails at once, before and after any wait, instead of queueing for a
   * slot only to be skipped (or to reach the host again once its wait ends).
   */
  async acquire(provider: string, url?: string): Promise<void> {
    const bucket = this.buckets.get(provider);
    if (url) throwIfHostCoolingDown(url, bucket?.label);
    if (!bucket) return; // No limit configured

    let queued = false;
    try {
      while (true) {
        if (queued && url) throwIfHostCoolingDown(url, bucket.label);
        this.refill(bucket);

        if (bucket.tokens >= 1) {
          bucket.tokens -= 1;
          return;
        }

        const waitMs = ((1 - bucket.tokens) / bucket.config.refillRate) * 1000;
        if (!queued) {
          queued = true;
          const queueWaitMs =
            ((bucket.waiting + 1 - bucket.tokens) / bucket.config.refillRate) * 1000;
          bucket.waiting += 1;
          if (queueWaitMs >= QUEUE_STATUS_MIN_WAIT_MS) {
            reportToolStatus(
              `${bucket.label} rate limit: waiting ${formatWaitSeconds(queueWaitMs)} for a request slot`,
            );
          }
        }
        await new Promise((resolve) => setTimeout(resolve, Math.ceil(waitMs)));
      }
    } finally {
      if (queued) bucket.waiting -= 1;
    }
  }

  private refill(bucket: Bucket): void {
    const now = Date.now();
    const elapsed = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(
      bucket.config.maxTokens,
      bucket.tokens + elapsed * bucket.config.refillRate,
    );
    bucket.lastRefill = now;
  }
}

// Shared instance with default provider limits
export const rateLimiter = new RateLimiter();
rateLimiter.configure("yahoo", 5, 5, "Yahoo Finance"); // 5 req/s
// Keyless CoinGecko allows "5 to 15 calls per minute" per IP
// (support.coingecko.com/hc/en-us/articles/4538771776153). Sustain the floor;
// a 6th call inside one minute can still get a 429, which the provider waits out.
rateLimiter.configure("coingecko", 5, 5 / 60, "CoinGecko"); // 5 burst, 5 req/min
// A demo key (COINGECKO_DEMO_API_KEY) allows a stable 100 calls/min
// (coingecko.com/en/api/pricing). 10 burst + 90/min never passes 100 in a minute.
rateLimiter.configure("coingecko_demo", 10, 90 / 60, "CoinGecko"); // 10 burst, 90 req/min
rateLimiter.configure("feargreed", 1, 1, "Fear & Greed Index");
rateLimiter.configure(
  "alphavantage",
  ALPHA_VANTAGE_RATE_LIMIT.maxTokens,
  ALPHA_VANTAGE_RATE_LIMIT.refillRate,
  "Alpha Vantage",
); // 5 req/min (free tier)
rateLimiter.configure("fred", 120, 2, "FRED"); // 120 req/min
rateLimiter.configure("twitter", 5, 0.167, "X / Twitter"); // 5 req, ~10 req/min
rateLimiter.configure("reddit", 5, 0.167, "Reddit"); // 5 req, ~10 req/min
rateLimiter.configure("reddit_comments", 10, 0.5, "Reddit"); // 10 req, ~30 req/min
rateLimiter.configure("ddg", 3, 0.1, "DuckDuckGo"); // 3 req, ~6 req/min
rateLimiter.configure("brave_search", 5, 0.083, "Brave Search"); // 5 req, ~5 req/min
rateLimiter.configure("exa", 5, 0.1, "Exa"); // 5 req, ~6 req/min
rateLimiter.configure("finnhub", 60, 1, "Finnhub"); // 60 req/min (free tier)
rateLimiter.configure("ticker_line", 10, 5); // 10 request burst, 5 req/s sustained
// TradingView scanner is undocumented; keep usage batch-first and paced.
rateLimiter.configure("tradingview", 5, 1, "TradingView Scanner"); // 5 burst, 1 req/s sustained
rateLimiter.configure("polymarket", 10, 5, "Polymarket"); // 10 burst, 5 req/s sustained
// SEC EDGAR fair-access guideline is 10 req/s; stay below it.
rateLimiter.configure("sec_edgar", 5, 5, "SEC EDGAR"); // 5 burst, 5 req/s sustained
rateLimiter.configure("lse", 1, 1, "London Strategic Edge"); // v3 free tier: pace at 60 req/min without a burst
