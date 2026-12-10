import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../src/infra/cache.js";
import { HttpError } from "../../src/infra/http-client.js";
import { SymbolDataError } from "../../src/providers/errors.js";
import { ExternalToolNotInstalled } from "../../src/providers/external-tool-error.js";
import { LseHttpError } from "../../src/providers/lse-transport.js";
import { ProviderCredentialError } from "../../src/providers/provider-credential-error.js";
import type { RedditComment } from "../../src/providers/reddit.js";
import { getQuote } from "../../src/providers/yahoo-finance.js";
import type { FinancialStatement } from "../../src/types/fundamentals.js";
import type { FredSeries } from "../../src/types/macro.js";
import type { CryptoPrice, OHLCV, StockQuote } from "../../src/types/market.js";
import type { PredictionMarketQuote } from "../../src/types/prediction-markets.js";
import type { FearGreedData, RedditSentimentResult } from "../../src/types/sentiment.js";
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
  classifyLimitation,
  formatProviderSummary,
  MAX_AGE_MS,
  providerCanaryExitCode,
  runProviderChecks,
  writeStepSummary,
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
    expect(() => assertHistoryBars(bars, 2, NOW)).not.toThrow();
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
    expect(() => assertHistoryBars([], 1, NOW)).toThrow("history payload is empty");
    expect(() => assertHistoryBars([bars[1], bars[0]], 1, NOW)).toThrow("not strictly increasing");
    expect(() => assertHistoryBars([bars[0], bars[0]], 1, NOW)).toThrow("not strictly increasing");
    expect(() => assertHistoryBars(bars, 15, NOW)).toThrow(
      "history has 2 bars, expected at least 15",
    );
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
    expect(() => assertLseCandles([candle], NOW)).not.toThrow();
    expect(() => assertLseCandles([], NOW)).toThrow("LSE candles is not a non-empty array");
    expect(() => assertLseCandles([{ ...candle, close: "1.5" }], NOW)).toThrow(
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

describe("provider canary age limits, at their edges", () => {
  // Literal limits, so a loosened or tightened bound fails here.
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const iso = (ageMs: number) => new Date(NOW - ageMs).toISOString();
  const day = (daysBeforeToday: number) =>
    new Date(Date.parse("2026-12-10T00:00:00.000Z") - daysBeforeToday * DAY)
      .toISOString()
      .slice(0, 10);
  const bar = (ageMs: number): OHLCV => {
    const epoch = NOW - ageMs;
    return {
      date: new Date(epoch).toISOString().slice(0, 10),
      timestamp: Math.floor(epoch / 1000),
      open: 10,
      high: 11,
      low: 9,
      close: 10.5,
      volume: 1,
    };
  };

  it.each([
    [
      "exchange daily quote",
      6 * DAY,
      (age: number) => assertStockQuote({ ...quote, asOf: iso(age) }, "RY.TO", NOW),
    ],
    ["exchange daily bar", 6 * DAY, (age: number) => assertHistoryBars([bar(age)], 1, NOW)],
    [
      "24/7 daily bar",
      2 * DAY,
      (age: number) => assertHistoryBars([bar(age)], 1, NOW, MAX_AGE_MS.continuousDailyBar),
    ],
    [
      "fear & greed reading",
      6 * DAY,
      (age: number) => assertFearGreed({ ...fearGreed, asOf: iso(age) }, NOW),
    ],
    [
      "crypto spot price",
      HOUR,
      (age: number) => assertCryptoPrice({ ...cryptoPrice, asOf: iso(age) }, "bitcoin", NOW),
    ],
    [
      "crypto 4-hour candle",
      12 * HOUR,
      (age: number) =>
        assertCryptoHistory(
          [{ ...cryptoBars[0], timestamp: Math.floor((NOW - age) / 1000) }],
          1,
          NOW,
        ),
    ],
    [
      "LSE daily candle",
      6 * DAY,
      (age: number) =>
        assertLseCandles(
          [{ ts: iso(age), symbol: "AAPL", open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 }],
          NOW,
        ),
    ],
  ])("bounds a %s at its limit", (_label, limitMs, check) => {
    expect(() => check(limitMs - MINUTE)).not.toThrow();
    expect(() => check(limitMs + MINUTE)).toThrow(/ old \(limit /);
  });

  // Date-only values are read as the start of their UTC day; NOW is 15:00.
  it.each([
    ["Daily", 10],
    ["Weekly, Ending Friday", 66],
    ["Monthly", 137],
    ["Quarterly", 319],
    ["Annual", 957],
  ])("bounds a %s FRED series at %i days", (frequency, limitDays) => {
    const series = (daysBeforeToday: number): FredSeries => ({
      ...fred,
      frequency,
      observations: [{ date: day(daysBeforeToday), value: 1 }],
    });
    expect(() => assertFredSeries(series(limitDays - 1), "DGS10", 10, NOW)).not.toThrow();
    expect(() => assertFredSeries(series(limitDays), "DGS10", 10, NOW)).toThrow(
      "latest FRED observation is",
    );
  });

  it("keeps real late prints inside the FRED limits", () => {
    // CPI on 2025-12-17: the shutdown left September (dated 09-01) newest, 107 days old.
    const cpi: FredSeries = {
      ...fred,
      id: "CPIAUCSL",
      frequency: "Monthly",
      observations: [{ date: "2025-09-01", value: 324 }],
    };
    expect(() =>
      assertFredSeries(cpi, "CPIAUCSL", 10, Date.parse("2025-12-17T15:00:00.000Z")),
    ).not.toThrow();
    // GDP on a normal 28 October: Q2 (dated 04-01) is newest until the advance Q3 print.
    const gdp: FredSeries = {
      ...fred,
      id: "GDP",
      frequency: "Quarterly",
      observations: [{ date: "2026-04-01", value: 30_000 }],
    };
    expect(() =>
      assertFredSeries(gdp, "GDP", 10, Date.parse("2026-10-28T15:00:00.000Z")),
    ).not.toThrow();
  });

  it.each([
    [
      "earnings quarter",
      212,
      (date: string) =>
        assertEarnings(
          { symbol: "AAPL", quarterly: [{ date, reportedEPS: 1 }] } as never,
          "AAPL",
          NOW,
        ),
    ],
    [
      "annual statement",
      515,
      (date: string) => assertFinancialStatements([{ ...statement, fiscalDate: date }], NOW),
    ],
  ])("bounds a %s (dated at period end) at %i days", (_label, limitDays, check) => {
    expect(() => check(day(limitDays - 1))).not.toThrow();
    expect(() => check(day(limitDays))).toThrow(/ old \(limit /);
  });
});

describe("provider canary freshness floors", () => {
  const DAY = 86_400_000;

  it("rejects a stock quote whose market time is older than a long market closure", () => {
    expect(() =>
      assertStockQuote({ ...quote, asOf: "2019-06-03T20:00:00.000Z" }, "RY.TO", NOW),
    ).toThrow(/quote asOf is \d+ days old/);
    // Christmas + Boxing Day + a weekend: the last session is 5 days back.
    expect(() =>
      assertStockQuote({ ...quote, asOf: new Date(NOW - 5 * DAY).toISOString() }, "RY.TO", NOW),
    ).not.toThrow();
  });

  it("rejects daily history whose latest bar is stale, by the bar cadence", () => {
    const old: OHLCV[] = [
      { date: "2019-06-03", open: 10, high: 11, low: 9.5, close: 10.5, volume: 1000 },
      { date: "2019-06-04", open: 10.5, high: 11.2, low: 10.1, close: 11, volume: 900 },
    ];
    expect(() => assertHistoryBars(old, 2, NOW)).toThrow(/latest history bar is \d+ days old/);
    expect(() => assertHistoryBars(bars, 2, NOW)).not.toThrow();
    // A 24/7 market has a bar every day, so three days without one is stale.
    const threeDaysOld: OHLCV[] = [
      { date: "2026-12-06", open: 10, high: 11, low: 9.5, close: 10.5, volume: 1000 },
      { date: "2026-12-07", open: 10.5, high: 11.2, low: 10.1, close: 11, volume: 900 },
    ];
    expect(() => assertHistoryBars(threeDaysOld, 2, NOW)).not.toThrow();
    expect(() => assertHistoryBars(threeDaysOld, 2, NOW, MAX_AGE_MS.continuousDailyBar)).toThrow(
      "latest history bar is 3 days old",
    );
  });

  it("rejects stale crypto spot prices and OHLC candles", () => {
    expect(() =>
      assertCryptoPrice({ ...cryptoPrice, asOf: "2019-06-03T20:00:00.000Z" }, "bitcoin", NOW),
    ).toThrow(/crypto asOf is \d+ days old/);
    const stale = cryptoBars.map((bar) => ({
      ...bar,
      timestamp: (bar.timestamp ?? 0) - 2 * 86_400,
    }));
    expect(() => assertCryptoHistory(stale, 2, NOW)).toThrow(/latest crypto bar is .* old/);
  });

  it("rejects a stale fear & greed reading", () => {
    expect(() => assertFearGreed({ ...fearGreed, asOf: "2019-06-03T00:00:00.000Z" }, NOW)).toThrow(
      /fear & greed asOf is \d+ days old/,
    );
  });

  it("bounds FRED observations by the series frequency", () => {
    const monthly: FredSeries = {
      ...fred,
      id: "CPIAUCSL",
      frequency: "Monthly",
      observations: [
        { date: "2026-09-01", value: 320 },
        { date: "2026-10-01", value: 321 },
      ],
    };
    // October CPI is the newest print in early December: fine for a monthly series.
    expect(() => assertFredSeries(monthly, "CPIAUCSL", 10, NOW)).not.toThrow();
    // The same dates on a daily series are two months stale.
    expect(() => assertFredSeries({ ...monthly, frequency: "Daily" }, "CPIAUCSL", 10, NOW)).toThrow(
      /latest FRED observation is \d+ days old/,
    );
    expect(() =>
      assertFredSeries(
        { ...monthly, observations: [{ date: "2019-06-01", value: 250 }] },
        "CPIAUCSL",
        10,
        NOW,
      ),
    ).toThrow(/latest FRED observation is \d+ days old/);
    expect(() =>
      assertFredSeries({ ...monthly, frequency: "Fortnightly" }, "CPIAUCSL", 10, NOW),
    ).toThrow("FRED frequency Fortnightly has no freshness bound");
  });

  it("rejects stale earnings, statements and LSE candles", () => {
    expect(() =>
      assertEarnings(
        { symbol: "AAPL", quarterly: [{ date: "2019-06-30", reportedEPS: 1 }] } as never,
        "AAPL",
        NOW,
      ),
    ).toThrow(/latest earnings quarter is \d+ days old/);
    expect(() =>
      assertFinancialStatements([{ ...statement, fiscalDate: "2019-09-30" }], NOW),
    ).toThrow(/latest statement is \d+ days old/);
    const candle = {
      ts: "2019-06-03",
      symbol: "AAPL",
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
    };
    expect(() => assertLseCandles([candle], NOW)).toThrow(/latest LSE candle is \d+ days old/);
  });
});

describe("provider canary skip classification", () => {
  it("skips only on structured rate-limit and missing-tool errors", () => {
    expect(classifyLimitation(new HttpError(429, "Too Many Requests", ""))).toEqual({
      status: "skipped",
      reason: "rate limited (HTTP 429)",
    });
    expect(classifyLimitation(new LseHttpError(429, "slow down"))).toEqual({
      status: "skipped",
      reason: "rate limited (HTTP 429)",
    });
    expect(classifyLimitation(new ExternalToolNotInstalled("rdt", "pipx install rdt"))).toEqual({
      status: "not-run",
      reason: "tool missing: rdt",
    });
    expect(
      classifyLimitation(
        new Error(
          "Alpha Vantage rate limited: our standard API rate limit is 25 requests per day.",
        ),
      ),
    ).toMatchObject({ status: "skipped" });
    expect(
      classifyLimitation(
        new Error("Alpha Vantage entitlement unavailable: premium access required"),
      ),
    ).toMatchObject({ status: "skipped" });
  });

  it.each([
    ["an auth failure that mentions a rate limit", new Error("Invalid API key; rate limited")],
    ["a 429 only in free text", new Error("upstream said HTTP 429 Too Many Requests")],
    ["a quoted install hint", new Error("bad response: rdt is not installed")],
    ["a credential error", new ProviderCredentialError("alpha_vantage", "stale", 401)],
    ["a 401", new HttpError(401, "Unauthorized", "rate limited")],
    ["a 503", new HttpError(503, "Service Unavailable", "")],
    [
      "an unanchored Alpha Vantage phrase",
      new Error("validation failed: Alpha Vantage rate limited: x"),
    ],
  ])("never skips %s", (_label, error) => {
    expect(classifyLimitation(error)).toBeUndefined();
  });
});

describe("provider canary retry, skip and exit policy", () => {
  const noSleep = () => Promise.resolve();
  const yahoo = { provider: "Yahoo", access: "keyless" } as const;
  const coingecko = { provider: "CoinGecko", access: "keyless" } as const;
  const alphaVantage = { provider: "Alpha Vantage", access: "keyed" } as const;

  it("fails a shape change that persists through the retry", async () => {
    const run = vi.fn(async () => assertStockQuote({ ...quote, price: 0 }, "RY.TO", NOW));
    const results = await runProviderChecks([{ ...yahoo, name: "quote [RY.TO]", run }], {
      sleep: noSleep,
    });

    expect(results[0]).toMatchObject({
      status: "failed",
      reason: "quote price is not a positive finite number",
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(providerCanaryExitCode(results)).toBe(1);
  });

  it("records a pass on the retry separately from a first-attempt pass", async () => {
    const flaky = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(undefined);
    const steady = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const sleep = vi.fn(noSleep);

    const results = await runProviderChecks(
      [
        { ...yahoo, name: "flaky [A]", run: flaky },
        { ...yahoo, name: "steady [B]", run: steady },
      ],
      { sleep, retryDelayMs: 2000 },
    );

    expect(results.map((result) => result.status)).toEqual(["passed-after-retry", "passed"]);
    expect(sleep.mock.calls).toEqual([[2000]]);
    expect(steady).toHaveBeenCalledTimes(1);
    expect(providerCanaryExitCode(results)).toBe(0);
  });

  it("skips a 429 without retrying and fails a genuine outage", async () => {
    const limited = vi.fn(async () => {
      throw new HttpError(429, "Too Many Requests", "");
    });
    const outage = vi.fn(async () => {
      throw new HttpError(503, "Service Unavailable", "");
    });
    const authWithRateText = vi.fn(async () => {
      throw new Error("Invalid API key; rate limited");
    });

    const results = await runProviderChecks(
      [
        { ...yahoo, name: "limited [A]", run: limited },
        { ...yahoo, name: "outage [B]", run: outage },
        { ...alphaVantage, name: "auth [C]", run: authWithRateText },
      ],
      { sleep: noSleep },
    );

    expect(results.map((result) => [result.name, result.status])).toEqual([
      ["limited [A]", "skipped"],
      ["outage [B]", "failed"],
      ["auth [C]", "failed"],
    ]);
    expect(limited).toHaveBeenCalledTimes(1);
  });

  it("explains a halted symbol's missing candle instead of a bare data error", async () => {
    const results = await runProviderChecks(
      [
        {
          ...yahoo,
          name: "get_stock_quote [HALT]",
          run: async () => {
            throw new SymbolDataError("HALT", "yahoo", "inconsistent session OHLC");
          },
        },
      ],
      { sleep: noSleep },
    );

    expect(results[0].status).toBe("failed");
    expect(results[0].reason).toMatch(
      /^yahoo returned no coherent session candle for HALT \(open\/high\/low missing or outside the price range, as for a halted or untraded symbol\)/,
    );
  });

  describe("when every Yahoo check is rate limited", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => cache.clear());
    afterEach(() => {
      vi.useRealTimers();
      globalThis.fetch = originalFetch;
      cache.clear();
    });

    it("exits non-zero even though another provider passed", async () => {
      // The HTTP client waits at least 2s between 429 retries: run those waits on fake time.
      vi.useFakeTimers();
      globalThis.fetch = vi.fn(async () => ({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        text: async () => "",
        headers: new Headers({ "retry-after": "0" }),
      })) as unknown as typeof fetch;

      const run = runProviderChecks(
        [
          ...["AAPL", "MSFT", "RY.TO"].map((symbol) => ({
            ...yahoo,
            name: `get_stock_quote [${symbol}]`,
            run: async () => assertStockQuote(await getQuote(symbol), symbol),
          })),
          { ...coingecko, name: "get_crypto_price [bitcoin]", run: async () => {} },
        ],
        { sleep: noSleep },
      );
      let settled = false;
      void run.finally(() => {
        settled = true;
      });
      while (!settled) await vi.advanceTimersByTimeAsync(1_000);
      const results = await run;

      expect(results.map((result) => result.status)).toEqual([
        "skipped",
        "skipped",
        "skipped",
        "passed",
      ]);
      expect(providerCanaryExitCode(results)).toBe(1);
      expect(formatProviderSummary(results)).toContain(
        "Yahoo get_stock_quote needs no key and every check was skipped",
      );
    });
  });

  it("lets a keyed provider skip on quota, loudly, while the keyless ones pass", async () => {
    const quota = async () => {
      throw new Error(
        "Alpha Vantage rate limited: our standard API rate limit is 25 requests per day.",
      );
    };
    const results = await runProviderChecks(
      [
        { ...yahoo, name: "get_stock_quote [AAPL]", run: async () => {} },
        { ...coingecko, name: "get_crypto_price [bitcoin]", run: async () => {} },
        { ...alphaVantage, name: "company_overview [AAPL]", run: quota },
        { ...alphaVantage, name: "earnings [AAPL]", run: quota },
      ],
      { sleep: noSleep },
    );

    expect(providerCanaryExitCode(results)).toBe(0);
    expect(formatProviderSummary(results)).toContain(
      "⚠️ Alpha Vantage: every check skipped (quota or rate limit); no drift coverage this run",
    );
  });

  it("exits non-zero when nothing passed", () => {
    expect(providerCanaryExitCode([])).toBe(1);
  });

  it("does not count a local check as network evidence", async () => {
    const results = await runProviderChecks(
      [
        {
          provider: "Sentiment store",
          access: "local",
          name: "sentiment_store [round-trip]",
          run: async () => {},
        },
        {
          provider: "Reddit (rdt)",
          access: "tool",
          name: "reddit [stocks]",
          notRun: "tool missing: rdt",
        },
        {
          ...alphaVantage,
          name: "earnings [AAPL]",
          run: async () => {
            throw new Error("Alpha Vantage rate limited: 25 requests per day.");
          },
        },
      ],
      { sleep: noSleep },
    );

    expect(providerCanaryExitCode(results)).toBe(1);
    expect(formatProviderSummary(results)).toContain("No network check passed");
  });

  it("fails when one keyless tool family is fully skipped while another passes", async () => {
    const limited = async () => {
      throw new HttpError(429, "Too Many Requests", "");
    };
    const results = await runProviderChecks(
      [
        ...["AAPL", "MSFT", "RY.TO"].map((symbol) => ({
          ...yahoo,
          name: `get_stock_quote [${symbol}]`,
          run: limited,
        })),
        { ...yahoo, name: "get_stock_history [AAPL]", run: async () => {} },
        { ...coingecko, name: "get_crypto_price [bitcoin]", run: limited },
        { ...coingecko, name: "get_crypto_price [ethereum]", run: async () => {} },
      ],
      { sleep: noSleep },
    );

    expect(providerCanaryExitCode(results)).toBe(1);
    const summary = formatProviderSummary(results);
    expect(summary).toContain("Yahoo get_stock_quote needs no key and every check was skipped");
    expect(summary).not.toContain("CoinGecko get_crypto_price needs no key");
  });
});

describe("provider canary summary", () => {
  it("counts not-run checks per provider and in the totals", async () => {
    const results = await runProviderChecks(
      [
        {
          provider: "Yahoo",
          access: "keyless",
          name: "get_stock_quote [AAPL]",
          run: async () => {},
        },
        { provider: "FRED", access: "keyed", name: "fred [DGS10]", notRun: "no key" },
        {
          provider: "Reddit",
          access: "tool",
          name: "reddit [stocks]",
          run: async () => {
            throw new ExternalToolNotInstalled("rdt", "pipx install rdt");
          },
        },
      ],
      { sleep: () => Promise.resolve() },
    );

    expect(results.map((result) => [result.name, result.status, result.reason])).toEqual([
      ["get_stock_quote [AAPL]", "passed", undefined],
      ["fred [DGS10]", "not-run", "no key"],
      ["reddit [stocks]", "not-run", "tool missing: rdt"],
    ]);
    const summary = formatProviderSummary(results);
    expect(summary).toContain(
      "Total: 3 | PASS: 1 (after retry: 0) | FAIL: 0 | SKIP: 0 | NOT RUN: 2",
    );
    expect(summary).toContain("| Provider | Access | Pass | Retry pass | Fail | Skip | Not run |");
    expect(summary).toContain("| FRED | keyed | 0 | 0 | 0 | 0 | 1 (no key) |");
    expect(summary).toContain("| Reddit | tool | 0 | 0 | 0 | 0 | 1 (tool missing: rdt) |");
    expect(providerCanaryExitCode(results)).toBe(0);
  });

  it("appends the summary to GITHUB_STEP_SUMMARY only when it is set", () => {
    const dir = mkdtempSync(join(tmpdir(), "canary-summary-"));
    try {
      const path = join(dir, "summary.md");
      writeFileSync(path, "## earlier step\n");
      expect(writeStepSummary("| table |", { GITHUB_STEP_SUMMARY: path })).toBe(true);
      expect(readFileSync(path, "utf-8")).toBe("## earlier step\n| table |\n");
      expect(writeStepSummary("| table |", {})).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("masks the URL-encoded form of a key sent in a parameter no pattern covers", () => {
    const key = "Zq7Tk/4AbW+9XyQ=Rm2Lp&Hd5 Vn";
    for (const encoded of [
      encodeURIComponent(key),
      new URLSearchParams({ k: key }).toString().slice(2),
    ]) {
      const reason = canaryReason(`GET https://x.example/v1?api_token=${encoded}&s=1 failed`, [
        key,
      ]);
      expect(reason).not.toMatch(/Zq7Tk|4AbW|9XyQ|Rm2Lp|Hd5/);
      expect(reason).toContain("api_token=[REDACTED]");
    }
  });
});
