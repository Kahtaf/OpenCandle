import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { priceComparisonTool } from "../../../src/tools/market/price-comparison.js";
import { stockHistoryTool } from "../../../src/tools/market/stock-history.js";
import { stockQuoteTool } from "../../../src/tools/market/stock-quote.js";
import { alertsTool } from "../../../src/tools/portfolio/alerts.js";
import { dailyReportTool } from "../../../src/tools/portfolio/daily-report.js";
import { watchlistTool } from "../../../src/tools/portfolio/watchlist.js";
import { technicalIndicatorsTool } from "../../../src/tools/technical/indicators.js";
import eurChart from "../../fixtures/yahoo/EURUSD-X-quote.json";
import jpyChart from "../../fixtures/yahoo/JPY-X-quote.json";
import shibChart from "../../fixtures/yahoo/SHIB-USD-history-1y.json";
import { serveMarketFixtures } from "../../support/market-fetch.js";

// Recorded 2026-12-26: SHIB at $0.00000321, USD/JPY at 161.80, EUR/USD at 1.0704.
describe("prices too fine for two decimals", () => {
  const originalFetch = globalThis.fetch;
  const originalHome = process.env.OPENCANDLE_HOME;
  let home: string;

  beforeEach(() => {
    cache.clear();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(marketTime(shibChart) * 1000 + 60_000) });
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("tradingview", 1000, 1000);
    home = mkdtempSync(join(tmpdir(), "opencandle-small-price-"));
    process.env.OPENCANDLE_HOME = home;
    serveMarketFixtures({
      yahooCharts: {
        "SHIB-USD": shibChart,
        "PEPE-USD": shibChart,
        "JPY=X": jpyChart,
        "EURUSD=X": eurChart,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    if (originalHome == null) delete process.env.OPENCANDLE_HOME;
    else process.env.OPENCANDLE_HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
    cache.clear();
  });

  it("quotes a sub-cent coin and its ranges", async () => {
    const text = textOf(await stockQuoteTool.execute("q", { symbol: "SHIB-USD" }));
    expect(text).toContain("SHIB-USD: $0.00000321 ");
    expect(text).toContain("High: $0.000003215 | Low: $0.000003197");
    expect(text).toContain("52W Range: $0.000003 - $0.00001");
  });

  it("quotes a currency pair at rate precision", async () => {
    const yen = textOf(await stockQuoteTool.execute("q", { symbol: "JPY=X" }));
    expect(yen).toContain("JPY=X: JPY 161.80 ");
    expect(yen).toContain("High: JPY 161.985 | Low: JPY 161.717");
    const euro = textOf(await stockQuoteTool.execute("q", { symbol: "EURUSD=X" }));
    expect(euro).toContain("EURUSD=X: $1.0704 ");
  });

  it("prints sub-cent history, technicals and comparisons", async () => {
    const history = await stockHistoryTool.execute("h", { symbol: "SHIB-USD", range: "1y" });
    expect(textOf(history)).toMatch(/C:0\.00000\d+/);
    expect(textOf(history)).not.toMatch(/[OHLC]:0\.00 /);

    const technicals = textOf(
      await technicalIndicatorsTool.execute("t", { symbol: "SHIB-USD", range: "1y" }),
    );
    expect(technicals).toContain("Price: $0.00000321");
    expect(technicals).toMatch(/SMA\(20\): \$0\.00000\d+ \| SMA\(50\): \$0\.00000\d+/);
    expect(technicals).toMatch(/MACD: -?0\.000000[1-9]\d+ /);

    const comparison = await priceComparisonTool.execute("c", {
      symbols: ["SHIB-USD", "PEPE-USD"],
      range: "1y",
    });
    expect(textOf(comparison)).toMatch(/SHIB-USD \| 0\.00000\d+ \| 0\.00000321 \|/);
  });

  it("prints a sub-cent price in the watchlist, the report and alerts", async () => {
    await watchlistTool.execute("w", { action: "add", symbol: "SHIB-USD" });
    expect(textOf(await watchlistTool.execute("w", { action: "check" }))).toContain(
      "SHIB-USD [item 1]: $0.00000321",
    );

    const report = textOf(await dailyReportTool.execute("r", { action: "run" }));
    expect(report).toContain("% to $0.00000321");
    expect(report).toContain("SHIB-USD: $0.00000321. ");

    const alert = textOf(
      await alertsTool.execute("a", {
        action: "create_price_above",
        symbol: "SHIB-USD",
        threshold: 0.000004,
        check_after_create: true,
      }),
    );
    expect(alert).toContain("observed 0.00000321 vs above 0.000004");
  });
});

function marketTime(chart: { chart: { result: { meta: { regularMarketTime: number } }[] } }) {
  return chart.chart.result[0].meta.regularMarketTime;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content[0]?.text ?? "";
}
