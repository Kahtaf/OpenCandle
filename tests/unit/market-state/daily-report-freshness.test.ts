import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportsPage } from "../../../gui/web/src/features/market-state/ReportsPage.jsx";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { dailyReportTool } from "../../../src/tools/portfolio/daily-report.js";
import quoteFixture from "../../fixtures/yahoo/AAPL-quote.json";

const yahooFinanceMock = vi.hoisted(() => ({ quote: vi.fn() }));

vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quote: yahooFinanceMock.quote };
  }),
}));

// Saturday 2026-12-05 10:00 ET: the report runs on a weekend.
const SATURDAY_NOW = new Date("2026-12-05T15:00:00.000Z");
// Friday 2026-12-04 16:00 ET: the regular-session close before that weekend.
const FRIDAY_CLOSE_SECONDS = Date.parse("2026-12-04T21:00:00.000Z") / 1000;

describe("daily watchlist report quote freshness", () => {
  const originalFetch = globalThis.fetch;
  const originalHome = process.env.OPENCANDLE_HOME;
  let openCandleHome: string;

  beforeEach(() => {
    cache.clear();
    yahooFinanceMock.quote.mockReset();
    yahooFinanceMock.quote.mockResolvedValue(null);
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-report-freshness-"));
    process.env.OPENCANDLE_HOME = openCandleHome;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SATURDAY_NOW);
    rateLimiter.configure("yahoo", 1000, 1000);

    const db = initDefaultDatabase();
    new MarketStateService(db).addWatchlistItem({
      instrument: {
        symbol: "AAPL",
        assetType: "equity",
        name: "Apple Inc.",
        exchange: "NMS",
        currency: "USD",
        provider: "yahoo",
      },
    });
    db.close();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalHome == null) delete process.env.OPENCANDLE_HOME;
    else process.env.OPENCANDLE_HOME = originalHome;
    rmSync(openCandleHome, { recursive: true, force: true });
    cache.clear();
  });

  function serveChart(regularMarketTime: number | undefined): void {
    const response = structuredClone(quoteFixture) as {
      chart: { result: { meta: { regularMarketTime?: number } }[] };
    };
    if (regularMarketTime === undefined) delete response.chart.result[0].meta.regularMarketTime;
    else response.chart.result[0].meta.regularMarketTime = regularMarketTime;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
  }

  async function runReport(): Promise<{ text: string; summaryText: string }> {
    const result = await dailyReportTool.execute("report-freshness", { action: "run" });
    const content = result.content[0];
    if (content.type !== "text") throw new Error("expected text content");
    return { text: content.text, summaryText: result.details.summaryJson.text };
  }

  it("dates a Friday-close quote by Friday's market time on a Saturday report", async () => {
    serveChart(FRIDAY_CLOSE_SECONDS);

    const { text } = await runReport();

    expect(text).toContain("  AAPL: $178.72. As of 2026-12-04 16:00 ET (market closed — weekend).");
    expect(text).not.toContain("as of 2026-12-05T15:00:00.000Z");
  });

  it("says the price time is unknown when Yahoo reports no market time", async () => {
    serveChart(undefined);

    const { text } = await runReport();

    expect(text).toContain(
      "  AAPL: $178.72. Price time unknown: the provider reported no market time, so this may not be a live price.",
    );
    expect(text).not.toMatch(/AAPL: \$178\.72 as of/);
  });

  it("shows the market time in the GUI's morning report, not the fetch time", async () => {
    serveChart(FRIDAY_CLOSE_SECONDS);
    const { summaryText } = await runReport();

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const reportRuns = service.listReportRuns();
    db.close();
    expect(reportRuns[0].summaryJson).toMatchObject({ text: summaryText });

    const html = renderToStaticMarkup(
      React.createElement(ReportsPage, {
        state: { reportTemplates: [], reportRuns, notifications: [] },
        readOnly: false,
        invokeTool: () => undefined,
        timeZone: "America/New_York",
      }),
    );

    expect(html).toContain("AAPL: $178.72. As of 2026-12-04 16:00 ET (market closed — weekend).");
    // The fetch time, 10:00 AM ET Saturday, must not stand in for the price time.
    expect(html).not.toMatch(/AAPL: \$178\.72 as of/);
  });
});
