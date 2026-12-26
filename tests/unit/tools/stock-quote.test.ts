import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";
import { stockQuoteTool } from "../../../src/tools/market/stock-quote.js";
import type { StockQuote } from "../../../src/types/market.js";
import globalQuoteFixture from "../../fixtures/alphavantage/AAPL-global-quote.json";
import quoteFixture from "../../fixtures/yahoo/AAPL-quote.json";
import bndChartFixture from "../../fixtures/yahoo/BND-quote.json";
import bndTopHoldingsFixture from "../../fixtures/yahoo/BND-top-holdings.json";
import brkBNotFoundFixture from "../../fixtures/yahoo/BRK.B-not-found.json";
import btcAboveHighFixture from "../../fixtures/yahoo/BTC-USD-price-above-high.json";
import gldChartFixture from "../../fixtures/yahoo/GLD-quote.json";
import gldTopHoldingsFixture from "../../fixtures/yahoo/GLD-top-holdings.json";
import nvdaChartFixture from "../../fixtures/yahoo/NVDA-quote.json";
import nvdaV7QuoteFixture from "../../fixtures/yahoo/NVDA-v7-quote.json";
import delistedChartFixture from "../../fixtures/yahoo/TWTR-delisted-chart.json";
import vodChartFixture from "../../fixtures/yahoo/VOD.L-quote.json";
import vodV7QuoteFixture from "../../fixtures/yahoo/VOD.L-v7-quote.json";
import weekendStaleQuoteFixture from "../../fixtures/yahoo/weekend-stale-quote.json";
import invalidQuoteFixture from "../../fixtures/yahoo/XXFAKEXX-quote.json";
import { withInstantTimers } from "../../support/instant-timers.js";

const yahooFinanceMock = vi.hoisted(() => ({ quote: vi.fn(), quoteSummary: vi.fn() }));

vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quote: yahooFinanceMock.quote, quoteSummary: yahooFinanceMock.quoteSummary };
  }),
}));

