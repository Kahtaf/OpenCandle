import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { priceCrossesAbove } from "../../../src/market-state/alert-conditions.js";
import {
  type AlertRunnerProviders,
  defaultAlertProviderBudget,
} from "../../../src/market-state/alert-runner.js";
import { runLocalAutomationHeartbeat } from "../../../src/market-state/local-automation-service.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import { getQuote } from "../../../src/providers/yahoo-finance.js";
import type { StockQuote } from "../../../src/types/market.js";
import { AAPL, addAlert, alertProviders, tradingViewQuotes } from "../../support/market-state.js";
import { stockQuote } from "../../support/stock-quote.js";

vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getQuote: vi.fn(),
}));

describe("local automation service", () => {
  let db: Database.Database;
  let service: MarketStateService;

  beforeEach(() => {
    defaultAlertProviderBudget.reset();
    vi.clearAllMocks();
    db = initDatabase(":memory:");
    service = new MarketStateService(db);
    vi.mocked(getQuote).mockImplementation(async (symbol: string) => quote(symbol, 180));
  });

  afterEach(() => {
    db.close();
    vi.clearAllMocks();
  });

  /** One heartbeat of the GUI writer, which by default leaves alerts alone. */
  const guiHeartbeat = (
    now: string,
    overrides: Partial<Parameters<typeof runLocalAutomationHeartbeat>[1]> = {},
  ) =>
    runLocalAutomationHeartbeat(db, {
      ownerId: "gui-1",
      ownerKind: "writer",
      now,
      ttlSeconds: 60,
      checkAlerts: false,
      ...overrides,
    });

  const addDailyReport = () =>
    service.createReportTemplate({
      name: "Morning watchlist",
      reportType: "watchlist_daily",
      cadence: "daily",
      timezone: "America/Toronto",
      localTime: "08:00",
      config: { targets: { default_watchlist: true } },
      enabled: true,
      nextRunAt: "2026-03-08T12:00:00.000Z",
    });

  it("renews runner ownership without creating noisy check runs when alerts are not due", async () => {
    const result = await guiHeartbeat("2026-06-01T12:00:00.000Z", {
      checkAlerts: true,
      providers: unusedProviders(),
    });

    expect(result.lease).toMatchObject({ acquired: true, ownerId: "gui-1", ownerKind: "writer" });
    expect(result.alertCheck).toBeNull();
    expect(service.listAlertCheckRuns()).toEqual([]);
  });

  it("prevents a second local process from evaluating checks while the runner lease is current", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));

    await guiHeartbeat("2026-06-01T12:00:00.000Z");

    const blocked = await runLocalAutomationHeartbeat(db, {
      ownerId: "monitor-1",
      ownerKind: "monitor",
      now: "2026-06-01T12:00:10.000Z",
      ttlSeconds: 60,
      checkAlerts: true,
      providers: unusedProviders(),
    });

    expect(blocked.lease.acquired).toBe(false);
    expect(blocked.alertCheck).toBeNull();
    expect(service.listAlertCheckRuns()).toEqual([]);
  });

  it("can release runner ownership after a single monitor heartbeat completes", async () => {
    await runLocalAutomationHeartbeat(db, {
      ownerId: "monitor-1",
      ownerKind: "monitor",
      now: "2026-06-01T12:00:00.000Z",
      ttlSeconds: 90,
      checkAlerts: false,
      releaseLeaseOnComplete: true,
      providers: unusedProviders(),
    });

    expect(service.getAutomationRunnerLease("2026-06-01T12:00:01.000Z")).toBeNull();
    const next = await guiHeartbeat("2026-06-01T12:00:01.000Z", {
      ttlSeconds: 90,
      providers: unusedProviders(),
    });

    expect(next.lease).toMatchObject({ acquired: true, ownerId: "gui-1" });
  });

  it("lets another process take over when the runner has not checked for five minutes", async () => {
    const beat = (ownerId: string, now: string) =>
      runLocalAutomationHeartbeat(db, {
        ownerId,
        ownerKind: "monitor",
        now,
        // What a monitor with a very long interval asks for.
        ttlSeconds: 4_000_000,
        checkAlerts: false,
      });
    await beat("monitor-1", "2026-06-01T12:00:00.000Z");

    expect((await beat("gui-1", "2026-06-01T12:04:59.000Z")).lease.acquired).toBe(false);
    // Nobody else wants the job, so the slow runner still counts as running.
    expect(service.getAutomationRunnerLease("2026-06-01T12:05:00.000Z")).not.toBeNull();
    expect((await beat("gui-1", "2026-06-01T12:05:00.000Z")).lease.acquired).toBe(true);
    expect((await beat("monitor-1", "2026-06-01T12:05:01.000Z")).lease.acquired).toBe(false);
  });

  it("runs due alerts through the shared alert runner when the lease holder owns the heartbeat", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));

    let price = 240;
    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => price),
    });

    const seed = await guiHeartbeat("2026-06-01T12:00:00.000Z", { checkAlerts: true, providers });
    price = 260;
    const triggered = await guiHeartbeat("2026-06-01T12:01:00.000Z", {
      checkAlerts: true,
      providers,
    });

    expect(seed.alertCheck).toMatchObject({ checked: 1, triggered: 0 });
    expect(triggered.alertCheck).toMatchObject({ checked: 1, triggered: 1 });
    expect(service.listAlertCheckRuns()).toHaveLength(2);
    expect(service.listNotificationEvents()).toEqual([
      expect.objectContaining({ sourceType: "alert_event", title: "AAPL alert triggered" }),
    ]);
  });

  it("labels checks as resume work when a local runner starts after no active lease", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));

    let price = 240;
    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => price),
    });

    await guiHeartbeat("2026-06-01T12:00:00.000Z", { checkAlerts: true, providers });
    price = 260;
    await guiHeartbeat("2026-06-01T12:10:00.000Z", { checkAlerts: true, providers });

    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        status: "triggered_late",
        triggerSource: "resume",
      }),
    ]);
  });

  it("runs due scheduled daily reports and creates report notifications", async () => {
    service.addWatchlistItem({
      instrument: AAPL,
    });
    const template = addDailyReport();

    const result = await guiHeartbeat("2026-03-08T12:00:30.000Z", {
      checkAlerts: true,
      providers: unusedProviders(),
    });

    expect(result.reportRuns).toEqual([
      expect.objectContaining({
        templateId: template.id,
        triggerType: "scheduled",
        scheduledFor: "2026-03-08T12:00:00.000Z",
        ownerId: "gui-1",
        status: "completed",
      }),
    ]);
    expect(service.getReportTemplate(template.id).nextRunAt).toBe("2026-03-09T12:00:00.000Z");
    expect(service.listNotificationEvents()).toEqual([
      expect.objectContaining({
        sourceType: "report_run",
        sourceId: result.reportRuns[0].id,
        title: "Daily watchlist report generated",
      }),
    ]);
  });

  it("claims a scheduled daily report once when heartbeats overlap", async () => {
    service.addWatchlistItem({
      instrument: AAPL,
    });
    addDailyReport();
    vi.mocked(getQuote).mockImplementation(async (symbol: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return quote(symbol, 180);
    });

    const [first, second] = await Promise.all([
      guiHeartbeat("2026-03-08T12:00:30.000Z"),
      guiHeartbeat("2026-03-08T12:00:30.000Z"),
    ]);

    expect(first.reportRuns.length + second.reportRuns.length).toBe(1);
    expect(service.listReportRuns()).toHaveLength(1);
    expect(service.listNotificationEvents()).toHaveLength(1);
  });

  it("keeps a scheduled report due when the runner dies while making it, and makes it once", async () => {
    const template = addDailyReport();
    service.addWatchlistItem({
      instrument: { symbol: "AAPL", assetType: "equity", provider: "yahoo" },
    });
    let finishSlowQuote!: (value: StockQuote) => void;
    vi.mocked(getQuote).mockImplementationOnce(
      () => new Promise((resolve) => (finishSlowQuote = resolve)),
    );

    const interrupted = runLocalAutomationHeartbeat(db, {
      ownerId: "monitor-1",
      ownerKind: "monitor",
      now: "2026-03-08T12:00:30.000Z",
      checkAlerts: false,
    });
    await vi.waitFor(() => expect(getQuote).toHaveBeenCalledOnce());
    // What a kill at this moment leaves behind.
    expect(service.getReportTemplate(template.id).nextRunAt).toBe("2026-03-08T12:00:00.000Z");

    service.releaseAutomationRunnerLease("monitor-1");
    const next = await guiHeartbeat("2026-03-08T12:01:00.000Z");
    expect(next.reportRuns).toEqual([
      expect.objectContaining({ status: "completed", ownerId: "gui-1" }),
    ]);

    // A runner that was only slow must not add a second report for the same day.
    finishSlowQuote(quote("AAPL", 180));
    expect((await interrupted).reportRuns).toEqual([]);
    expect(service.listReportRuns()).toHaveLength(1);
    expect(service.listNotificationEvents()).toHaveLength(1);
    expect(service.getReportTemplate(template.id).nextRunAt).toBe("2026-03-09T12:00:00.000Z");
  });

  it("records failed scheduled reports and restores the due time for retry", async () => {
    const template = addDailyReport();

    const result = await guiHeartbeat("2026-03-08T12:00:30.000Z", {
      recordDailyReportRun: async () => {
        throw new Error("report generator crashed");
      },
    });

    expect(result.reportRuns).toEqual([
      expect.objectContaining({
        templateId: template.id,
        triggerType: "scheduled",
        scheduledFor: "2026-03-08T12:00:00.000Z",
        status: "failed",
      }),
    ]);
    expect(service.getReportTemplate(template.id).nextRunAt).toBe("2026-03-08T12:00:00.000Z");
    expect(service.listNotificationEvents()).toEqual([
      expect.objectContaining({
        sourceType: "report_run",
        sourceId: result.reportRuns[0].id,
        severity: "error",
        title: "Daily watchlist report failed",
      }),
    ]);
  });

  it("advances overdue daily reports past the current heartbeat instead of replaying one stale day at a time", async () => {
    service.addWatchlistItem({
      instrument: AAPL,
    });
    const template = addDailyReport();

    const result = await guiHeartbeat("2026-03-10T15:00:00.000Z");

    expect(result.reportRuns).toEqual([
      expect.objectContaining({
        scheduledFor: "2026-03-08T12:00:00.000Z",
        triggerType: "scheduled",
      }),
    ]);
    expect(service.getReportTemplate(template.id).nextRunAt).toBe("2026-03-11T12:00:00.000Z");
  });
});

function unusedProviders(): AlertRunnerProviders {
  return {
    getTradingViewQuotes: vi.fn(async () => {
      throw new Error("should not fetch quotes");
    }),
    getYahooQuote: vi.fn(async () => {
      throw new Error("should not fetch quotes");
    }),
    getHistory: vi.fn(async () => {
      throw new Error("should not fetch history");
    }),
  };
}

function quote(symbol: string, price: number): StockQuote {
  const timestamp = Date.parse("2026-06-01T12:00:00.000Z");
  return stockQuote(symbol, price, { change: 1, changePercent: 0.5, timestamp });
}
