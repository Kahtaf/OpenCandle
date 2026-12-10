import { describe, expect, it, vi } from "vitest";
import type { RedditComment } from "../../src/providers/reddit.js";
import type { FinancialStatement } from "../../src/types/fundamentals.js";
import type { FredSeries } from "../../src/types/macro.js";
import type { CryptoPrice, OHLCV, StockQuote } from "../../src/types/market.js";
import type { PredictionMarketQuote } from "../../src/types/prediction-markets.js";
import type { FearGreedData, RedditSentimentResult } from "../../src/types/sentiment.js";
import { runCases } from "../e2e/live-canary-results.js";
import {
  assertCompanyOverview,
  assertCryptoHistory,
  assertCryptoPrice,
  assertEarnings,
  assertFearGreed,
  assertFinancialStatements,
  assertFredSeries,
  assertHistoryBars,
  assertIndicatorSeries,
  assertLseCandles,
  assertPostComments,
  assertPredictionMarkets,
  assertRiskMetrics,
  assertStockQuote,
  assertSubredditPosts,
  canaryReason,
  providerCanaryExitCode,
  providerCase,
} from "../e2e/provider-canary-checks.js";

const NOW = Date.parse("2026-12-10T15:00:00.000Z");

const quote: StockQuote = {
  symbol: "RY.TO",
  price: 101.5,
  change: 1.5,
  changePercent: 1.5,
  open: 100.2,
  high: 102,
  low: 99.8,
  previousClose: 100,
  volume: 1_200_000,
  marketCap: 0,
  pe: null,
  week52High: 120,
  week52Low: 80,
  timestamp: NOW,
  asOf: "2026-12-10T14:59:00.000Z",
  currency: "CAD",
};

const bars: OHLCV[] = [
  { date: "2026-12-08", open: 10, high: 11, low: 9.5, close: 10.5, volume: 1000 },
  { date: "2026-12-09", open: 10.5, high: 11.2, low: 10.1, close: 11, volume: 900 },
];

const cryptoPrice: CryptoPrice = {
  id: "bitcoin",
  symbol: "btc",
  name: "Bitcoin",
  price: 64_000,
  change24h: 500,
  changePercent24h: 0.8,
  marketCap: 1.2e12,
  volume24h: 3e10,
  high24h: 64_500,
  low24h: 63_000,
  ath: 70_000,
  athDate: "2024-03-14T07:10:36.635Z",
  circulatingSupply: 19_700_000,
  totalSupply: 21_000_000,
  timestamp: NOW,
  asOf: "2026-12-10T14:58:00.000Z",
};

const cryptoBars: OHLCV[] = [
  {
    date: "2026-12-10",
    timestamp: 1_796_860_800,
    open: 5,
    high: 6,
    low: 4.5,
    close: 5.5,
    volume: 0,
  },
  {
    date: "2026-12-10",
    timestamp: 1_796_875_200,
    open: 5.5,
    high: 6,
    low: 5,
    close: 5.8,
    volume: 0,
  },
];

const fearGreed: FearGreedData = {
  value: 42,
  label: "Fear",
  timestamp: NOW,
  previousClose: 40,
  weekAgo: null,
  monthAgo: null,
  asOf: "2026-12-10T00:00:00.000Z",
};

const market: PredictionMarketQuote = {
  source: "polymarket",
  marketId: "123",
  title: "Fed cuts in March?",
  outcome: "Yes",
  probability: 0.31,
  url: "https://polymarket.com/event/fed-march",
  asOf: "2026-12-10T12:00:00.000Z",
};

const fred: FredSeries = {
  id: "DGS10",
  title: "Market Yield on U.S. Treasury Securities at 10-Year Constant Maturity",
  units: "Percent",
  frequency: "Daily",
  lastUpdated: "2026-12-09 16:01:02-06",
  observations: [
    { date: "2026-12-08", value: 4.12 },
    { date: "2026-12-09", value: 4.15 },
  ],
};

const subreddit: RedditSentimentResult = {
  subreddit: "stocks",
  postCount: 1,
  posts: [
    {
      id: "abc",
      title: "Rate cut odds",
      selftext: "",
      author: "u1",
      score: 12,
      comments: 4,
      url: "https://reddit.com/r/stocks/abc",
      created: "2026-12-10T10:00:00.000Z",
    },
  ],
  topMentions: [],
  sentimentScore: 0,
  bullishCount: 0,
  bearishCount: 0,
  fetchedAt: "2026-12-10T14:00:00.000Z",
};