describe("get_stock_quote tool", () => {
  const originalFetch = globalThis.fetch;
  const originalAlphaVantageApiKey = process.env.ALPHA_VANTAGE_API_KEY;

  beforeEach(() => {
    cache.clear();
    yahooFinanceMock.quote.mockReset();
    yahooFinanceMock.quoteSummary.mockReset();
    // Pin the Alpha Vantage key so the fallback branch is covered identically
    // with or without a developer .env / shell key. An empty string is
    // deliberately not `undefined`, which stops `loadEnv()` from refilling it.
    process.env.ALPHA_VANTAGE_API_KEY = "";
    resetConfigCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (originalAlphaVantageApiKey == null) {
      delete process.env.ALPHA_VANTAGE_API_KEY;
    } else {
      process.env.ALPHA_VANTAGE_API_KEY = originalAlphaVantageApiKey;
    }
    resetConfigCache();
  });

  it("tells a dotted share class how Yahoo writes it, and says nothing for a London listing", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn(async () => Response.json(brkBNotFoundFixture, { status: 404 }));

    const text = async (symbol: string) => {
      const { content } = await stockQuoteTool.execute("call", { symbol });
      return content[0].type === "text" ? content[0].text : "";
    };

    expect(await text("BRK.B")).toContain("Yahoo Finance writes a share class with a dash: BRK-B");
    expect(await text("XYZQ.L")).not.toContain("share class");
  });

  it("normalizes the symbol and returns a formatted and structured price", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-05T16:00:00.000Z"));
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(quoteFixture),
    });

    const result = await stockQuoteTool.execute("call-1", { symbol: "aapl" });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/AAPL?"), expect.anything());
    expect(result.details.symbol).toBe("AAPL");
    expect(result.details.price).toBe(178.72);
    expect(result.details.freshness.providerDataAt).toBe("2026-07-02T20:00:00.000Z");
    const text = result.content[0];
    expect(text.type).toBe("text");
    if (text.type !== "text") throw new Error("expected text content");
    expect(text.text).toContain("AAPL");
    expect(text.text).toContain("178.72");
    expect(text.text).toContain("52W Range");
    expect(text.text.split("\n").at(-1)).toMatch(/^As of 2026-07-02 16:00 ET \(.+\)\.$/);
  });

  it("shows a day figure Yahoo contradicts as N/A beside the price", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(btcAboveHighFixture)));

    const result = await stockQuoteTool.execute("call-btc", { symbol: "BTC-USD" });

    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("Open: $49857.88 | High: N/A | Low: $49705.94"),
    });
  });

  it("reports the market cap Yahoo returns for a large cap", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(nvdaChartFixture)));
    yahooFinanceMock.quote.mockResolvedValue(nvdaV7QuoteFixture.quoteResponse.result[0]);

    const result = await stockQuoteTool.execute("call-nvda", { symbol: "NVDA" });

    expect(result.details?.marketCap).toBe(3160117608448);
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("Market Cap: $3.16T"),
    });
  });

  it("reports a bond fund's asset mix from the fund's holdings composition (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(bndChartFixture)));
    yahooFinanceMock.quoteSummary.mockResolvedValue(bndTopHoldingsFixture);

    const result = await stockQuoteTool.execute("call-bnd", { symbol: "BND" });

    expect(result.details?.assetMix).toEqual({ stocks: 0, bonds: 98.62, other: 1.38 });
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("Asset mix: 0% stocks, 98.6% bonds, 1.4% other"),
    });
  });

  it("reports a company share as all stocks without a fund lookup (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(nvdaChartFixture)));
    yahooFinanceMock.quote.mockResolvedValue(nvdaV7QuoteFixture.quoteResponse.result[0]);

    const result = await stockQuoteTool.execute("call-nvda", { symbol: "NVDA" });

    expect(result.details?.assetMix).toEqual({ stocks: 100, bonds: 0, other: 0 });
    expect(yahooFinanceMock.quoteSummary).not.toHaveBeenCalled();
  });

  it("still returns a fund's price when its holdings composition is unavailable (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("/v8/finance/chart/")
        ? new Response(JSON.stringify(bndChartFixture))
        : new Response("unavailable", { status: 503 }),
    ) as typeof fetch;
    yahooFinanceMock.quoteSummary.mockRejectedValue(new Error("quoteSummary down"));

    const result = await withInstantTimers(() =>
      stockQuoteTool.execute("call-bnd", { symbol: "BND" }),
    );

    expect(result.details?.price).toBe(70.88);
    expect(result.details).not.toHaveProperty("assetMix");
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.not.stringContaining("Asset mix"),
    });
  });

  it("counts a fund whose composition holds no stocks or bonds as all other (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(gldChartFixture)));
    yahooFinanceMock.quoteSummary.mockResolvedValue(gldTopHoldingsFixture);

    const result = await stockQuoteTool.execute("call-gld", { symbol: "GLD" });

    expect(result.details?.assetMix).toEqual({ stocks: 0, bonds: 0, other: 100 });
  });

  it("asks once for a fund that reports no holdings composition (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes("/v8/finance/chart/")
        ? new Response(JSON.stringify(gldChartFixture))
        : new Response(JSON.stringify({ quoteSummary: { result: [{}], error: null } })),
    ) as typeof fetch;
    yahooFinanceMock.quoteSummary.mockResolvedValue({});

    const first = await stockQuoteTool.execute("call-gld-1", { symbol: "GLD" });
    const second = await stockQuoteTool.execute("call-gld-2", { symbol: "GLD" });

    expect(first.details?.price).toBe(344.61);
    expect(first.details).not.toHaveProperty("assetMix");
    expect(second.details).not.toHaveProperty("assetMix");
    expect(yahooFinanceMock.quoteSummary).toHaveBeenCalledTimes(1);
  });

  it("still quotes stocks after funds' holdings compositions fail (#374)", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.includes("/v8/finance/chart/GLD")) {
        return new Response(JSON.stringify(gldChartFixture));
      }
      if (href.includes("/v8/finance/chart/BND")) {
        return new Response(JSON.stringify(bndChartFixture));
      }
      if (href.includes("/v8/finance/chart/AAPL"))
        return new Response(JSON.stringify(quoteFixture));
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    yahooFinanceMock.quoteSummary.mockRejectedValue(new Error("quoteSummary down"));

    const aapl = await runWithProviderTracker(new ProviderTracker(), async () => {
      await stockQuoteTool.execute("call-gld", { symbol: "GLD" });
      await stockQuoteTool.execute("call-bnd", { symbol: "BND" });
      return stockQuoteTool.execute("call-aapl", { symbol: "AAPL" });
    });

    expect(aapl.details?.price).toBe(178.72);
  });

  it("labels a London quote in pounds, not dollars, with Yahoo's GBP market cap", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(vodChartFixture)));
    yahooFinanceMock.quote.mockResolvedValue(vodV7QuoteFixture.quoteResponse.result[0]);

    const result = await stockQuoteTool.execute("call-vod", { symbol: "VOD.L" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(result.details?.currency).toBe("GBP");
    expect(result.details?.marketCap).toBe(25024329728);
    expect(text.text).not.toContain("$");
    expect(text.text).toContain("VOD.L: GBP 1.08 (-0.41%)");
    expect(text.text).toContain("Market Cap: GBP 25.02B");
    expect(text.text).toContain("52W Range: GBP 0.9326 - GBP 1.32");
  });

  it("labels a London quote by London's session, not New York's (#409)", async () => {
    // 2026-12-08 14:00 ET: New York is open, London closed at 16:30 GMT.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T19:00:00.000Z"));
    rateLimiter.configure("yahoo", 1000, 1000);
    const chart = structuredClone(vodChartFixture);
    chart.chart.result[0].meta.regularMarketTime = Date.parse("2026-12-08T16:30:00.000Z") / 1000;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(chart)));
    yahooFinanceMock.quote.mockResolvedValue({
      ...vodV7QuoteFixture.quoteResponse.result[0],
      marketState: "CLOSED",
    });

    const result = await stockQuoteTool.execute("call-vod-session", { symbol: "VOD.L" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(text.text).toContain("As of 2026-12-08 11:30 ET (market closed).");
    expect(text.text).not.toContain("market open");
  });

  it("says the currency is unreported instead of assuming dollars", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    const response = structuredClone(quoteFixture) as { chart: { result: { meta: object }[] } };
    delete (response.chart.result[0].meta as { currency?: string }).currency;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));

    const result = await stockQuoteTool.execute("call-no-currency", { symbol: "AAPL" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(text.text).not.toContain("$");
    expect(text.text).toContain("AAPL: 178.72 (+2.07%)");
    expect(text.text).toContain("Currency: not reported by Yahoo Finance");
  });

  it("says the market cap is unavailable from Yahoo Finance when Yahoo omits it", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(nvdaChartFixture)));
    yahooFinanceMock.quote.mockRejectedValue(new Error("crumb rejected"));

    const result = await stockQuoteTool.execute("call-nvda-no-cap", { symbol: "NVDA" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(text.text).toContain("Market Cap: unavailable from Yahoo Finance");
    expect(text.text).not.toContain("N/A");
  });

  it("discloses weekend-stale provider dates", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(weekendStaleQuoteFixture),
    });

    const result = await stockQuoteTool.execute("call-weekend-stale", { symbol: "WEEKEND" });
    const text = (result.content[0] as any).text;

    expect(text).toMatch(/Last available price as of 2024-03-22/i);
    expect(text).toContain("This is not a live quote.");
  });

  it("uses the shared stale-cache wording for a stale quote", async () => {
    const staleQuote: StockQuote = {
      symbol: "AAPL",
      price: 171.25,
      change: 1.5,
      changePercent: 0.88,
      open: 170,
      high: 172,
      low: 169,
      previousClose: 169.75,
      volume: 123_456,
      marketCap: 2_700_000_000_000,
      pe: null,
      week52High: 199,
      week52Low: 140,
      timestamp: Date.now(),
      currency: "USD",
    };
    cache.set("yahoo:quote:AAPL", staleQuote, -1);
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("network down"));

    vi.useFakeTimers();
    const quote = stockQuoteTool.execute("call-stale-cache", { symbol: "AAPL" });
    await vi.runAllTimersAsync();
    const result = await quote;
    const text = (result.content[0] as any).text;

    expect(text).toContain("Using cached data from");
    expect(result.details.freshness.cacheStatus).toBe("stale");
  });

  it("surfaces invalid sparse quote responses as unavailable without zero-filled details", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(invalidQuoteFixture),
    });

    const result = await stockQuoteTool.execute("call-4", { symbol: "XXFAKEXX" });

    expect(result.content[0].type).toBe("text");
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");
    expect(text.text).toContain("Stock quote unavailable for XXFAKEXX");
    expect(text.text).toContain("Invalid symbol XXFAKEXX for yahoo");
    expect(result.details).toBeNull();
  });

  it("falls back to the configured Alpha Vantage quote when Yahoo is unavailable", async () => {
    process.env.ALPHA_VANTAGE_API_KEY = "test-av-key";
    resetConfigCache();
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("alphavantage", 1000, 1000);
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).includes("alphavantage.co")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(globalQuoteFixture) });
      }
      return Promise.reject(new Error("yahoo down"));
    });

    vi.useFakeTimers();
    const quote = stockQuoteTool.execute("call-av-fallback", { symbol: "AAPL" });
    await vi.runAllTimersAsync();
    const result = await quote;

    // The Alpha Vantage fixture is the only available price, so a successful
    // quote proves Yahoo was skipped in favour of the configured fallback.
    expect(result.details?.symbol).toBe("AAPL");
    expect(result.details?.price).toBe(186.35);
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("Market Cap: unavailable from Alpha Vantage"),
    });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");
    expect(text.text).not.toContain("$");
    expect(text.text).toContain("Currency: not reported by Alpha Vantage");
    const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((u: string) => u.includes("query1.finance.yahoo.com"))).toBe(true);
    expect(urls.some((u: string) => u.includes("alphavantage.co"))).toBe(true);
  });

  // Monday 2026-07-06 11:00 ET: the market is open at fetch time.
  const MARKET_OPEN_NOW = new Date("2026-07-06T15:00:00.000Z");
  const UNKNOWN_PRICE_TIME =
    "Price time unknown: the provider reported no market time, so this may not be a live price.";

  it("says the price time is unknown when Yahoo omits regularMarketTime", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(MARKET_OPEN_NOW);
    rateLimiter.configure("yahoo", 1000, 1000);
    const response = structuredClone(quoteFixture) as { chart: { result: { meta: object }[] } };
    delete (response.chart.result[0].meta as { regularMarketTime?: number }).regularMarketTime;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));

    const result = await stockQuoteTool.execute("call-no-market-time", { symbol: "AAPL" });
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(result.details?.price).toBe(178.72);
    expect(result.details?.freshness.marketTime).toBe("unknown");
    expect(text.text.split("\n").at(-1)).toBe(UNKNOWN_PRICE_TIME);
    expect(text.text).not.toContain("market open");
    expect(text.text).not.toContain("As of");
    expect(text.text).not.toContain("11:00");
  });

  it("says the price time is unknown when the Alpha Vantage fallback omits its trading day", async () => {
    // Freeze the clock before configuring the rate limiters so their buckets start full.
    vi.useFakeTimers();
    vi.setSystemTime(MARKET_OPEN_NOW);
    process.env.ALPHA_VANTAGE_API_KEY = "test-av-key";
    resetConfigCache();
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("alphavantage", 1000, 1000);
    const response = structuredClone(globalQuoteFixture) as {
      "Global Quote": Record<string, string>;
    };
    delete response["Global Quote"]["07. latest trading day"];
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (String(url).includes("alphavantage.co")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(response) });
      }
      return Promise.reject(new Error("yahoo down"));
    });

    const quote = stockQuoteTool.execute("call-av-no-market-time", { symbol: "AAPL" });
    await vi.runAllTimersAsync();
    const result = await quote;
    const text = result.content[0];
    if (text.type !== "text") throw new Error("expected text content");

    expect(result.details?.price).toBe(186.35);
    expect(result.details?.freshness.marketTime).toBe("unknown");
    expect(text.text.split("\n").at(-1)).toBe(UNKNOWN_PRICE_TIME);
    expect(text.text).not.toContain("market open");
    expect(text.text).not.toContain("As of");
  });

  it("formats a falling Yahoo quote with a negative percentage", async () => {
    const response = structuredClone(quoteFixture);
    response.chart.result[0].meta.previousClose = 180;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(response),
    });

    const result = await stockQuoteTool.execute("call-falling", { symbol: "AAPL" });

    expect(result.details?.change).toBeCloseTo(-1.28);
    expect(result.details?.changePercent).toBeCloseTo(-0.711111);
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("AAPL: $178.72 (-0.71%)"),
    });
  });

  it.each([false, true])(
    "rejects invalid Yahoo source prices with Alpha Vantage configured: %s",
    async (configured) => {
      process.env.ALPHA_VANTAGE_API_KEY = configured ? "test-av-key" : "";
      resetConfigCache();
      rateLimiter.configure("yahoo", 1000, 1000);
      rateLimiter.configure("alphavantage", 1000, 1000);
      const response = structuredClone(quoteFixture);
      response.chart.result[0].meta.regularMarketPrice = -178.72;
      globalThis.fetch = vi.fn().mockImplementation((url: string) =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve(
              String(url).includes("alphavantage.co") ? globalQuoteFixture : response,
            ),
        }),
      );

      const result = await stockQuoteTool.execute("call-invalid-price", { symbol: "AAPL" });

      if (configured) {
        expect(result.details?.price).toBe(186.35);
        expect(result.details?.symbol).toBe("AAPL");
      } else {
        expect(result.details).toBeNull();
        expect(result.content[0]).toEqual({
          type: "text",
          text: expect.stringContaining("Stock quote unavailable for AAPL"),
        });
      }
      const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
      expect(urls.some((url) => url.includes("alphavantage.co"))).toBe(configured);
    },
  );

  describe("in one run with the default two-failure Yahoo circuit", () => {
    const inconsistentFixture = structuredClone(quoteFixture);
    inconsistentFixture.chart.result[0]!.meta.regularMarketDayHigh = 170;
    inconsistentFixture.chart.result[0]!.indicators.quote[0]!.high = [170];

    function routeChart(responses: Record<string, () => Response>) {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        const symbol = decodeURIComponent(String(url).split("/chart/")[1]!.split("?")[0]!);
        return responses[symbol]!();
      }) as typeof fetch;
    }

    async function quoteText(symbol: string): Promise<string> {
      const result = await stockQuoteTool.execute(`call-${symbol}`, { symbol });
      const text = result.content[0];
      if (text.type !== "text") throw new Error("expected text content");
      return text.text;
    }

    beforeEach(() => {
      rateLimiter.configure("yahoo", 1000, 1000);
      yahooFinanceMock.quote.mockResolvedValue(null);
    });

    it("keeps quoting after two symbols fail data validation", async () => {
      routeChart({
        BADA: () => new Response(JSON.stringify(inconsistentFixture)),
        BADB: () => new Response(JSON.stringify(inconsistentFixture)),
        AAPL: () => new Response(JSON.stringify(quoteFixture)),
      });

      await runWithProviderTracker(new ProviderTracker(), async () => {
        const rejected = [await quoteText("BADA"), await quoteText("BADB")];
        expect(await quoteText("AAPL")).toContain("AAPL: $178.72");
        for (const text of rejected) expect(text).toContain("data unavailable or inconsistent");
      });
    });

    it("keeps quoting after two delisted symbols (#412)", async () => {
      const delisted = () =>
        new Response(JSON.stringify(delistedChartFixture), {
          status: 404,
          statusText: "Not Found",
        });
      routeChart({
        TWTR: delisted,
        FRC: delisted,
        AAPL: () => new Response(JSON.stringify(quoteFixture)),
      });

      await runWithProviderTracker(new ProviderTracker(), async () => {
        const rejected = [await quoteText("TWTR"), await quoteText("FRC")];
        expect(await quoteText("AAPL")).toContain("AAPL: $178.72");
        for (const text of rejected) expect(text).toContain("symbol may be delisted");
      });
    });

    it("still opens the circuit after two HTTP failures", async () => {
      routeChart({
        DOWNA: () => new Response("forbidden", { status: 403 }),
        DOWNB: () => new Response("forbidden", { status: 403 }),
        AAPL: () => new Response(JSON.stringify(quoteFixture)),
      });

      await runWithProviderTracker(new ProviderTracker(), async () => {
        await quoteText("DOWNA");
        await quoteText("DOWNB");
        expect(await quoteText("AAPL")).toContain("circuit-open");
      });
    });
  });
});
