import { afterEach, describe, expect, it, vi } from "vitest";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { runWithToolStatus } from "../../../src/infra/throttle.js";
import { getProvider, type ProviderId } from "../../../src/onboarding/providers.js";

/** Each shared rate-limit bucket and the provider whose display name its status line uses. */
const BUCKET_PROVIDERS: Record<string, ProviderId> = {
  yahoo: "yahoo",
  coingecko: "coingecko",
  coingecko_demo: "coingecko",
  feargreed: "fear_greed",
  alphavantage: "alpha_vantage",
  fred: "fred",
  twitter: "twitter",
  reddit: "reddit",
  reddit_comments: "reddit",
  ddg: "ddg",
  brave_search: "brave",
  exa: "exa",
  finnhub: "finnhub",
  tradingview: "tradingview",
  polymarket: "polymarket",
  sec_edgar: "sec_edgar",
  lse: "lse",
};

describe("rate-limit queue status names the provider (#373)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const [bucket, providerId] of Object.entries(BUCKET_PROVIDERS)) {
    it(`labels the ${bucket} bucket's queue wait with the provider's display name`, async () => {
      vi.useFakeTimers();
      const statuses: string[] = [];
      // Enough calls to empty any shared bucket and queue one for 2s or more.
      for (let index = 0; index < 200; index++) {
        void runWithToolStatus(
          (text) => statuses.push(text),
          () => rateLimiter.acquire(bucket),
        );
      }
      await vi.advanceTimersByTimeAsync(0);

      expect(statuses[0]).toMatch(
        new RegExp(
          `^${escapeRegExp(getProvider(providerId).displayName)} rate limit: waiting \\d+s for a request slot$`,
        ),
      );
    });
  }
});

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
