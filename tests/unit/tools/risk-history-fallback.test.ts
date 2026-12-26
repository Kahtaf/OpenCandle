import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { priceComparisonTool } from "../../../src/tools/market/price-comparison.js";
import { stockHistoryTool } from "../../../src/tools/market/stock-history.js";
import { correlationTool } from "../../../src/tools/portfolio/correlation.js";
import { riskAnalysisTool } from "../../../src/tools/portfolio/risk-analysis.js";
import avDailyCompact from "../../fixtures/alphavantage/AAPL-time-series-daily-compact.json";
import yahooHistory5y from "../../fixtures/yahoo/AAPL-history-5y.json";
import sgovHistory1y from "../../fixtures/yahoo/SGOV-history-1y.json";
import shibHistory from "../../fixtures/yahoo/SHIB-USD-history-1y.json";
import { withInstantTimers } from "../../support/instant-timers.js";
import { lseCsvResponse, lseUsageFixture } from "../../support/lse.js";

const configMock = vi.hoisted(() => ({
  alphaVantageApiKey: "av-test-key",
  lseApiKey: "lse-test-key" as string | undefined,
}));

vi.mock("../../../src/config.js", () => ({ getConfig: () => configMock }));

const AV_INVALID_CALL = {
  "Error Message":
    "Invalid API call. Please retry or visit the documentation (https://www.alphavantage.co/documentation/) for TIME_SERIES_DAILY.",
};

// A stock rising 0.1% every trading day with a 4:1 split 65 bars before the end.
// Alpha Vantage TIME_SERIES_DAILY reports as-traded closes, so its series drops
// to a quarter at the split; LSE reports the continuous series for adjusted=1.
const BAR_COUNT = 300;
const SPLIT_INDEX = BAR_COUNT - 65;
const tradingDates = yahooHistory5y.chart.result[0].timestamp
  .slice(-BAR_COUNT)
  .map((ts) => new Date(ts * 1000).toISOString().slice(0, 10));
const adjustedClose = (i: number) => 100 * 1.001 ** i;
const asTradedClose = (i: number) => adjustedClose(i) * (i < SPLIT_INDEX ? 4 : 1);

const avSplitSeries = {
  "Meta Data": { "2. Symbol": "AAPL", "4. Output Size": "Full size" },
  "Time Series (Daily)": Object.fromEntries(
    tradingDates.map((date, i) => {
      const close = asTradedClose(i).toFixed(4);
      return [
        date,
        {
          "1. open": close,
          "2. high": close,
          "3. low": close,
          "4. close": close,
          "5. volume": "1",
        },
      ];
    }),
  ),
};

// Mirrors the LSE v3 export: an adjusted=1 request gets the split-adjusted
// series and the x-lse3-adjusted confirmation; any other request gets
// as-traded closes. `confirmAdjusted: false` models a server that drops the
// confirmation header.
function lseResponse(url: URL, confirmAdjusted: boolean): Response {
  if (url.pathname === "/v3/usage") return Response.json(lseUsageFixture);
  if (url.pathname !== "/v3/export") throw new Error(`Unexpected LSE path: ${url.pathname}`);
  const adjusted = url.searchParams.get("adjusted") === "1";
  const rows = tradingDates.map((date, i) => {
    const close = (adjusted ? adjustedClose(i) : asTradedClose(i)).toFixed(4);
    return { time: `${date} 14:30:00`, open: close, high: close, low: close, close, volume: 1 };
  });
  return lseCsvResponse(rows, adjusted && confirmAdjusted ? { "x-lse3-adjusted": "1" } : {});
}

