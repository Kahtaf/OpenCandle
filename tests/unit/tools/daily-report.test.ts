import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { InvalidSymbolError } from "../../../src/providers/errors.js";
import { getQuote } from "../../../src/providers/yahoo-finance.js";
import { dailyReportTool } from "../../../src/tools/portfolio/daily-report.js";
import { watchlistTool } from "../../../src/tools/portfolio/watchlist.js";
import type { StockQuote } from "../../../src/types/market.js";
import { AAPL } from "../../support/market-state.js";
import { stockQuote } from "../../support/stock-quote.js";
import { tempHome } from "../../support/temp-dir.js";

vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getQuote: vi.fn(),
}));

describe("dailyReportTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cache.clear();
    tempHome();
    vi.mocked(getQuote).mockImplementation(async (symbol: string) =>
      quote(symbol.toUpperCase(), symbol.toUpperCase() === "MSFT" ? 420 : 180),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    cache.clear();
    vi.clearAllMocks();
  });

  it("rejects unsupported direct actions without recording a report run", async () => {
    await expect(dailyReportTool.execute("test", { action: "list" } as never)).rejects.toThrow(
      "Unsupported daily report action",
    );

    const db = initDefaultDatabase();
    expect(new MarketStateService(db).listReportRuns()).toEqual([]);
    db.close();
  });

  it("generates and records a default watchlist report", async () => {
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });
    await watchlistTool.execute("test", { action: "add", symbol: "MSFT" });

    const result = await dailyReportTool.execute("test", { action: "run" });

    expect(result.content[0].text).toContain("Recent alerts");
    expect(result.details).toMatchObject({ status: "completed" });
    // No template exists → the manual run must not create one as a side effect.
    expect(result.details.templateId).toBeNull();

    const history = await dailyReportTool.execute("test", { action: "history" });
    expect(history.content[0].text).toContain("completed");

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const templates = service.listReportTemplates();
    const [run] = service.listReportRuns();
    const [notification] = service.listNotificationEvents();
    db.close();

    expect(templates).toHaveLength(0);
    expect(run.templateId).toBeNull();
    expect(run.triggerType).toBe("manual");
    expect(run.summaryJson).toMatchObject({
      text: expect.stringContaining("Daily Watchlist Report"),
    });
    expect(notification).toMatchObject({
      sourceType: "report_run",
      sourceId: run.id,
      severity: "info",
      title: "Daily watchlist report generated",
      status: "unread",
    });
  });

  it("reports rejected quotes as data gaps instead of valid report data", async () => {
    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    service.addWatchlistItem({
      instrument: AAPL,
    });
    db.close();
    vi.mocked(getQuote).mockReset();
    vi.mocked(getQuote).mockRejectedValue(new InvalidSymbolError("AAPL", "yahoo"));

    const result = await dailyReportTool.execute("test", { action: "run" });

    expect(result.content[0].text).toContain("No quote data available");
    expect(result.content[0].text).toContain("AAPL: Invalid symbol AAPL for yahoo");
    expect(result.details).toMatchObject({
      status: "completed",
      summaryJson: {
        quoteCount: 0,
        dataGapCount: 1,
      },
      errorsJson: ["AAPL: Invalid symbol AAPL for yahoo"],
    });
  });

  it("reports stale quote rows as data gaps instead of valid report data", async () => {
    await watchlistTool.execute("test", { action: "add", symbol: "AAPL" });
    cache.set("test-stale-report-quote", quote("AAPL", 260), -1);
    vi.mocked(getQuote).mockImplementation(async () => {
      cache.getStale("test-stale-report-quote", 60_000);
      return quote("AAPL", 260);
    });

    const result = await dailyReportTool.execute("test", { action: "run" });

    expect(result.content[0].text).toContain("No quote data available");
    expect(result.content[0].text).toContain("AAPL: provider returned stale market data");
    expect(result.details).toMatchObject({
      status: "completed",
      summaryJson: {
        quoteCount: 0,
        dataGapCount: 1,
      },
      errorsJson: ["AAPL: provider returned stale market data"],
    });
  });

  it("configures the morning report with timezone and local time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T11:00:00.000Z"));

    const result = await dailyReportTool.execute("test", {
      action: "configure",
      timezone: "America/Toronto",
      local_time: "08:00",
    });

    expect(result.details).toMatchObject({
      reportType: "watchlist_daily",
      cadence: "daily",
      timezone: "America/Toronto",
      localTime: "08:00",
      nextRunAt: "2026-06-01T12:00:00.000Z",
    });
  });

  it("updates the existing morning report template instead of duplicating it", async () => {
    await dailyReportTool.execute("test", {
      action: "configure",
      timezone: "America/Toronto",
      local_time: "08:00",
    });

    const result = await dailyReportTool.execute("test", {
      action: "configure",
      timezone: "America/New_York",
      local_time: "07:30",
    });

    expect(result.details).toMatchObject({
      timezone: "America/New_York",
      localTime: "07:30",
    });

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const templates = service.listReportTemplates();
    db.close();

    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({
      timezone: "America/New_York",
      localTime: "07:30",
    });
  });

  it("links manual runs to the configured morning report template", async () => {
    const configured = await dailyReportTool.execute("test", {
      action: "configure",
      timezone: "America/Toronto",
      local_time: "07:15",
    });

    const run = await dailyReportTool.execute("test", { action: "run" });

    expect(run.details).toMatchObject({
      templateId: configured.details.id,
      status: "completed",
    });

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const [template] = service.listReportTemplates();
    db.close();

    expect(template.id).toBe(configured.details.id);
    expect(template.lastRunAt).toBe(run.details.startedAt);
  });
});

function quote(symbol: string, price: number, overrides: Partial<StockQuote> = {}): StockQuote {
  const day =
    price === 420 ? { change: 5, changePercent: 1.2 } : { change: -1, changePercent: -0.5 };
  return stockQuote(symbol, price, { ...day, ...overrides });
}
