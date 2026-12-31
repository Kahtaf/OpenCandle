import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { HttpError } from "../../../src/infra/http-client.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { InvalidSymbolError, SymbolDataError } from "../../../src/providers/errors.js";
import {
  getHistory,
  getHistorySeries,
  getQuote,
  getYahooFinancials,
} from "../../../src/providers/yahoo-finance.js";
import type { StockQuote } from "../../../src/types/market.js";
import historyFixture from "../../fixtures/yahoo/AAPL-history.json";
import postMarketQuoteFixture from "../../fixtures/yahoo/AAPL-post-market-quote.json";
import quoteFixture from "../../fixtures/yahoo/AAPL-quote.json";
import bhpHistoryFixture from "../../fixtures/yahoo/BHP.AX-history.json";
import bilQuoteFixture from "../../fixtures/yahoo/BIL-quote.json";
import brkaQuoteFixture from "../../fixtures/yahoo/BRK-A-quote.json";
import btcAboveHighFixture from "../../fixtures/yahoo/BTC-USD-price-above-high.json";
import goldFixture from "../../fixtures/yahoo/GC-F-closed.json";
import naspersFixture from "../../fixtures/yahoo/NPN.JO-open-below-low.json";
import nvdaChartFixture from "../../fixtures/yahoo/NVDA-quote.json";
import nvdaV7QuoteFixture from "../../fixtures/yahoo/NVDA-v7-quote.json";
import sgovQuoteFixture from "../../fixtures/yahoo/SGOV-quote.json";
import silverFixture from "../../fixtures/yahoo/SI-F-quote.json";
import tanhHaltedFixture from "../../fixtures/yahoo/TANH-halted.json";
import tanhHaltedHistoryFixture from "../../fixtures/yahoo/TANH-halted-history.json";
import tsmTimeseriesFixture from "../../fixtures/yahoo/TSM-fundamentals-timeseries.json";
import delistedChartFixture from "../../fixtures/yahoo/TWTR-delisted-chart.json";
import vixHoliday5dFixture from "../../fixtures/yahoo/VIX-holiday-5d.json";
import vixFixture from "../../fixtures/yahoo/VIX-zero-open.json";
import vodChartFixture from "../../fixtures/yahoo/VOD.L-quote.json";
import weekendStaleQuoteFixture from "../../fixtures/yahoo/weekend-stale-quote.json";
import invalidQuoteFixture from "../../fixtures/yahoo/XXFAKEXX-quote.json";
import intradayHistoryFixture from "../../fixtures/yahoo-finance/chart-1d-5m.json";

const yahooFinanceMock = vi.hoisted(() => ({
  fundamentalsTimeSeries: vi.fn(),
  quote: vi.fn(),
}));

vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return {
      fundamentalsTimeSeries: yahooFinanceMock.fundamentalsTimeSeries,
      quote: yahooFinanceMock.quote,
    };
  }),
}));

const serve = (body: unknown) => vi.fn(async () => Response.json(body));