function stubProviders(
  yahooDown: ReadonlySet<string>,
  avBody: unknown = avSplitSeries,
  yahooDownStatus = 404,
  { confirmAdjusted = true } = {},
) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.includes("yahoo")) {
      const symbol = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (yahooDown.has(symbol)) return new Response("unavailable", { status: yahooDownStatus });
      return Response.json(yahooHistory5y);
    }
    if (url.hostname === "www.alphavantage.co") return Response.json(avBody);
    if (url.hostname === "download.londonstrategicedge.com")
      return lseResponse(url, confirmAdjusted);
    throw new Error(`Unexpected provider host: ${url.hostname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function alphaVantageCalls(fetchMock: ReturnType<typeof stubProviders>): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes("alphavantage.co")).length;
}

function lseExportRequests(fetchMock: ReturnType<typeof stubProviders>): URL[] {
  return fetchMock.mock.calls
    .map(([url]) => new URL(String(url)))
    .filter((url) => url.hostname === "download.londonstrategicedge.com")
    .filter((url) => url.pathname === "/v3/export");
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  const item = result.content[0];
  if (item?.type !== "text" || item.text === undefined) throw new Error("expected text content");
  return item.text;
}

describe("risk tools use split-adjusted history from the fallback chain", () => {
  beforeEach(() => {
    cache.clear();
    configMock.lseApiKey = "lse-test-key";
    rateLimiter.configure("yahoo", 100, 100);
    rateLimiter.configure("alphavantage", 100, 100);
    rateLimiter.configure("lse", 100, 100);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cache.clear();
  });

  it("analyze_risk takes split-adjusted LSE history over unadjusted Alpha Vantage closes when Yahoo fails", async () => {
    const fetchMock = stubProviders(new Set(["AAPL"]), avSplitSeries, 503);

    const result = await withInstantTimers(() =>
      riskAnalysisTool.execute("risk-split", { symbol: "AAPL", period: "6mo" }),
    );
    const text = textOf(result);

    expect(alphaVantageCalls(fetchMock)).toBe(0);
    expect(lseExportRequests(fetchMock).map((url) => url.searchParams.get("adjusted"))).toEqual([
      "1",
    ]);
    expect(text).toContain("Source: London Strategic Edge");
    expect(result.details).toMatchObject({ symbol: "AAPL", provider: "lse", returnBasis: "price" });
    // The fallback has no dividend-adjusted closes, and says so.
    expect(result.details?.caveats).toEqual([
      expect.stringMatching(/dividends are not included.*London Strategic Edge/),
    ]);
    expect(result.details?.annualizedReturn).toBeGreaterThan(0);
    expect(result.details?.maxDrawdown).toBeLessThan(0.01);
    expect(text).not.toMatch(/split-adjusted/i);
  });

  it("analyze_risk reports unavailable when LSE does not confirm the export is split-adjusted", async () => {
    const fetchMock = stubProviders(new Set(["AAPL"]), avSplitSeries, 503, {
      confirmAdjusted: false,
    });

    const result = await withInstantTimers(() =>
      riskAnalysisTool.execute("risk-unconfirmed", {
        symbol: "AAPL",
        period: "6mo",
      }),
    );

    expect(lseExportRequests(fetchMock)).toHaveLength(1);
    expect(alphaVantageCalls(fetchMock)).toBe(0);
    expect(result.details).toBeNull();
    expect(textOf(result)).toContain("Risk analysis unavailable for AAPL");
  });

  it("analyze_risk reports unavailable instead of using Alpha Vantage when no split-adjusted source answers", async () => {
    configMock.lseApiKey = undefined;
    const fetchMock = stubProviders(new Set(["AAPL"]));

    const result = await withInstantTimers(() =>
      riskAnalysisTool.execute("risk-no-lse", { symbol: "AAPL", period: "6mo" }),
    );

    expect(alphaVantageCalls(fetchMock)).toBe(0);
    expect(result.details).toBeNull();
    expect(textOf(result)).toContain("Risk analysis unavailable for AAPL");
  });

  it("analyze_correlation takes a symbol's split-adjusted LSE history over Alpha Vantage when Yahoo fails", async () => {
    const fetchMock = stubProviders(new Set(["MSFT"]));

    const result = await withInstantTimers(() =>
      correlationTool.execute("corr-split", {
        symbols: ["AAPL", "MSFT"],
        period: "1y",
      }),
    );
    const text = textOf(result);

    expect(alphaVantageCalls(fetchMock)).toBe(0);
    expect(result.details?.matrix).toHaveProperty("MSFT");
    expect(result.details?.dropped).toEqual([]);
    expect(result.details?.sources).toEqual({ AAPL: "yahoo", MSFT: "lse" });
    expect(result.details?.caveats).toEqual([]);
    expect(text).toContain("Sources: AAPL Yahoo Finance, MSFT London Strategic Edge");
  });

  it("analyze_correlation drops a symbol no split-adjusted source can serve and keeps the rest", async () => {
    configMock.lseApiKey = undefined;
    const fetchMock = stubProviders(new Set(["MSFT"]));

    const result = await withInstantTimers(() =>
      correlationTool.execute("corr-no-lse", {
        symbols: ["AAPL", "MSFT", "QQQ"],
        period: "1y",
      }),
    );
    const text = textOf(result);

    expect(alphaVantageCalls(fetchMock)).toBe(0);
    expect(result.details?.matrix).toHaveProperty("QQQ");
    expect(result.details?.matrix).not.toHaveProperty("MSFT");
    expect(result.details?.dropped).toEqual([
      { symbol: "MSFT", reason: expect.stringContaining("HTTP 404") },
    ]);
    expect(text).toMatch(/Symbols dropped:\n {2}- MSFT: /);
  });

  it("analyze_correlation discloses which symbol came from a stale cached history", async () => {
    const staleBars = tradingDates.slice(-60).map((date, i) => {
      const close = 100 + i + (i % 3);
      return { date, open: close, high: close, low: close, close, volume: 1 };
    });
    cache.set("yahoo:history:MSFT:1y:1d", staleBars, -1);
    configMock.lseApiKey = undefined;
    stubProviders(new Set(["MSFT"]));

    const result = await withInstantTimers(() =>
      correlationTool.execute("corr-stale", {
        symbols: ["AAPL", "MSFT"],
        period: "1y",
      }),
    );

    expect(result.details?.matrix).toHaveProperty("MSFT");
    expect(result.details?.caveats).toEqual([expect.stringMatching(/^MSFT: Stale cache/)]);
    expect(textOf(result)).toMatch(/Caveats:\n {2}- MSFT: Stale cache/);
  });

  it("analyze_risk attributes Yahoo with no caveats when Yahoo serves the history", async () => {
    globalThis.fetch = vi.fn(async () => Response.json(sgovHistory1y));

    const result = await withInstantTimers(() =>
      riskAnalysisTool.execute("risk-primary", { symbol: "SGOV" }),
    );

    expect(textOf(result)).toContain("Source: Yahoo Finance");
    expect(result.details).toMatchObject({ provider: "yahoo", caveats: [] });
  });

  it("analyze_risk discloses a stale cached history instead of presenting it as fresh", async () => {
    const bars = Array.from({ length: 60 }, (_, i) => ({
      date: `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, "0")}`,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100 + i + (i % 3),
      volume: 1_000_000,
    }));
    cache.set("yahoo:history:AAPL:1y:1d", bars, -1);
    configMock.lseApiKey = undefined;
    stubProviders(new Set(["AAPL"]));

    const result = await withInstantTimers(() =>
      riskAnalysisTool.execute("risk-stale", { symbol: "AAPL" }),
    );

    expect(textOf(result)).toMatch(/stale cache/i);
    expect(result.details).toMatchObject({ provider: "yahoo" });
    expect(result.details?.caveats).toContainEqual(expect.stringMatching(/stale cache/i));
  });
});

describe("get_price_comparison uses split-adjusted history from the fallback chain", () => {
  beforeEach(() => {
    cache.clear();
    configMock.lseApiKey = "lse-test-key";
    rateLimiter.configure("yahoo", 100, 100);
    rateLimiter.configure("alphavantage", 100, 100);
    rateLimiter.configure("lse", 100, 100);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cache.clear();
  });

  it("indexes a symbol from split-adjusted LSE history instead of Alpha Vantage closes when Yahoo fails", async () => {
    const fetchMock = stubProviders(new Set(["MSFT"]), avSplitSeries, 503);

    const result = await withInstantTimers(() =>
      priceComparisonTool.execute("compare-split", {
        symbols: ["AAPL", "MSFT"],
        range: "1y",
      }),
    );
    const msft = result.details.series.find((series) => series.symbol === "MSFT");

    expect(Math.min(...(msft?.indexed ?? []))).toBeGreaterThanOrEqual(100);
    expect(msft?.provider).toBe("lse");
    expect(result.details.unavailableSymbols).toEqual([]);
    expect(alphaVantageCalls(fetchMock)).toBe(0);
  });

  it("reports a symbol unavailable instead of using Alpha Vantage when no split-adjusted source answers", async () => {
    configMock.lseApiKey = undefined;
    const fetchMock = stubProviders(new Set(["MSFT"]), avSplitSeries, 503);

    const result = await withInstantTimers(() =>
      priceComparisonTool.execute("compare-no-lse", {
        symbols: ["AAPL", "MSFT", "QQQ"],
        range: "1y",
      }),
    );

    expect(result.details.series.map((series) => series.symbol)).toEqual(["AAPL", "QQQ"]);
    expect(result.details.unavailableSymbols).toEqual(["MSFT"]);
    expect(alphaVantageCalls(fetchMock)).toBe(0);
  });
});

describe("get_stock_history keeps the Alpha Vantage fallback", () => {
  beforeEach(() => {
    cache.clear();
    configMock.lseApiKey = undefined;
    rateLimiter.configure("yahoo", 100, 100);
    rateLimiter.configure("alphavantage", 100, 100);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cache.clear();
  });

  it("serves Alpha Vantage bars when Yahoo fails", async () => {
    const fetchMock = stubProviders(new Set(["AAPL"]), avDailyCompact);

    const result = await withInstantTimers(() =>
      stockHistoryTool.execute("history-av", { symbol: "AAPL", range: "3mo" }),
    );

    expect(alphaVantageCalls(fetchMock)).toBe(1);
    expect(textOf(result)).toContain("AAPL — 66 bars (3mo, 1d)");
  });

  it("reports an Alpha Vantage symbol rejection as a rejected symbol, not a stale credential", async () => {
    stubProviders(new Set(["NOPE"]), AV_INVALID_CALL);

    const result = await withInstantTimers(() =>
      stockHistoryTool.execute("history-av-invalid", {
        symbol: "NOPE",
        range: "3mo",
      }),
    );
    const text = textOf(result);

    expect(text).toContain("Stock history unavailable for NOPE");
    expect(text).toMatch(/alphavantage: Alpha Vantage rejected the symbol/);
    expect(text).not.toContain("credential");
  });

  it("ignores Alpha Vantage bars with a missing or non-finite close", async () => {
    const series = structuredClone(avDailyCompact["Time Series (Daily)"]) as Record<
      string,
      Record<string, string>
    >;
    const dates = Object.keys(series);
    series[dates[10]]["4. close"] = "";
    series[dates[20]]["4. close"] = "Infinity";
    stubProviders(new Set(["AAPL"]), { ...avDailyCompact, "Time Series (Daily)": series });

    const result = await withInstantTimers(() =>
      stockHistoryTool.execute("history-av-sparse", {
        symbol: "AAPL",
        range: "5y",
      }),
    );

    expect(textOf(result)).toContain(`AAPL — ${dates.length - 2} bars (5y, 1d)`);
  });

  it("reports unavailable when Alpha Vantage history has no usable closes", async () => {
    const series = Object.fromEntries(
      Object.entries(avDailyCompact["Time Series (Daily)"]).map(([date, bar]) => [
        date,
        { ...bar, "4. close": "" },
      ]),
    );
    stubProviders(new Set(["MSFT"]), { ...avDailyCompact, "Time Series (Daily)": series });

    const result = await withInstantTimers(() =>
      stockHistoryTool.execute("history-av-empty", {
        symbol: "MSFT",
        range: "3mo",
      }),
    );

    expect(textOf(result)).toMatch(/alphavantage: Alpha Vantage: No usable daily closes for MSFT/);
  });
});

describe("a price history rounded too coarsely", () => {
  // Yahoo rounds SHIB-USD to a millionth of a dollar: 8 distinct closes in 365 days.
  it("refuses risk figures and says why", async () => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(shibHistory))),
    );
    try {
      const result = await riskAnalysisTool.execute("call-shib", { symbol: "SHIB-USD" });

      expect(result.details).toBeNull();
      expect((result.content[0] as { text: string }).text).toBe(
        "⚠ Risk analysis unavailable for SHIB-USD: its price history is rounded to 8 distinct closes over 365 days (steps of about 20% of the price), too coarse for return, volatility, drawdown or VaR figures.",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
