import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { dailyReportTool } from "../../../src/tools/portfolio/daily-report.js";
import { portfolioTrackerTool } from "../../../src/tools/portfolio/tracker.js";
import { watchlistTool } from "../../../src/tools/portfolio/watchlist.js";
import tradingViewScanFixture from "../../fixtures/tradingview/bare-quotes.json";
import aaplChartFixture from "../../fixtures/yahoo/AAPL-quote.json";
import vodChartFixture from "../../fixtures/yahoo/VOD.L-quote.json";
import { serveMarketFixtures } from "../../support/market-fetch.js";

// Every quote here comes from the real Yahoo and TradingView providers decoding fixture HTTP
// responses, so the currency each tool prints is the one the provider actually reported.
describe("quote prices print in the quote's own currency", () => {
  const originalEnv = process.env.OPENCANDLE_HOME;
  const originalFetch = globalThis.fetch;
  let openCandleHome: string;

  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("tradingview", 1000, 1000);
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-quote-currency-test-"));
    process.env.OPENCANDLE_HOME = openCandleHome;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEnv == null) {
      delete process.env.OPENCANDLE_HOME;
    } else {
      process.env.OPENCANDLE_HOME = originalEnv;
    }
    rmSync(openCandleHome, { recursive: true, force: true });
    cache.clear();
  });

  it("portfolio shows a sub-cent average cost and price instead of zero", async () => {
    const shibChart = structuredClone(aaplChartFixture);
    Object.assign(shibChart.chart.result[0].meta, {
      symbol: "SHIB-USD",
      instrumentType: "CRYPTOCURRENCY",
      regularMarketPrice: 0.00002468,
      regularMarketTime: Math.floor(Date.now() / 1000),
      previousClose: 0.000024,
      regularMarketOpen: 0.000024,
      regularMarketDayHigh: 0.000025,
      regularMarketDayLow: 0.000023,
      fiftyTwoWeekHigh: 0.00004,
      fiftyTwoWeekLow: 0.00001,
    });
    serveMarketFixtures({
      yahooCharts: { "SHIB-USD": shibChart },
    });
    const added = await portfolioTrackerTool.execute("test", {
      action: "add",
      symbol: "SHIB-USD",
      shares: 1_000_000,
      avg_cost: 0.00001234,
      currency: "USD",
    });
    expect(added.content[0].text).toContain("at $0.00001234");

    const viewed = await portfolioTrackerTool.execute("test", { action: "view" });

    expect(viewed.content[0].text).toContain("1000000 @ $0.00001234 → $0.00002468");
  });

  it("watchlist labels a Yahoo-priced London listing in pounds, not dollars", async () => {
    serveMarketFixtures({ yahooCharts: { "VOD.L": vodChartFixture } });
    await watchlistTool.execute("test", { action: "add", symbol: "VOD.L" });

    const result = await watchlistTool.execute("test", { action: "check" });

    expect(result.content[0].text).toMatch(/VOD\.L \[item \d+\]: GBP 1\.08 \| Source: Yahoo/);
    expect(result.content[0].text).not.toContain("$1.08");
  });

  it("watchlist labels a TradingView price from the US market in dollars", async () => {
    serveMarketFixtures({
      yahooCharts: { AAPL: aaplChartFixture },
      tradingViewScans: { america: tradingViewScanFixture },
    });
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });

    const result = await watchlistTool.execute("test", { action: "check" });

    expect(result.content[0].text).toMatch(/AAPL \[item \d+\]: \$190\.50 \| Source: TradingView/);
  });

  it("watchlist matches TradingView's US market whatever its letter case", async () => {
    const upperCased = structuredClone(tradingViewScanFixture);
    for (const row of upperCased.symbols) row.f[6] = String(row.f[6]).toUpperCase();
    serveMarketFixtures({
      yahooCharts: { AAPL: aaplChartFixture },
      tradingViewScans: { america: upperCased },
    });
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });

    const result = await watchlistTool.execute("test", { action: "check" });

    expect(result.content[0].text).toMatch(/AAPL \[item \d+\]: \$190\.50 \| Source: TradingView/);
  });

  it("watchlist prints a bare number for a non-US TradingView price, whose currency it does not report", async () => {
    serveMarketFixtures({ tradingViewScans: { global: tradingViewScanFixture } });
    // Yahoo cannot resolve an exchange-qualified symbol, so the stored item is seeded directly.
    const db = initDefaultDatabase();
    new MarketStateService(db).addWatchlistItem({
      instrument: { symbol: "NEO:AAPL", assetType: "equity", provider: "tradingview" },
    });
    db.close();

    const result = await watchlistTool.execute("test", { action: "check" });

    expect(result.content[0].text).toMatch(/NEO:AAPL \[item \d+\]: 25\.10 \| Source: TradingView/);
    expect(result.content[0].text).not.toContain("$25.10");
  });

  it("watchlist prices equities through one TradingView batch and suffix symbols through Yahoo", async () => {
    const fetchMock = serveMarketFixtures({
      yahooCharts: { AAPL: aaplChartFixture, "VOD.L": vodChartFixture },
      tradingViewScans: { america: tradingViewScanFixture },
    });
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });
    await watchlistTool.execute("test", { action: "add", symbol: "VOD.L" });
    cache.clear();
    fetchMock.mockClear();

    const result = await watchlistTool.execute("test", { action: "check" });

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.filter((url) => url.includes("scanner.tradingview.com"))).toHaveLength(1);
    expect(urls.filter((url) => url.includes("/v8/finance/chart/"))).toEqual([
      expect.stringContaining("/v8/finance/chart/VOD.L"),
    ]);
    expect(result.content[0].text).toMatch(/AAPL \[item \d+\]: \$190\.50 \| Source: TradingView/);
    expect(result.content[0].text).toMatch(/VOD\.L \[item \d+\]: GBP 1\.08 \| Source: Yahoo/);
    expect(result.content[0].text).toContain("TradingView scanner data may be delayed");
    expect(result.details?.items).toEqual([
      expect.objectContaining({
        symbol: "AAPL",
        sourceProvider: "tradingview",
        dataCaveat: expect.stringContaining("TradingView"),
      }),
      expect.objectContaining({ symbol: "VOD.L", sourceProvider: "yahoo", dataCaveat: undefined }),
    ]);
  });

  it("daily report labels each quote in its own currency, not dollars", async () => {
    serveMarketFixtures({ yahooCharts: { AAPL: aaplChartFixture, "VOD.L": vodChartFixture } });
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });
    await watchlistTool.execute("test", { action: "add", symbol: "VOD.L" });

    const result = await dailyReportTool.execute("test", { action: "run" });
    const text = result.content[0].text;

    expect(text).toContain("VOD.L: GBP 1.08. ");
    expect(text).toContain("VOD.L: -0.41% to GBP 1.08");
    expect(text).toContain("AAPL: $178.72. ");
    expect(text).not.toContain("$1.08");
  });
});
