import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import {
  percentMove,
  priceCrossesAbove,
  priceCrossesSma,
  rsiThreshold,
  smaCross,
  volumeSpike,
} from "../../../src/market-state/alert-conditions.js";
import {
  AlertProviderBudget,
  type AlertRunnerProviders,
  defaultAlertProviderBudget,
  defaultAlertRunnerProviders,
  runAlertChecks,
} from "../../../src/market-state/alert-runner.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import type { HistorySeries, OHLCV } from "../../../src/types/market.js";
import bareQuotesFixture from "../../fixtures/tradingview/bare-quotes.json";
import {
  AAPL,
  addAlert,
  alertProviders,
  BTC_USD,
  tradingViewQuotes,
} from "../../support/market-state.js";

describe("alert runner", () => {
  let db: Database.Database;
  let service: MarketStateService;

  beforeEach(() => {
    defaultAlertProviderBudget.reset();
    db = initDatabase(":memory:");
    service = new MarketStateService(db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    cache.clear();
    db.close();
  });

  const check = (
    now: string,
    providers: AlertRunnerProviders,
    overrides: Partial<Parameters<typeof runAlertChecks>[1]> = {},
  ) =>
    runAlertChecks(service, {
      ownerId: "runner-1",
      triggerType: "heartbeat",
      now,
      providers,
      ...overrides,
    });

  it("uses TradingView batch quotes for supported symbols and Yahoo fallback for unsupported symbols", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));
    addAlert(service, BTC_USD, "price_crosses_above", priceCrossesAbove(70_000));

    const providers = alertProviders({
      getTradingViewQuotes: vi.fn(async (symbols) =>
        symbols.map((symbol) => ({
          symbol,
          value: symbol === "AAPL" ? 240 : 0,
          sourceProvider: "tradingview",
          observedAt: "2026-06-01T12:00:00.000Z",
          providerDataAt: "2026-06-01T11:45:00.000Z",
          cacheStatus: "live",
          dataDelayMs: 15 * 60_000,
          caveat: "delayed",
        })),
      ),
      getYahooQuote: vi.fn(async (symbol) => ({
        symbol,
        value: 69_000,
        sourceProvider: "yahoo",
        observedAt: "2026-06-01T12:00:00.000Z",
        providerDataAt: "2026-06-01T12:00:00.000Z",
        cacheStatus: "live",
      })),
    });

    const result = await check("2026-06-01T12:00:00.000Z", providers);

    expect(result).toMatchObject({ checked: 2, triggered: 0, unavailable: 0 });
    expect(providers.getTradingViewQuotes).toHaveBeenCalledWith(["AAPL"]);
    expect(providers.getYahooQuote).toHaveBeenCalledWith("BTC-USD");

    const aaplLine = result.lines.find((line) => line.startsWith("AAPL"));
    expect(aaplLine).toContain("AAPL: seeded");
    expect(aaplLine).toContain("240.00");
    expect(aaplLine).toContain("above 250.00");
    expect(aaplLine).toContain("condition false");
    expect(aaplLine).toContain("tradingview");
    expect(aaplLine).toContain("15m delayed");
    const btcLine = result.lines.find((line) => line.startsWith("BTC-USD"));
    expect(btcLine).toContain("69000.00");
    expect(btcLine).toContain("above 70000.00");
    expect(btcLine).toContain("yahoo");
    expect(btcLine).not.toContain("delayed");

    const [aaplRule, btcRule] = service.listAlertRules();
    expect(aaplRule.lastObservedJson).toMatchObject({
      value: 240,
      sourceProvider: "tradingview",
      providerDataAt: "2026-06-01T11:45:00.000Z",
      dataDelayMs: 900000,
    });
    expect(btcRule.lastObservedJson).toMatchObject({
      value: 69_000,
      sourceProvider: "yahoo",
    });
  });

  it("fetches Yahoo fallback quotes concurrently while preserving mixed-result bookkeeping", async () => {
    const symbols = ["AAPL", "MSFT", "NVDA"];
    for (const symbol of symbols) {
      addAlert(
        service,
        {
          symbol,
          assetType: "equity",
          name: `${symbol} Inc.`,
          exchange: "NMS",
          currency: "USD",
          provider: "yahoo",
        },
        "price_crosses_above",
        priceCrossesAbove(500),
      );
    }

    let inFlight = 0;
    let maxConcurrent = 0;
    const providers = alertProviders({
      getTradingViewQuotes: vi.fn(async () => {
        throw new Error("TradingView unavailable");
      }),
      getYahooQuote: vi.fn(async (symbol) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 0));
        inFlight--;
        if (symbol === "NVDA") throw new Error("Yahoo no quote");
        return {
          symbol,
          value: symbol === "AAPL" ? 240 : 410,
          sourceProvider: "yahoo",
          observedAt: "2026-06-01T12:00:00.000Z",
          providerDataAt: "2026-06-01T12:00:00.000Z",
          cacheStatus: "live",
        };
      }),
    });

    const result = await check("2026-06-01T12:00:00.000Z", providers, {
      providerBudget: new AlertProviderBudget(),
    });

    expect(result).toMatchObject({ checked: 3, triggered: 0, unavailable: 1 });
    expect(providers.getYahooQuote).toHaveBeenCalledTimes(3);
    expect(maxConcurrent).toBeGreaterThan(1);
    expect(service.getAlertRule(1).lastObservedJson).toMatchObject({
      sourceProvider: "yahoo",
      value: 240,
    });
    expect(service.getAlertRule(2).lastObservedJson).toMatchObject({
      sourceProvider: "yahoo",
      value: 410,
    });
    expect(service.getAlertRule(3).lastObservedJson).toBeNull();
    expect(service.listAlertCheckRuns()[0].providerStatusJson).toMatchObject({
      unavailableReasons: {
        NVDA: "TradingView unavailable; Yahoo fallback unavailable: Yahoo no quote",
      },
    });
  });

  it("opens the Yahoo circuit for the next run without short-circuiting same-cycle fallback calls", async () => {
    const symbols = ["BTC-USD", "ETH-USD", "SOL-USD"];
    for (const symbol of symbols) {
      addAlert(
        service,
        {
          symbol,
          assetType: "crypto",
          name: symbol,
          exchange: null,
          currency: "USD",
          provider: "yahoo",
        },
        "price_crosses_above",
        priceCrossesAbove(70_000),
      );
    }

    const providers = alertProviders({
      getYahooQuote: vi.fn(async () => {
        throw new Error("Yahoo HTTP 429");
      }),
    });
    const providerBudget = new AlertProviderBudget({ failureThreshold: 1, backoffMs: 300_000 });

    const first = await check("2026-06-01T12:00:00.000Z", providers, { providerBudget });
    const second = await check("2026-06-01T12:01:00.000Z", providers, { providerBudget });

    expect(first).toMatchObject({ checked: 3, triggered: 0, unavailable: 3 });
    expect(second).toMatchObject({ checked: 3, triggered: 0, unavailable: 3 });
    expect(providers.getYahooQuote).toHaveBeenCalledTimes(3);
    expect(service.listAlertCheckRuns()[0].providerStatusJson).toMatchObject({
      unavailableReasons: {
        "BTC-USD": expect.stringContaining("provider_budget_exhausted"),
        "ETH-USD": expect.stringContaining("provider_budget_exhausted"),
        "SOL-USD": expect.stringContaining("provider_budget_exhausted"),
      },
      providerBudget: {
        yahoo: expect.objectContaining({ state: "open" }),
      },
    });
  });

  it("skips Yahoo network calls while the alert provider circuit is open after repeated rate limits", async () => {
    addAlert(service, BTC_USD, "price_crosses_above", priceCrossesAbove(70_000));

    const providers = alertProviders({
      getYahooQuote: vi.fn(async () => {
        throw new Error("Yahoo HTTP 429");
      }),
    });
    const providerBudget = new AlertProviderBudget({ failureThreshold: 2, backoffMs: 300_000 });

    await check("2026-06-01T12:00:00.000Z", providers, { providerBudget });
    await check("2026-06-01T12:01:00.000Z", providers, { providerBudget });
    const skipped = await check("2026-06-01T12:02:00.000Z", providers, { providerBudget });

    expect(providers.getYahooQuote).toHaveBeenCalledTimes(2);
    expect(skipped).toMatchObject({ checked: 1, triggered: 0, unavailable: 1 });
    expect(service.listAlertEvents().at(-1)).toMatchObject({
      status: "unavailable",
      message: expect.stringContaining("provider_budget_exhausted"),
      // The check's own UTC time, not SQLite's zoneless CURRENT_TIMESTAMP.
      observedAt: "2026-06-01T12:02:00.000Z",
      triggerSource: "heartbeat",
    });
    expect(service.listAlertCheckRuns()[0].providerStatusJson).toMatchObject({
      providerBudget: {
        yahoo: expect.objectContaining({ state: "open" }),
      },
    });
  });

  it("does not open the Yahoo provider circuit for symbol-specific no-data failures", async () => {
    addAlert(
      service,
      {
        symbol: "BAD-USD",
        assetType: "crypto",
        name: "Bad Symbol",
        exchange: null,
        currency: "USD",
        provider: "yahoo",
      },
      "price_crosses_above",
      priceCrossesAbove(1),
    );
    addAlert(service, BTC_USD, "price_crosses_above", priceCrossesAbove(70_000));

    const providers = alertProviders({
      getYahooQuote: vi.fn(async (symbol) => {
        if (symbol === "BAD-USD") throw new Error("No data found, symbol may be delisted");
        return {
          symbol,
          value: 69_000,
          sourceProvider: "yahoo",
          observedAt: "2026-06-01T12:00:00.000Z",
          providerDataAt: "2026-06-01T12:00:00.000Z",
          cacheStatus: "live",
        };
      }),
    });

    const result = await check("2026-06-01T12:00:00.000Z", providers, {
      providerBudget: new AlertProviderBudget({ failureThreshold: 1, backoffMs: 300_000 }),
    });

    expect(result).toMatchObject({ checked: 2, triggered: 0, unavailable: 1 });
    expect(providers.getYahooQuote).toHaveBeenCalledTimes(2);
    expect(service.getAlertRule(2).lastObservedJson).toMatchObject({
      sourceProvider: "yahoo",
      value: 69_000,
    });
    expect(service.listAlertCheckRuns()[0].providerStatusJson).toMatchObject({
      providerBudget: {},
    });
  });

  it("routes latency-sensitive price rules away from delayed TradingView observations", async () => {
    addAlert(service, AAPL, "price_crosses_above", {
      ...priceCrossesAbove(250),
      allow_delayed: false,
    });

    const providers = alertProviders({
      getYahooQuote: vi.fn(async (symbol) => ({
        symbol,
        value: 240,
        sourceProvider: "yahoo",
        observedAt: "2026-06-01T12:00:00.000Z",
        providerDataAt: "2026-06-01T12:00:00.000Z",
        cacheStatus: "live",
      })),
    });

    await check("2026-06-01T12:00:00.000Z", providers, {
      providerBudget: new AlertProviderBudget(),
    });

    expect(providers.getTradingViewQuotes).not.toHaveBeenCalled();
    expect(providers.getYahooQuote).toHaveBeenCalledWith("AAPL");
    expect(service.getAlertRule(1).lastObservedJson).toMatchObject({
      sourceProvider: "yahoo",
    });
  });

  it("does not reuse delayed TradingView observations for same-symbol latency-sensitive rules when Yahoo fails", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));
    addAlert(service, AAPL, "price_crosses_above", {
      ...priceCrossesAbove(250),
      allow_delayed: false,
    });

    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => 260, { dataDelayMs: 15 * 60_000 }),
      getYahooQuote: vi.fn(async () => {
        throw new Error("Yahoo unavailable");
      }),
    });

    const result = await check("2026-06-01T12:00:00.000Z", providers, {
      providerBudget: new AlertProviderBudget(),
    });

    expect(result).toMatchObject({ checked: 2, triggered: 0, unavailable: 1 });
    const [delayedRule, freshOnlyRule] = service.listAlertRules();
    expect(delayedRule.lastObservedJson).toMatchObject({ sourceProvider: "tradingview" });
    expect(freshOnlyRule.lastObservedJson).toBeNull();
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        alertRuleId: freshOnlyRule.id,
        status: "unavailable",
        message: expect.stringContaining("Yahoo unavailable"),
      }),
    ]);
  });

  it("records TradingView stale cache as unavailable instead of firing alerts from expired quotes", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));

    let clock = Date.parse("2026-06-01T12:00:00.000Z");
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    rateLimiter.configure("tradingview", 1000, 1000);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(bareQuotesFixture))
        .mockResolvedValue(new Response("", { status: 404 })),
    );
    const { getTradingViewQuotes } = defaultAlertRunnerProviders;
    expect((await getTradingViewQuotes(["AAPL"]))[0]?.symbol).toBe("AAPL");
    clock += 2 * 60_000;

    const providers = alertProviders({
      getTradingViewQuotes,
      getYahooQuote: vi.fn(async () => {
        throw new Error("Yahoo fallback unavailable");
      }),
    });

    const result = await check("2026-06-01T12:00:00.000Z", providers);

    expect(result).toMatchObject({ checked: 1, triggered: 0, unavailable: 1 });
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        status: "unavailable",
        message: expect.stringMatching(/stale/i),
      }),
    ]);
    expect(service.getAlertRule(1).lastObservedJson).toBeNull();
  });

  it("records notification lifecycle, suppresses still-true checks, rearms on false, and completes one-shot rules", async () => {
    const recurring = addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));
    const oneShot = addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(300), {
      retriggerMode: "once",
    });

    let price = 240;
    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => price, { dataDelayMs: 15 * 60_000 }),
    });

    await check("2026-06-01T12:00:00.000Z", providers, { triggerType: "manual" });

    price = 260;
    const firstTrigger = await check("2026-06-01T12:01:00.000Z", providers);
    const stillTrue = await check("2026-06-01T12:02:00.000Z", providers);

    price = 240;
    await check("2026-06-01T12:03:00.000Z", providers);
    price = 310;
    const secondTrigger = await check("2026-06-01T12:04:00.000Z", providers);

    expect(firstTrigger.triggered).toBe(1);
    expect(stillTrue.triggered).toBe(0);
    expect(secondTrigger.triggered).toBe(2);

    const recurringRule = service.getAlertRule(recurring.id);
    const oneShotRule = service.getAlertRule(oneShot.id);
    expect(recurringRule.armCycleId).toBe(2);
    expect(recurringRule.lastConditionState).toBe("true");
    expect(oneShotRule.status).toBe("completed");
    expect(oneShotRule.enabled).toBe(false);

    expect(service.listAlertEvents()).toHaveLength(3);
    expect(service.listNotificationEvents()).toHaveLength(3);
    expect(service.listAlertEvents()[0]).toMatchObject({
      observedAt: "2026-06-01T12:01:00.000Z",
      providerDataAt: "2026-06-01T11:45:00.000Z",
      sourceProvider: "tradingview",
      cacheStatus: "live",
      dataDelayMs: 900000,
      triggerSource: "heartbeat",
    });
  });

  it("advances next check time from the rule interval after available and unavailable checks", async () => {
    const available = addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250), {
      checkIntervalSeconds: 300,
    });
    const unavailable = addAlert(service, BTC_USD, "price_crosses_above", priceCrossesAbove(300), {
      checkIntervalSeconds: 600,
    });

    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => 240),
      getYahooQuote: vi.fn(async () => {
        throw new Error("rate limited");
      }),
    });

    await check("2026-06-01T12:00:00.000Z", providers);

    expect(service.getAlertRule(available.id).nextCheckAt).toBe("2026-06-01T12:05:00.000Z");
    expect(service.getAlertRule(unavailable.id).nextCheckAt).toBe("2026-06-01T12:10:00.000Z");
  });

  it("formats indicator alert notifications with indicator units instead of dollars", async () => {
    addAlert(service, AAPL, "rsi_threshold", rsiThreshold(2, 30, "below"));

    let closes = [100, 102, 101];
    const providers = alertProviders({
      getHistory: vi.fn(async () => flatBars(closes)),
    });

    await check("2026-06-01T12:00:00.000Z", providers);
    closes = [100, 99, 98];
    const triggered = await check("2026-06-03T12:00:00.000Z", providers);

    expect(triggered.triggered).toBe(1);
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        message: "AAPL RSI below threshold at 0.00. As of 2026-06-03 ET (pre-market).",
        observedValueJson: expect.objectContaining({ field: "rsi", value: 0 }),
      }),
    ]);
    expect(service.listAlertEvents()[0].message).not.toContain("$");
  });

  it("does not trigger an RSI alert when the price goes flat and has no RSI", async () => {
    addAlert(service, AAPL, "rsi_threshold", rsiThreshold(2, 30, "below"));
    let closes = [100, 102, 101];
    const providers = alertProviders({
      getHistory: vi.fn(async () => flatBars(closes)),
    });
    const checkAt = (now: string) => check(now, providers);

    await checkAt("2026-06-01T12:00:00.000Z");
    closes = [100, 100, 100];

    expect(await checkAt("2026-06-03T12:00:00.000Z")).toMatchObject({
      triggered: 0,
      unavailable: 1,
    });
    expect(service.listAlertEvents()).toEqual([expect.objectContaining({ status: "unavailable" })]);
  });

  it("triggers percent-move alerts after a threshold crossing", async () => {
    addAlert(service, AAPL, "percent_move", percentMove("up", 5));

    let closes = [100, 104];
    const providers = alertProviders({
      getHistory: vi.fn(async () => flatBars(closes)),
    });

    await check("2026-06-01T12:00:00.000Z", providers, { triggerType: "manual" });
    closes = [100, 106];
    const triggered = await check("2026-06-02T12:00:00.000Z", providers, { triggerType: "manual" });

    expect(triggered.triggered).toBe(1);
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        message: "AAPL percent move up 6.00%. As of 2026-06-02 ET (pre-market).",
        observedValueJson: expect.objectContaining({ field: "percent_move", value: 6 }),
      }),
    ]);
  });

  it("triggers SMA-cross alerts after fast SMA crosses the slow SMA", async () => {
    addAlert(service, AAPL, "sma_cross", smaCross(2, 3, "above"));

    let closes = [103, 101, 99];
    const providers = alertProviders({
      getHistory: vi.fn(async () => flatBars(closes)),
    });

    await check("2026-06-01T12:00:00.000Z", providers, { triggerType: "manual" });
    closes = [99, 101, 103];
    const triggered = await check("2026-06-03T12:00:00.000Z", providers, { triggerType: "manual" });

    expect(triggered.triggered).toBe(1);
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        message:
          "AAPL fast SMA crossed above slow SMA at +$1.00. As of 2026-06-03 ET (pre-market).",
        observedValueJson: expect.objectContaining({
          field: "sma_spread",
          value: 1,
          fast_sma: 102,
          slow_sma: 101,
        }),
      }),
    ]);
  });

  it("fires a sub-cent coin's SMA cross and states the spread", async () => {
    addAlert(
      service,
      {
        symbol: "SHIB-USD",
        assetType: "crypto",
        name: "Shiba Inu USD",
        exchange: "CCC",
        currency: "USD",
        provider: "yahoo",
      },
      "sma_cross",
      smaCross(1, 2, "above"),
    );
    let closes = [0.00000321, 0.00000311];
    const providers = alertProviders({
      getHistory: vi.fn(async () => flatBars(closes)),
    });
    const checkAt = (now: string) =>
      runAlertChecks(service, { triggerType: "manual", now, providers });

    const seeded = await checkAt("2026-06-01T12:00:00.000Z");
    expect(seeded.lines[0]).toContain("observed -0.00000005 vs");
    closes = [0.00000311, 0.00000321];
    await checkAt("2026-06-02T12:00:00.000Z");

    expect(service.listAlertEvents()[0]?.message).toContain("at +$0.00000005. ");
  });

  it("stores the price and SMA legs behind a price-versus-SMA observation", async () => {
    const rule = addAlert(service, AAPL, "price_crosses_sma", priceCrossesSma(2, "below"));
    const providers = alertProviders({
      getHistory: vi.fn(async () =>
        usSeries([
          { date: "2026-06-01", open: 100, high: 100, low: 100, close: 100, volume: 1_000 },
          { date: "2026-06-02", open: 80, high: 80, low: 80, close: 80, volume: 1_000 },
        ]),
      ),
    });

    await check("2026-06-02T12:00:00.000Z", providers, { triggerType: "manual" });

    expect(service.getAlertRule(rule.id).lastObservedJson).toMatchObject({
      field: "price_sma_spread",
      value: -10,
      price: 80,
      sma: 90,
    });
  });

  it("shares daily history observations across indicator alerts for the same symbol", async () => {
    addAlert(service, AAPL, "rsi_threshold", rsiThreshold(2, 30, "below"));
    addAlert(service, AAPL, "volume_spike", volumeSpike(2, 1.5));

    const providers = alertProviders({
      getHistory: vi.fn(async () =>
        usSeries([
          { date: "2026-06-01", open: 100, high: 100, low: 100, close: 100, volume: 100 },
          { date: "2026-06-02", open: 99, high: 99, low: 99, close: 99, volume: 100 },
          { date: "2026-06-03", open: 98, high: 98, low: 98, close: 98, volume: 300 },
        ]),
      ),
    });

    await check("2026-06-03T12:00:00.000Z", providers, {
      providerBudget: new AlertProviderBudget(),
    });

    expect(providers.getHistory).toHaveBeenCalledTimes(1);
  });

  it("marks false-to-true resume triggers as late alerts", async () => {
    addAlert(service, AAPL, "price_crosses_above", priceCrossesAbove(250));

    let price = 240;
    const providers = alertProviders({
      getTradingViewQuotes: tradingViewQuotes(() => price),
    });

    await check("2026-06-01T12:00:00.000Z", providers);
    price = 260;
    const resumed = await runAlertChecks(service, {
      triggerType: "resume",
      now: "2026-06-01T13:00:00.000Z",
      providers,
    });

    expect(resumed.triggered).toBe(1);
    expect(service.listAlertEvents()).toEqual([
      expect.objectContaining({
        status: "triggered_late",
        triggerSource: "resume",
      }),
    ]);
  });

  it("suppresses duplicate trigger inserts when a stale caller races with an already-triggered rule", () => {
    const instrument = service.upsertInstrumentRecord(AAPL);
    const rule = addAlert(service, instrument, "price_crosses_above", priceCrossesAbove(250));
    service.recordAlertEvaluationResult({
      ruleId: rule.id,
      observed: { value: 240, field: "last_price" },
      checkedAt: "2026-06-01T12:00:00.000Z",
      conditionState: "false",
    });
    const trigger = {
      instrumentId: instrument.id,
      title: "AAPL alert triggered",
      message: "AAPL price_crosses_above at $260.00",
      triggeredAt: "2026-06-01T12:01:00.000Z",
      observedAt: "2026-06-01T12:01:00.000Z",
      providerDataAt: "2026-06-01T12:01:00.000Z",
      sourceProvider: "tradingview",
      cacheStatus: "live",
      dataDelayMs: null,
      triggerSource: "heartbeat",
      dedupeKey: "first",
    };

    const first = service.recordAlertEvaluationResult({
      ruleId: rule.id,
      observed: { value: 260, field: "last_price" },
      checkedAt: "2026-06-01T12:01:00.000Z",
      conditionState: "true",
      trigger,
    });
    const duplicate = service.recordAlertEvaluationResult({
      ruleId: rule.id,
      observed: { value: 260, field: "last_price" },
      checkedAt: "2026-06-01T12:01:01.000Z",
      conditionState: "true",
      trigger: { ...trigger, triggerSource: "manual", dedupeKey: "second" },
    });

    expect(first.triggered).toBe(true);
    expect(duplicate.triggered).toBe(false);
    expect(service.listAlertEvents()).toHaveLength(1);
    expect(service.listNotificationEvents()).toHaveLength(1);
  });
});

/** One flat bar per close, on consecutive days from 2026-06-01. */
function flatBars(closes: number[]): HistorySeries {
  return usSeries(
    closes.map((close, index) => ({
      date: `2026-06-0${index + 1}`,
      open: close,
      high: close,
      low: close,
      close,
      volume: 1_000,
    })),
  );
}

function usSeries(bars: OHLCV[]): HistorySeries {
  return { bars, venue: { exchangeTimezone: "America/New_York" }, currency: "USD" };
}