const statement: FinancialStatement = {
  fiscalDate: "2025-09-30",
  revenue: 400e9,
  grossProfit: 180e9,
  operatingIncome: 120e9,
  netIncome: 100e9,
  eps: 6.5,
  totalAssets: 350e9,
  totalLiabilities: 280e9,
  totalEquity: 70e9,
  operatingCashFlow: 110e9,
  freeCashFlow: 100e9,
  currency: "USD",
};

describe("provider canary shape checks", () => {
  it("accepts well-formed live payloads", () => {
    expect(() => assertStockQuote(quote, "ry.to", NOW)).not.toThrow();
    expect(() => assertHistoryBars(bars, 2)).not.toThrow();
    expect(() => assertCryptoPrice(cryptoPrice, "bitcoin", NOW)).not.toThrow();
    expect(() => assertCryptoHistory(cryptoBars, 2, NOW)).not.toThrow();
    expect(() => assertFearGreed(fearGreed, NOW)).not.toThrow();
    expect(() => assertPredictionMarkets([market], 3, NOW)).not.toThrow();
    expect(() => assertFredSeries(fred, "DGS10", 10, NOW)).not.toThrow();
    expect(() => assertSubredditPosts(subreddit, "stocks")).not.toThrow();
    expect(() => assertFinancialStatements([statement], NOW)).not.toThrow();
  });

  it.each([
    ["zero price", { price: 0 }, "quote price is not a positive finite number"],
    ["NaN open", { open: Number.NaN }, "quote open is not a positive finite number"],
    ["high below price", { high: 101 }, "quote session OHLC is incoherent"],
    ["wrong symbol", { symbol: "TD.TO" }, "quote symbol does not match request"],
    ["missing currency", { currency: null }, "quote currency is not an ISO code"],
    ["future asOf", { asOf: "2026-12-11T15:00:00.000Z" }, "quote asOf is in the future"],
    ["missing asOf", { asOf: undefined }, "quote asOf is missing"],
  ])("rejects a stock quote with %s", (_label, patch, message) => {
    expect(() => assertStockQuote({ ...quote, ...patch } as StockQuote, "RY.TO", NOW)).toThrow(
      message,
    );
  });

  it("rejects empty, descending, duplicate-day, or too-short history", () => {
    expect(() => assertHistoryBars([])).toThrow("history payload is empty");
    expect(() => assertHistoryBars([bars[1], bars[0]])).toThrow("not strictly increasing");
    expect(() => assertHistoryBars([bars[0], bars[0]])).toThrow("not strictly increasing");
    expect(() => assertHistoryBars(bars, 15)).toThrow("history has 2 bars, expected at least 15");
  });

  it("rejects crypto price drift", () => {
    expect(() => assertCryptoPrice({ ...cryptoPrice, id: "ethereum" }, "bitcoin", NOW)).toThrow(
      "crypto id does not match request",
    );
    expect(() => assertCryptoPrice({ ...cryptoPrice, low24h: 65_000 }, "bitcoin", NOW)).toThrow(
      "crypto 24h high is below 24h low",
    );
    expect(() =>
      assertCryptoPrice({ ...cryptoPrice, price: -1 } as CryptoPrice, "bitcoin", NOW),
    ).toThrow("crypto price is not a positive finite number");
  });

  it("rejects crypto history that is unordered, incoherent, or short", () => {
    expect(() => assertCryptoHistory([cryptoBars[1], cryptoBars[0]], 1, NOW)).toThrow(
      "crypto bars are not ascending at index 1",
    );
    expect(() => assertCryptoHistory([{ ...cryptoBars[0], high: 4 }], 1, NOW)).toThrow(
      "crypto bar 0 OHLC is incoherent",
    );
    expect(() => assertCryptoHistory(cryptoBars, 30, NOW)).toThrow("crypto history has 2 bars");
  });

  it("rejects an out-of-range fear & greed value or a missing observation date", () => {
    expect(() => assertFearGreed({ ...fearGreed, value: 101 }, NOW)).toThrow("outside 0-100");
    expect(() => assertFearGreed({ ...fearGreed, asOf: undefined }, NOW)).toThrow(
      "fear & greed asOf is missing",
    );
  });

  it("rejects prediction markets that are empty, over limit, or off-range", () => {
    expect(() => assertPredictionMarkets([], 3, NOW)).toThrow("no prediction markets returned");
    expect(() => assertPredictionMarkets([market, market], 1, NOW)).toThrow("exceeded limit 1");
    expect(() => assertPredictionMarkets([{ ...market, probability: 31 }], 3, NOW)).toThrow(
      "market 0 probability is outside 0-1",
    );
    expect(() =>
      assertPredictionMarkets([{ ...market, url: "https://example.com/x" }], 3, NOW),
    ).toThrow("market 0 url is not a Polymarket link");
  });

  it("rejects FRED series with a wrong id, bad dates, or non-finite values", () => {
    expect(() => assertFredSeries(fred, "FEDFUNDS", 10, NOW)).toThrow(
      "FRED series id does not match request",
    );
    expect(() =>
      assertFredSeries(
        { ...fred, observations: [{ date: "12/09/2026", value: 4.1 }] },
        "DGS10",
        10,
        NOW,
      ),
    ).toThrow("FRED observation 0 date is not YYYY-MM-DD");
    expect(() =>
      assertFredSeries(
        { ...fred, observations: [...fred.observations].reverse() },
        "DGS10",
        10,
        NOW,
      ),
    ).toThrow("FRED observations are not ascending at index 1");
    expect(() =>
      assertFredSeries(
        { ...fred, observations: [{ date: "2026-12-09", value: Number.NaN }] },
        "DGS10",
        10,
        NOW,
      ),
    ).toThrow("FRED observation 0 value is not a finite number");
    expect(() => assertFredSeries({ ...fred, observations: [] }, "DGS10", 10, NOW)).toThrow(
      "FRED returned no observations",
    );
  });

  it("rejects reddit listings and comments that drift", () => {
    expect(() => assertSubredditPosts({ ...subreddit, posts: [], postCount: 0 }, "stocks")).toThrow(
      "subreddit returned no posts",
    );
    expect(() => assertSubredditPosts({ ...subreddit, postCount: 5 }, "stocks")).toThrow(
      "postCount disagrees with posts",
    );
    const comment: RedditComment = { id: "c1", body: "hi", author: "u", score: 3, permalink: "/p" };
    expect(() => assertPostComments([comment], 5)).not.toThrow();
    expect(() => assertPostComments([], 5)).toThrow("post with comments returned none");
    expect(() => assertPostComments([{ ...comment, score: "3" as unknown as number }], 5)).toThrow(
      "comment 0 score is not a finite number",
    );
  });

  it("rejects fundamentals drift", () => {
    expect(() =>
      assertCompanyOverview(
        { symbol: "AAPL", name: "Apple", sector: "", marketCap: 3e12 } as never,
        "AAPL",
      ),
    ).toThrow("overview sector is missing");
    expect(() => assertEarnings({ symbol: "AAPL", quarterly: [] }, "AAPL", NOW)).toThrow(
      "earnings has no quarters",
    );
    expect(() => assertFinancialStatements([{ ...statement, revenue: 0 }], NOW)).toThrow(
      "statement 0 revenue is not a positive finite number",
    );
    expect(() => assertFinancialStatements([], NOW)).toThrow("no financial statements returned");
  });

  it("rejects LSE candles with missing or untyped OHLCV", () => {
    const candle = {
      ts: "2026-12-09",
      symbol: "AAPL",
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 10,
    };
    expect(() => assertLseCandles([candle])).not.toThrow();
    expect(() => assertLseCandles([])).toThrow("LSE candles is not a non-empty array");
    expect(() => assertLseCandles([{ ...candle, close: "1.5" }])).toThrow(
      "LSE candle 0 close is not a positive finite number",
    );
  });

  it("rejects empty or non-finite indicator series and NaN risk metrics", () => {
    expect(() =>
      assertIndicatorSeries({ sma: [1, 2], macd: [{ macd: 1, signal: 2 }] }),
    ).not.toThrow();
    expect(() => assertIndicatorSeries({ sma: [] })).toThrow("sma series is empty");
    expect(() => assertIndicatorSeries({ bb: [{ upper: Number.NaN, lower: 1 }] })).toThrow(
      "bb latest value is not finite",
    );
    const metrics = {
      symbol: "AAPL",
      annualizedReturn: 0.1,
      annualizedVolatility: 0.25,
      sharpeRatio: 0.2,
      maxDrawdown: 0.3,
      var95: -0.02,
    };
    expect(() => assertRiskMetrics(metrics, "AAPL")).not.toThrow();
    expect(() => assertRiskMetrics({ ...metrics, sharpeRatio: Number.NaN }, "AAPL")).toThrow(
      "risk sharpeRatio is not a finite number",
    );
  });
});

