import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { RunThrottle, runWithRunThrottle, runWithToolStatus } from "../../../src/infra/throttle.js";
import { getCryptoHistory, getCryptoPrice } from "../../../src/providers/coingecko.js";
import { wrapProvider } from "../../../src/providers/wrap-provider.js";
import { getQuote } from "../../../src/providers/yahoo-finance.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";
import priceFixture from "../../fixtures/coingecko/bitcoin.json";
import ohlcFixture from "../../fixtures/coingecko/bitcoin-ohlc.json";
import rateLimitedFixture from "../../fixtures/coingecko/rate-limited.json";
import quoteFixture from "../../fixtures/yahoo/AAPL-quote.json";

vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quote: vi.fn().mockResolvedValue(null) };
  }),
}));

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function rateLimited(retryAfter?: string) {
  return {
    ok: false,
    status: 429,
    statusText: "Too Many Requests",
    headers: {
      get: (name: string) => (name.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null),
    },
    text: async () => JSON.stringify(rateLimitedFixture),
  };
}

/** One run's provider call, the way a tool makes it. */
function inRun<T>(run: { tracker: ProviderTracker; throttle: RunThrottle }, fn: () => Promise<T>) {
  return runWithProviderTracker(run.tracker, () => runWithRunThrottle(run.throttle, fn));
}

function newRun(budgetMs?: number) {
  return { tracker: new ProviderTracker(), throttle: new RunThrottle(budgetMs) };
}

// The shared token buckets live for the whole file. Each test starts an hour
// after the last one so they are full again.
let clock = Date.now();