describe("yahoo-finance provider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    yahooFinanceMock.fundamentalsTimeSeries.mockReset();
    yahooFinanceMock.quote.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("getQuote", () => {
    it.each(["GBp", "GBX", "GBP"])(
      "preserves %s units and scales price fields together",
      async (currency) => {
        const fixture = structuredClone(quoteFixture);
        fixture.chart.result[0]!.meta.currency = currency;
        globalThis.fetch = serve(fixture);
        yahooFinanceMock.quote.mockResolvedValue({ marketCap: 2780000000000 });
        const result = await getQuote("UK.L");
        const scale = currency === "GBP" ? 1 : 0.01;
        expect(result).toMatchObject({ currency: "GBP", rawCurrency: currency });
        expect(result.price).toBeCloseTo(178.72 * scale);
        expect(result.previousClose).toBeCloseTo(175.1 * scale);
        expect(result.open).toBeCloseTo(176.15 * scale);
        expect(result.high).toBeCloseTo(179.5 * scale);
        expect(result.low).toBeCloseTo(175.82 * scale);
        expect(result.week52High).toBeCloseTo(199.62 * scale);
        expect(result.change).toBeCloseTo((178.72 - 175.1) * scale);
        expect(result.volume).toBe(55123456);
        expect(result.marketCap).toBe(2780000000000);
      },
    );

    it.each([
      ["NVDA.BA", { exchange: "BUE", currency: "ARS", shortName: "NVIDIA CORP CEDEAR" }],
      ["NVDA.TO", { exchange: "TOR", currency: "CAD", shortName: "NVIDIA CDR (CAD HEDGED)" }],
    ])("leaves out the miscounted market cap of the receipt %s", async (symbol, listing) => {
      globalThis.fetch = serve(nvdaChartFixture);
      const receipt = { ...listing, financialCurrency: "USD", marketCap: 238_994_800_000_000 };
      yahooFinanceMock.quote.mockResolvedValue(receipt);

      const quote = await getQuote(symbol);

      expect(quote.price).toBe(130.87);
      expect(quote.marketCap).toBe(0); // "unavailable" in the quote tool
    });

    it("takes market cap from the Yahoo quote because the chart response omits it", async () => {
      expect(nvdaChartFixture.chart.result[0]!.meta).not.toHaveProperty("marketCap");
      globalThis.fetch = serve(nvdaChartFixture);
      yahooFinanceMock.quote.mockResolvedValue(nvdaV7QuoteFixture.quoteResponse.result[0]);

      const quote = await getQuote("NVDA");

      expect(quote.price).toBe(130.87);
      expect(quote.marketCap).toBe(3160117608448);
    });

    it("leaves market cap unavailable when the Yahoo quote lookup fails", async () => {
      globalThis.fetch = serve(nvdaChartFixture);
      yahooFinanceMock.quote.mockRejectedValue(new Error("crumb rejected"));

      const quote = await getQuote("NVDA");

      expect(quote.price).toBe(130.87);
      expect(quote.marketCap).toBe(0);
    });

    it.each([
      ["ZAc", "ZAR"],
      ["ILA", "ILS"],
    ])("scales %s minor-unit quotes to %s", async (raw, currency) => {
      const fixture = structuredClone(quoteFixture);
      fixture.chart.result[0]!.meta.currency = raw;
      globalThis.fetch = serve(fixture);
      yahooFinanceMock.quote.mockResolvedValue({});
      const quote = await getQuote("ZA");
      expect(quote).toMatchObject({ currency, rawCurrency: raw });
      expect(quote.price).toBeCloseTo(1.7872);
      expect(quote.change).toBeCloseTo((178.72 - 175.1) / 100);
    });

    it("rejects history in unsupported subunits as this symbol's data", async () => {
      const fixture = structuredClone(historyFixture);
      fixture.chart.result[0]!.meta.currency = "XYc";
      globalThis.fetch = serve(fixture);
      await expect(getHistory("ZA")).rejects.toBeInstanceOf(SymbolDataError);
    });

    it("keeps history in the same pound units as normalized quotes", async () => {
      const fixture = structuredClone(historyFixture);
      fixture.chart.result[0]!.meta.currency = "GBp";
      globalThis.fetch = serve(fixture);
      const bars = await getHistory("UK.L");
      const raw = fixture.chart.result[0]!.indicators.quote[0]!;
      expect(bars[0]!.close).toBeCloseTo(raw.close[0]! / 100);
      expect(bars[0]!.open).toBeCloseTo(raw.open[0]! / 100);
      expect(bars[0]!.volume).toBe(raw.volume[0]);
    });
    it("rejects unsupported subunits rather than labeling them as major units", async () => {
      const fixture = structuredClone(quoteFixture);
      fixture.chart.result[0]!.meta.currency = "XYc";
      globalThis.fetch = serve(fixture);
      await expect(getQuote("ZA")).rejects.toBeInstanceOf(SymbolDataError);
    });

    // Live 2026-12-08 responses: the candle arrays carry 100.49 as 100.48999786376953,
    // the session closed at its high, and meta has no regularMarketOpen.
    it.each([
      ["SGOV", sgovQuoteFixture, { price: 100.49, open: 100.49, high: 100.49, low: 100.48 }],
      ["BIL", bilQuoteFixture, { price: 91.46, open: 91.46, high: 91.46, low: 91.45 }],
    ])("accepts the %s session that closed at its high", async (symbol, fixture, expected) => {
      globalThis.fetch = serve(fixture);
      yahooFinanceMock.quote.mockResolvedValue(null);

      const quote = await getQuote(symbol);

      expect(quote).toMatchObject(expected);
    });

    // Above 131072 a float32 step exceeds a cent: 865238.45 and 865238.44 share one float32,
    // and real responses omit meta.regularMarketOpen, so the candle is the only source.
    it("accepts a high-priced session that closed at its float32 high (#412)", async () => {
      const fixture = structuredClone(brkaQuoteFixture);
      const result = fixture.chart.result[0]!;
      result.meta.regularMarketPrice = 865238.45;
      delete (result.meta as { regularMarketDayHigh?: number }).regularMarketDayHigh;
      result.indicators.quote[0]!.high = [Math.fround(865238.45)];
      globalThis.fetch = serve(fixture);
      yahooFinanceMock.quote.mockResolvedValue(null);

      const quote = await getQuote("BRK-A");

      expect(quote.price).toBe(865238.45);
      expect(quote.high).toBe(865238.45);
      expect(quote.low).toBe(854974.9);
    });

    // Live 2026-12-26 responses. Yahoo's day range can lag the last trade (BTC),
    // omit the open (VIX), exclude the open (NPN.JO) or sit beside another contract's candle (SI=F).
    it.each([
      [
        "BTC-USD",
        btcAboveHighFixture,
        { price: 50025.89, open: 49857.883, high: NaN, low: 49705.94 },
      ],
      ["NPN.JO", naspersFixture, { price: 735.51, open: 720.01, high: 743.92, low: 720.01 }],
      ["SI=F", silverFixture, { price: 42.753, open: NaN, high: 43.065, low: 41.85 }],
    ])(
      "keeps the %s price and drops only the day figures that disagree with it",
      async (symbol, fixture, expected) => {
        globalThis.fetch = serve(fixture);
        yahooFinanceMock.quote.mockResolvedValue(null);

        const quote = await getQuote(symbol);

        for (const [field, value] of Object.entries(expected)) {
          const actual = quote[field as keyof typeof expected];
          if (Number.isNaN(value)) expect(actual, field).toBeNaN();
          else expect(actual, field).toBeCloseTo(value, 2);
        }
      },
    );

    it("rejects a price far outside the day range in both the candle and meta", async () => {
      const fixture = structuredClone(quoteFixture);
      fixture.chart.result[0]!.meta.regularMarketDayHigh = 170;
      fixture.chart.result[0]!.indicators.quote[0]!.high = [170];
      globalThis.fetch = serve(fixture);

      await expect(getQuote("AAPL")).rejects.toBeInstanceOf(SymbolDataError);
    });

    it("rejects a response with no price", async () => {
      const fixture = structuredClone(quoteFixture);
      delete (fixture.chart.result[0]!.meta as { regularMarketPrice?: number }).regularMarketPrice;
      globalThis.fetch = serve(fixture);

      await expect(getQuote("AAPL")).rejects.toBeInstanceOf(SymbolDataError);
    });

    // While a future is closed, chartPreviousClose repeats the last price (3646.70).
    it("takes a closed future's change from Yahoo's own day change", async () => {
      globalThis.fetch = serve(goldFixture);
      yahooFinanceMock.quote.mockResolvedValue(null);

      const quote = await getQuote("GC=F");

      expect(quote.previousClose).toBeCloseTo(3618.6, 6);
      expect(quote.change).toBeCloseTo(28.1, 6);
      expect(quote.changePercent).toBeCloseTo(0.777, 3);
    });

    // On a holiday Yahoo opens an empty session for ^VIX: its last close (24 December)
    // stands in for the previous close, the high and the low, over an unchanged day.
    it("reads the last real session when Yahoo reports an empty holiday one", async () => {
      globalThis.fetch = vi.fn(async (url) =>
        Response.json(String(url).includes("range=1d") ? vixFixture : vixHoliday5dFixture),
      );
      yahooFinanceMock.quote.mockResolvedValue(null);

      const quote = await getQuote("^VIX");

      expect(quote.price).toBe(14.82);
      expect(quote.previousClose).toBe(15.68);
      expect(quote.changePercent).toBeCloseTo(-5.48, 2);
      expect(quote).toMatchObject({ open: 15.68, high: 15.69, low: 14.69 });
    });

    // Live 2026-12-31: halted since 18 December, when it fell from 40.01 to 32.64. Yahoo
    // repeats 32.64 as the previous close but keeps that session's volume.
    it("shows a halted stock's last traded move, not a flat day", async () => {
      const urls: string[] = [];
      globalThis.fetch = vi.fn(async (url) => {
        urls.push(String(url));
        return Response.json(
          String(url).includes("range=1d") ? tanhHaltedFixture : tanhHaltedHistoryFixture,
        );
      });
      yahooFinanceMock.quote.mockResolvedValue(null);

      const quote = await getQuote("TANH");

      expect(quote.price).toBe(32.64);
      expect(quote.previousClose).toBeCloseTo(40.01, 2);
      expect(quote.changePercent).toBeCloseTo(-18.42, 2);
      // A window counted back from today would hold no traded day after a long halt.
      const lastTrade = tanhHaltedFixture.chart.result[0]!.meta.regularMarketTime;
      const history = new URL(urls.find((url) => url.includes("period1="))!);
      expect(Number(history.searchParams.get("period1"))).toBeLessThan(lastTrade - 14 * 86_400);
      expect(Number(history.searchParams.get("period2"))).toBeGreaterThan(lastTrade);
    });

    it("keeps an unchanged live session flat without a second chart request", async () => {
      const fixture = structuredClone(tanhHaltedFixture);
      const { meta } = fixture.chart.result[0]!;
      meta.regularMarketTime = meta.currentTradingPeriod.regular.start + 60;
      globalThis.fetch = serve(fixture);
      yahooFinanceMock.quote.mockResolvedValue(null);

      expect((await getQuote("TANH")).changePercent).toBe(0);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("refuses an empty session whose last real one cannot be read", async () => {
      globalThis.fetch = vi.fn(async (url) =>
        String(url).includes("range=1d")
          ? Response.json(vixFixture)
          : new Response("", { status: 404 }),
      );

      await expect(getQuote("^VIX")).rejects.toThrow();
    });

    it("returns a StockQuote for a valid symbol", async () => {
      globalThis.fetch = serve(quoteFixture);

      const quote = await getQuote("AAPL");
      expect(quote.symbol).toBe("AAPL");
      expect(quote.name).toBe("Apple Inc.");
      expect(quote.price).toBe(178.72);
      expect(quote.open).toBe(176.15);
      expect(quote.high).toBe(179.5);
      expect(quote.low).toBe(175.82);
      expect(quote.volume).toBe(55123456);
      expect(quote.week52High).toBe(199.62);
      expect(quote.week52Low).toBe(143.9);
      expect(quote.change).toBeCloseTo(3.62, 2);
      expect(quote.changePercent).toBeCloseTo(2.07, 2);
    });

    it("maps Yahoo regularMarketTime to provider asOf without changing fetch timestamp", async () => {
      globalThis.fetch = serve(weekendStaleQuoteFixture);

      const before = Date.now();
      const quote = await getQuote("WEEKEND");
      const after = Date.now();

      expect(quote.asOf).toBe("2024-03-22T20:00:00.000Z");
      expect(quote.timestamp).toBeGreaterThanOrEqual(before);
      expect(quote.timestamp).toBeLessThanOrEqual(after);
    });

    it("carries the listing exchange's timezone and regular session from the chart", async () => {
      globalThis.fetch = serve(vodChartFixture);

      const quote = await getQuote("VOD.L");

      expect(quote.exchangeTimezone).toBe("Europe/London");
      expect(quote.regularSession).toEqual({
        start: "2026-12-08T08:00:00.000Z",
        end: "2026-12-08T16:30:00.000Z",
      });
    });

    it("leaves the exchange session out when the chart does not report one", async () => {
      globalThis.fetch = serve(quoteFixture);

      const quote = await getQuote("AAPL");

      expect(quote.exchangeTimezone).toBeUndefined();
      expect(quote.regularSession).toBeUndefined();
    });

    it("enriches a regular quote with Yahoo post-market data", async () => {
      globalThis.fetch = serve(quoteFixture);
      yahooFinanceMock.quote.mockResolvedValue(postMarketQuoteFixture);

      await expect(getQuote("AAPL")).resolves.toMatchObject({
        marketState: "POST",
        extendedPrice: 83.02,
        extendedChange: -0.53,
        extendedChangePercent: -0.64,
        extendedAsOf: "2026-06-12T20:14:00.000Z",
      });
      expect(yahooFinanceMock.quote).toHaveBeenCalledWith("AAPL");
    });

    it("uses cache on second call", async () => {
      globalThis.fetch = serve(quoteFixture);

      await getQuote("AAPL");
      await getQuote("AAPL");
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("reports a chart.error answer as this symbol's data, not a provider failure", async () => {
      globalThis.fetch = serve({
        chart: {
          result: null,
          error: { code: "Not Found", description: "No data found" },
        },
      });

      const error = getQuote("INVALID");
      await expect(error).rejects.toBeInstanceOf(SymbolDataError);
      await expect(error).rejects.toThrow("No data found");
    });

    // Live 2026-12-10: Yahoo answers a delisted symbol with HTTP 404 and a chart.error body.
    it("reports Yahoo's 404 chart.error for a delisted symbol as this symbol's data (#412)", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(delistedChartFixture), {
          status: 404,
          statusText: "Not Found",
        }),
      );

      const error = getQuote("TWTR");
      await expect(error).rejects.toBeInstanceOf(SymbolDataError);
      await expect(error).rejects.toThrow(
        "yahoo data unavailable or inconsistent for TWTR: No data found, symbol may be delisted",
      );
    });

    it("keeps a 404 without a chart.error body counting as a provider failure", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
          new Response("<html>gateway</html>", { status: 404, statusText: "Not Found" }),
        );

      const error = getQuote("AAPL");
      await expect(error).rejects.toBeInstanceOf(HttpError);
      await expect(error).rejects.not.toBeInstanceOf(SymbolDataError);
    });

    it("reports an empty chart result as this symbol's data", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ chart: { result: [], error: null } })));

      await expect(getQuote("EMPTY")).rejects.toBeInstanceOf(SymbolDataError);
    });

    it("throws InvalidSymbolError for sparse zero-result quote responses", async () => {
      globalThis.fetch = serve(invalidQuoteFixture);

      await expect(getQuote("XXFAKEXX")).rejects.toMatchObject({
        symbol: "XXFAKEXX",
        provider: "yahoo",
      });
      await expect(getQuote("XXFAKEXX")).rejects.toBeInstanceOf(InvalidSymbolError);
    });

    it("preserves real low-priced quotes when at least one market field is non-zero", async () => {
      globalThis.fetch = serve({
        chart: {
          result: [
            {
              meta: {
                symbol: "PENNY",
                regularMarketPrice: 0.04,
                chartPreviousClose: 0.03,
                regularMarketOpen: 0.03,
                regularMarketDayHigh: 0.05,
                regularMarketDayLow: 0.03,
                regularMarketVolume: 12000,
                fiftyTwoWeekHigh: 0.2,
                fiftyTwoWeekLow: 0.01,
              },
              timestamp: [],
              indicators: { quote: [{ open: [], high: [], low: [], close: [], volume: [] }] },
            },
          ],
          error: null,
        },
      });

      const quote = await getQuote("PENNY");

      expect(quote.price).toBe(0.04);
      expect(quote.volume).toBe(12000);
    });

    it("returns stale cached quote promptly when Yahoo 429 sends a long Retry-After", async () => {
      vi.useFakeTimers();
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
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? "60" : null) },
        text: () => Promise.resolve("rate limited"),
      });

      const quotePromise = getQuote("AAPL");

      await vi.advanceTimersByTimeAsync(999);
      expect(fetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1_000);
      await expect(quotePromise).resolves.toEqual(staleQuote);
      expect(fetch).toHaveBeenCalledTimes(3);
    });
  });

  describe("getHistory", () => {
    it("preserves intraday epoch-second timestamps alongside date strings", async () => {
      globalThis.fetch = serve(intradayHistoryFixture);

      const bars = await getHistory("AAPL", "1d", "5m");
      const timestamps = intradayHistoryFixture.chart.result[0].timestamp;

      expect(bars.map((bar) => bar.timestamp)).toEqual(timestamps);
      expect(new Set(bars.map((bar) => bar.timestamp)).size).toBe(timestamps.length);
      expect(bars.map((bar) => bar.date)).toEqual(
        timestamps.map((timestamp) => new Date(timestamp * 1000).toISOString().split("T")[0]),
      );
      expect(new Set(bars.map((bar) => bar.date))).toEqual(new Set(["2026-07-15"]));
    });

    it("returns OHLCV array for valid symbol", async () => {
      globalThis.fetch = serve(historyFixture);

      const bars = await getHistory("AAPL", "5d", "1d");
      expect(bars).toHaveLength(4);
      expect(bars[0].date).toBeDefined();
      expect(bars[0].open).toBe(171.0);
      expect(bars[0].close).toBe(172.28);
      expect(bars[3].close).toBe(178.72);
    });

    it("dates each bar by the exchange's own calendar, not by its UTC timestamp", async () => {
      // Yahoo stamps a Sydney session at its 10:00 AEDT open: 23:00 UTC the day before.
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json(bhpHistoryFixture));

      const bars = await getHistory("BHP.AX", "5d", "1d");

      expect(bars.map((bar) => bar.date)).toEqual([
        "2026-12-04",
        "2026-12-07",
        "2026-12-08",
        "2026-12-09",
        "2026-12-10",
      ]);
      expect(bars.at(-1)?.timestamp).toBe(1796857200);
    });

    it("reports the listing's exchange session and currency with the bars", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json(bhpHistoryFixture));

      const series = await getHistorySeries("BHP.AX", "5d", "1d");

      expect(series.bars).toHaveLength(5);
      expect(series.currency).toBe("AUD");
      expect(series.venue).toEqual({
        exchangeTimezone: "Australia/Sydney",
        regularSession: { start: "2026-12-09T23:00:00.000Z", end: "2026-12-10T05:12:00.000Z" },
      });
    });

    it("keeps UTC dates and reports an unknown session when Yahoo gives no exchange timezone", async () => {
      const chart = structuredClone(bhpHistoryFixture) as {
        chart: { result: Array<{ meta: Record<string, unknown> }> };
      };
      delete chart.chart.result[0].meta.exchangeTimezoneName;
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json(chart));

      const series = await getHistorySeries("BHP.AX", "5d", "1d");

      expect(series.bars.at(-1)?.date).toBe("2026-12-09");
      expect(series.venue).toEqual({});
    });

    it("serves the venue from cache along with cached bars", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json(bhpHistoryFixture));

      await getHistory("BHP.AX", "5d", "1d");
      const series = await getHistorySeries("BHP.AX", "5d", "1d");

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(series.venue.exchangeTimezone).toBe("Australia/Sydney");
    });

    it("reports Yahoo's 404 chart.error for a delisted symbol as this symbol's data (#412)", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(delistedChartFixture), {
          status: 404,
          statusText: "Not Found",
        }),
      );

      await expect(getHistory("TWTR")).rejects.toBeInstanceOf(SymbolDataError);
    });
  });

  describe("getYahooFinancials", () => {
    const row = { date: "2025-03-31", totalRevenue: 1, freeCashFlow: 1 };

    beforeEach(() => {
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("offline"));
    });

    it("reads the reporting currency from the raw rows when the library quote is unreachable", async () => {
      // The hosted app cannot reach the page yahoo-finance2 takes its crumb from.
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockRejectedValue(new Error("crumb rejected"));
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(tsmTimeseriesFixture)));

      const statements = await getYahooFinancials("tsm");

      expect(statements.map((statement) => statement.currency)).toEqual(["TWD"]);
      expect(String(vi.mocked(globalThis.fetch).mock.calls[0]?.[0])).toContain(
        "/timeseries/TSM?symbol=TSM&type=annualTotalRevenue",
      );
    });

    it("states no currency when the raw rows disagree on it", async () => {
      const mixed = JSON.stringify(tsmTimeseriesFixture).replace('"TWD"', '"USD"');
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockRejectedValue(new Error("crumb rejected"));
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(mixed));

      const [statement] = await getYahooFinancials("TSM");

      expect(statement.currency).toBeNull();
    });

    it("carries the interest, tax and investment figures and where interest was booked", async () => {
      const shell = {
        ...row,
        cashAndCashEquivalents: 30,
        cashCashEquivalentsAndShortTermInvestments: 34,
        availableForSaleSecurities: 6,
        heldToMaturitySecurities: 1,
        interestExpense: 5,
        interestIncome: 2,
        pretaxIncome: 30,
        taxProvision: 12,
        interestPaidCFF: -4,
        interestReceivedCFI: 2,
      };
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([
        shell,
        { ...row, date: "2024-03-31" },
      ]);
      yahooFinanceMock.quote.mockResolvedValue({ financialCurrency: "USD" });

      const [ifrs, plain] = await getYahooFinancials("SHEL");

      expect(ifrs).toMatchObject({
        shortTermInvestments: 4,
        longTermDebtSecurities: 7,
        interestExpense: 5,
        interestIncome: 2,
        pretaxIncome: 30,
        taxProvision: 12,
        interestPaidInFinancing: true,
        interestReceivedInInvesting: true,
      });
      expect(plain.interestPaidInFinancing).toBeUndefined();
      expect(plain.shortTermInvestments).toBeUndefined();
    });

    it("stamps each statement with the quote's financialCurrency", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockResolvedValue({ currency: "GBp", financialCurrency: "EUR" });

      const statements = await getYahooFinancials("vod.l");

      expect(statements.map((statement) => statement.currency)).toEqual(["EUR"]);
    });

    it("leaves the reporting currency unknown when the quote lookup fails", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockRejectedValue(new Error("crumb rejected"));

      const statements = await getYahooFinancials("vod.l");

      expect(statements.map((statement) => statement.currency)).toEqual([null]);
    });

    it("retries the reporting currency on the next call instead of caching a failed lookup", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockRejectedValueOnce(new Error("crumb rejected"));
      yahooFinanceMock.quote.mockResolvedValueOnce({ financialCurrency: "EUR" });

      expect((await getYahooFinancials("vod.l")).map((s) => s.currency)).toEqual([null]);
      expect((await getYahooFinancials("vod.l")).map((s) => s.currency)).toEqual(["EUR"]);
    });

    it("caches statements whose quote states no reporting currency", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([row]);
      yahooFinanceMock.quote.mockResolvedValue({ currency: "USD" });

      await getYahooFinancials("vod.l");
      await getYahooFinancials("vod.l");

      expect(yahooFinanceMock.fundamentalsTimeSeries).toHaveBeenCalledTimes(1);
    });

    it("accepts epoch-second dates from raw Yahoo fundamentals rows", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([
        {
          date: Date.UTC(2024, 5, 30) / 1000,
          totalRevenue: 391_035_000_000,
          grossProfit: 180_683_000_000,
          operatingIncome: 123_216_000_000,
          netIncome: 93_736_000_000,
          freeCashFlow: 108_807_000_000,
          ordinarySharesNumber: 15_343_783_000,
        },
      ]);

      const statements = await getYahooFinancials("aapl");

      expect(statements).toMatchObject([
        {
          fiscalDate: "2024-06-30",
          revenue: 391_035_000_000,
          grossProfit: 180_683_000_000,
          operatingIncome: 123_216_000_000,
          netIncome: 93_736_000_000,
          freeCashFlow: 108_807_000_000,
          sharesOutstanding: 15_343_783_000,
        },
      ]);
    });

    it("maps the yahoo-finance2 fundamentals row fields", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([
        {
          date: "2025-09-27",
          totalRevenue: 416_161_000_000,
          grossProfit: 195_061_000_000,
          operatingIncome: 133_050_000_000,
          netIncome: 112_010_000_000,
          dilutedEPS: 7.46,
          totalAssets: 359_241_000_000,
          totalLiabilitiesNetMinorityInterest: 285_508_000_000,
          stockholdersEquity: 73_733_000_000,
          operatingCashFlow: 122_333_000_000,
          freeCashFlow: 108_807_000_000,
          totalDebt: 98_186_000_000,
          cashAndCashEquivalents: 29_943_000_000,
          ordinarySharesNumber: 14_948_000_000,
        },
      ]);

      const statements = await getYahooFinancials("aapl");

      expect(statements).toMatchObject([
        {
          fiscalDate: "2025-09-27",
          revenue: 416_161_000_000,
          grossProfit: 195_061_000_000,
          operatingIncome: 133_050_000_000,
          netIncome: 112_010_000_000,
          eps: 7.46,
          totalAssets: 359_241_000_000,
          totalLiabilities: 285_508_000_000,
          totalEquity: 73_733_000_000,
          operatingCashFlow: 122_333_000_000,
          freeCashFlow: 108_807_000_000,
          totalDebt: 98_186_000_000,
          cashAndEquivalents: 29_943_000_000,
          sharesOutstanding: 14_948_000_000,
        },
      ]);
    });

    it("does not derive free cash flow when Yahoo omits capex", async () => {
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValue([
        {
          date: "2025-09-27",
          operatingCashFlow: 122_333_000_000,
        },
      ]);

      const statements = await getYahooFinancials("aapl");

      expect(statements[0]).toMatchObject({
        fiscalDate: "2025-09-27",
        operatingCashFlow: 122_333_000_000,
        freeCashFlow: null,
        revenue: null,
        netIncome: null,
        eps: null,
        totalAssets: null,
      });
    });

    it("returns stale cached statements when Yahoo financials refresh fails", async () => {
      const cachedAt = new Date(Date.now() - 2 * 86_400_000);
      vi.useFakeTimers();
      vi.setSystemTime(cachedAt);
      rateLimiter.configure("yahoo", 1000, 1000);
      yahooFinanceMock.fundamentalsTimeSeries.mockResolvedValueOnce([
        {
          date: "2025-09-27",
          totalRevenue: 416_161_000_000,
          operatingCashFlow: 122_333_000_000,
          freeCashFlow: 108_807_000_000,
        },
      ]);

      const fresh = await getYahooFinancials("aapl");
      vi.useRealTimers();
      yahooFinanceMock.fundamentalsTimeSeries.mockRejectedValueOnce(new Error("Yahoo unavailable"));

      await expect(getYahooFinancials("aapl")).resolves.toEqual(fresh);
    });
  });
});