describe("provider canary retry and skip policy", () => {
  const noSleep = () => Promise.resolve();

  it("fails a shape change that persists through the retry", async () => {
    const retried = new Set<string>();
    const run = vi.fn(async () => assertStockQuote({ ...quote, price: 0 }, "RY.TO", NOW));
    const results = await runCases([
      providerCase("quote [RY.TO]", run, { retried, sleep: noSleep }),
    ]);

    expect(results.all()[0]).toMatchObject({
      outcome: "failed",
      reason: "quote price is not a positive finite number",
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(retried.size).toBe(0);
    expect(providerCanaryExitCode(results.counts())).toBe(1);
  });

  it("records a pass on the retry separately from a first-attempt pass", async () => {
    const retried = new Set<string>();
    const flaky = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(undefined);
    const steady = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const sleep = vi.fn(noSleep);

    const results = await runCases([
      providerCase("flaky [A]", flaky, { retried, sleep, retryDelayMs: 2000 }),
      providerCase("steady [B]", steady, { retried, sleep }),
    ]);

    expect(results.all().map((result) => result.outcome)).toEqual(["passed", "passed"]);
    expect([...retried]).toEqual(["flaky [A]"]);
    expect(sleep.mock.calls).toEqual([[2000]]);
    expect(steady).toHaveBeenCalledTimes(1);
    expect(providerCanaryExitCode(results.counts())).toBe(0);
  });

  it("skips only environment limitations, without retrying them", async () => {
    const retried = new Set<string>();
    const limited = vi.fn(async () => {
      throw new Error("HTTP 429 Too Many Requests");
    });
    const missingCli = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockRejectedValueOnce(new Error("rdt is not installed"));
    const entitlement = vi.fn(async () => {
      throw new Error("Alpha Vantage entitlement unavailable: premium access required");
    });
    const outage = vi.fn(async () => {
      throw new Error("HTTP 503 Service Unavailable");
    });

    const results = await runCases([
      providerCase("limited [A]", limited, { retried, sleep: noSleep }),
      providerCase("cli [B]", missingCli, { retried, sleep: noSleep }),
      providerCase("entitlement [D]", entitlement, { retried, sleep: noSleep }),
      providerCase("outage [C]", outage, { retried, sleep: noSleep }),
    ]);

    expect(results.all().map((result) => [result.name, result.outcome])).toEqual([
      ["limited [A]", "skipped"],
      ["cli [B]", "skipped"],
      ["entitlement [D]", "skipped"],
      ["outage [C]", "failed"],
    ]);
    expect(limited).toHaveBeenCalledTimes(1);
  });

  it("exits non-zero on any failure or when nothing passed", () => {
    expect(providerCanaryExitCode({ passed: 10, failed: 0 })).toBe(0);
    expect(providerCanaryExitCode({ passed: 10, failed: 1 })).toBe(1);
    expect(providerCanaryExitCode({ passed: 0, failed: 0 })).toBe(1);
  });
});

describe("provider canary failure reasons", () => {
  it("masks a provider key quoted inside an error message before it is printed", () => {
    const key = "ZQ7TESTKEY4AB9XY";
    const reason = canaryReason(
      `Alpha Vantage rate limited: We have detected your API key as ${key} and our standard API rate limit is 25 requests per day.`,
      [key, undefined],
    );

    expect(reason).not.toContain(key);
    expect(reason).toContain("We have detected your API key as [REDACTED]");
  });

  it("masks key query parameters and caps the length", () => {
    const reason = canaryReason(
      "fetch failed for https://api.example.com/x?series_id=DGS10&api_key=abc123def456",
      [],
      60,
    );
    expect(reason).not.toContain("abc123def456");
    expect(reason.length).toBeLessThanOrEqual(60);
  });
});