describe("provider throttling within one run (#373)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clock += 3_600_000;
    vi.useFakeTimers({ now: clock });
    cache.clear();
    resetConfigCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    resetConfigCache();
  });

  it("tells the waiting tool why a rate-limited call is taking long", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(rateLimited("30"))
      .mockResolvedValueOnce(okResponse(priceFixture));
    const statuses: string[] = [];

    const price = runWithToolStatus(
      (text) => statuses.push(text),
      () => inRun(newRun(), () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin"))),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(statuses).toEqual(["CoinGecko rate limit: retrying in 30s"]);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(price).resolves.toMatchObject({ status: "ok" });
  });

  it("stops waiting on 429s once the run's wait budget is spent", async () => {
    const run = newRun(60_000);
    globalThis.fetch = vi.fn().mockResolvedValue(rateLimited());

    const first = inRun(run, () => wrapProvider("coingecko", () => getCryptoHistory("bitcoin", 7)));
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(first).resolves.toMatchObject({
      status: "unavailable",
      reason: expect.stringMatching(/^rate limited: /),
    });
    expect(fetch).toHaveBeenCalledTimes(3);

    // Past the cooldown, the next call reaches CoinGecko once and, with no
    // budget left to wait, fails at once as rate limited.
    await vi.advanceTimersByTimeAsync(30_000);
    const started = Date.now();
    const second = await inRun(run, () =>
      wrapProvider("coingecko", () => getCryptoHistory("ethereum", 7)),
    );

    expect(Date.now() - started).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(second).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("wait budget for rate limits is spent"),
    });
    expect(run.tracker.isCircuitOpen("coingecko")).toBe(false);
  });

  it("skips a host for its Retry-After after a call ends rate limited, then tries it again", async () => {
    const run = newRun();
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(rateLimited("20"));

    const first = inRun(run, () => wrapProvider("yahoo", () => getQuote("AAPL")));
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(first).resolves.toMatchObject({ status: "unavailable" });
    const fetchesAfterFirst = vi.mocked(fetch).mock.calls.length;

    const skipped = await inRun(run, () => wrapProvider("yahoo", () => getQuote("MSFT")));
    expect(skipped).toMatchObject({
      status: "unavailable",
      reason: expect.stringMatching(
        /rate limited: .*Yahoo Finance rate limit: skipped while it cools down/,
      ),
    });
    expect(fetch).toHaveBeenCalledTimes(fetchesAfterFirst);
    expect(run.tracker.isCircuitOpen("yahoo")).toBe(false);

    await vi.advanceTimersByTimeAsync(20_000);
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(quoteFixture));
    const recovered = await inRun(run, () => wrapProvider("yahoo", () => getQuote("NVDA")));
    expect(recovered).toMatchObject({ status: "ok" });
  });

  it("does not skip a host after a 429 that a retry recovered from", async () => {
    const run = newRun();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(rateLimited("5"))
      .mockResolvedValue(okResponse(priceFixture));

    const first = inRun(run, () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin")));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(first).resolves.toMatchObject({ status: "ok" });

    cache.clear();
    await expect(
      inRun(run, () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin"))),
    ).resolves.toMatchObject({ status: "ok" });
  });

  it("keeps each run's budget and cooldowns to itself", async () => {
    const stalled = newRun();
    globalThis.fetch = vi.fn().mockResolvedValue(rateLimited("30"));
    const first = inRun(stalled, () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin")));
    await vi.advanceTimersByTimeAsync(60_000);
    await first;

    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(priceFixture));
    await expect(
      inRun(newRun(), () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin"))),
    ).resolves.toMatchObject({ status: "ok" });
  });

  /** Takes every keyless CoinGecko token, so the next call must queue for a slot. */
  async function drainCoinGeckoBucket() {
    for (let index = 0; index < 5; index++) await rateLimiter.acquire("coingecko");
  }

  function settle<T>(promise: Promise<T>) {
    const state: { value?: T } = {};
    void promise.then((value) => {
      state.value = value;
    });
    return state;
  }

  it("skips a cooling-down host at once instead of queueing for a request slot", async () => {
    const run = newRun();
    await drainCoinGeckoBucket();
    run.throttle.startCooldown("api.coingecko.com", 30_000);
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(priceFixture));
    const statuses: string[] = [];

    const call = settle(
      runWithToolStatus(
        (text) => statuses.push(text),
        () => inRun(run, () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin"))),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(call.value).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("CoinGecko rate limit: skipped while it cools down for 30s"),
    });
    expect(statuses).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("skips a queued call when the host starts cooling down during its wait", async () => {
    const run = newRun();
    await drainCoinGeckoBucket();
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(ohlcFixture));

    const call = settle(
      inRun(run, () => wrapProvider("coingecko", () => getCryptoHistory("bitcoin", 7))),
    );
    await vi.advanceTimersByTimeAsync(0);
    run.throttle.startCooldown("api.coingecko.com", 60_000);
    await vi.advanceTimersByTimeAsync(12_000);

    expect(call.value).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("skipped while it cools down"),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still serves stale cache when a cooling-down host is skipped", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(priceFixture));
    await getCryptoPrice("bitcoin");
    // Past the quote TTL, within the stale limit.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const run = newRun();
    await drainCoinGeckoBucket();
    run.throttle.startCooldown("api.coingecko.com", 30_000);

    const call = settle(
      inRun(run, () => wrapProvider("coingecko", () => getCryptoPrice("bitcoin"))),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(call.value).toMatchObject({ status: "ok", stale: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("names the demo key, never its value, when CoinGecko rejects it", async () => {
    vi.stubEnv("COINGECKO_DEMO_API_KEY", "CG-zq81Xv04Lm77");
    for (const status of [401, 403]) {
      cache.clear();
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status,
        statusText: status === 401 ? "Unauthorized" : "Forbidden",
        headers: { get: () => null },
        text: async () => '{"error":"invalid api key CG-zq81Xv04Lm77"}',
      });

      const result = await wrapProvider("coingecko", () => getCryptoPrice("bitcoin"));

      expect(result).toMatchObject({
        status: "unavailable",
        reason: `HTTP ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}: CoinGecko rejected the configured demo API key (COINGECKO_DEMO_API_KEY)`,
      });
      expect(JSON.stringify(result)).not.toContain("CG-zq81Xv04Lm77");
    }
  });

  it("keeps a plain 401 message without a demo key", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      headers: { get: () => null },
      text: async () => "",
    });

    await expect(
      wrapProvider("coingecko", () => getCryptoHistory("bitcoin", 7)),
    ).resolves.toMatchObject({
      status: "unavailable",
      reason: "HTTP 401 Unauthorized",
    });
  });

  it("shows a status line while a call queues for a CoinGecko request slot", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(ohlcFixture));
    const statuses: string[] = [];
    const run = newRun();

    const calls = runWithToolStatus(
      (text) => statuses.push(text),
      () =>
        Promise.all(
          ["a", "b", "c", "d", "e", "f"].map((id) =>
            inRun(run, () => wrapProvider("coingecko", () => getCryptoHistory(id, 7))),
          ),
        ),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(statuses).toEqual(["CoinGecko rate limit: waiting 12s for a request slot"]);
    await vi.advanceTimersByTimeAsync(12_000);
    await calls;
  });
});

describe("CoinGecko demo key (#373)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clock += 3_600_000;
    vi.useFakeTimers({ now: clock });
    cache.clear();
    resetConfigCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    resetConfigCache();
  });

  function sentHeaders(): Record<string, string>[] {
    return vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => (init?.headers ?? {}) as Record<string, string>);
  }

  it("sends a configured demo key and paces at its higher limit", async () => {
    vi.stubEnv("COINGECKO_DEMO_API_KEY", "CG-demo-key-123456");
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(ohlcFixture));

    // Ten calls fit the demo key's burst; the keyless bucket would make the
    // sixth wait 12s.
    const calls = Promise.all(
      Array.from({ length: 10 }, (_, index) => getCryptoHistory(`coin-${index}`, 7)),
    );
    await vi.advanceTimersByTimeAsync(0);
    await calls;

    expect(fetch).toHaveBeenCalledTimes(10);
    for (const headers of sentHeaders()) {
      expect(headers["x-cg-demo-api-key"]).toBe("CG-demo-key-123456");
    }
  });

  it("sends no key header without a demo key", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(priceFixture));

    await getCryptoPrice("bitcoin");

    expect(sentHeaders()[0]).not.toHaveProperty("x-cg-demo-api-key");
  });
});
