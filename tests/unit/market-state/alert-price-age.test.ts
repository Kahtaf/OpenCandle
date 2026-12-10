import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import {
  ALERT_CONDITION_VERSION,
  priceCrossesAbove,
  smaCross,
} from "../../../src/market-state/alert-conditions.js";
import {
  AlertProviderBudget,
  defaultAlertRunnerProviders,
  runAlertChecks,
} from "../../../src/market-state/alert-runner.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import tradingViewFixture from "../../fixtures/tradingview/qualified-quotes.json";
import aaplChart from "../../fixtures/yahoo/AAPL-quote.json";
import bhpHistory from "../../fixtures/yahoo/BHP.AX-history.json";
import vodChart from "../../fixtures/yahoo/VOD.L-quote.json";

const yahooFinanceMock = vi.hoisted(() => ({ quote: vi.fn() }));

vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quote: yahooFinanceMock.quote };
  }),
}));

// Tuesday 2026-12-08, 10:00 and 10:05 ET: the US regular session is open.
const SEED_AT = "2026-12-08T15:00:00.000Z";
const CHECK_AT = "2026-12-08T15:05:00.000Z";

type ChartFixture = typeof aaplChart;

interface ServedChart {
  fixture: ChartFixture | typeof vodChart;
  price: number;
  regularMarketTime?: number;
}

/** A Yahoo chart response whose session candle agrees with `price`. */
function chartAt({ fixture, price, regularMarketTime }: ServedChart): unknown {
  const response = structuredClone(fixture) as {
    chart: {
      result: {
        meta: Record<string, unknown>;
        indicators: { quote: Record<string, number[]>[] };
      }[];
    };
  };
  const result = response.chart.result[0];
  const scale =
    typeof result.meta.currency === "string" && result.meta.currency === "GBp" ? 100 : 1;
  const raw = price * scale;
  Object.assign(result.meta, {
    regularMarketPrice: raw,
    regularMarketOpen: raw,
    regularMarketDayHigh: raw,
    regularMarketDayLow: raw,
  });
  if (regularMarketTime === undefined) delete result.meta.regularMarketTime;
  else result.meta.regularMarketTime = regularMarketTime;
  const candle = result.indicators.quote[0];
  candle.open = [raw];
  candle.high = [raw];
  candle.low = [raw];
  candle.close = [raw];
  return response;
}

function seconds(iso: string): number {
  return Date.parse(iso) / 1000;
}

describe("alert messages state the age of the triggering price", () => {
  const originalFetch = globalThis.fetch;
  let db: Database.Database;
  let service: MarketStateService;
  let budget: AlertProviderBudget;

  beforeEach(() => {
    cache.clear();
    yahooFinanceMock.quote.mockReset();
    yahooFinanceMock.quote.mockResolvedValue(null);
    vi.useFakeTimers({ toFake: ["Date"] });
    db = initDatabase(":memory:");
    service = new MarketStateService(db);
    budget = new AlertProviderBudget();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
    db.close();
    cache.clear();
  });

  function serveYahoo(chart: ServedChart): void {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(chartAt(chart))));
  }

  function addPriceRule(symbol: string, currency: string, threshold: number, allowDelayed = false) {
    const instrument = service.upsertInstrumentRecord({
      symbol,
      assetType: "equity",
      name: symbol,
      exchange: null,
      currency,
      provider: "yahoo",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: instrument.id,
      conditionType: "price_crosses_above",
      conditionVersion: ALERT_CONDITION_VERSION,
      condition: { ...priceCrossesAbove(threshold), allow_delayed: allowDelayed },
      timeframe: "quote",
      cooldownSeconds: 0,
    });
  }

  async function runAt(now: string) {
    vi.setSystemTime(new Date(now));
    // Configure after moving the clock so the token buckets refill from it.
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("tradingview", 1000, 1000);
    cache.clear();
    return runAlertChecks(service, {
      ownerId: "runner-1",
      triggerType: "heartbeat",
      now,
      providers: defaultAlertRunnerProviders,
      providerBudget: budget,
    });
  }

  it("fires on a current Yahoo price, dates it by market time and stores the market time", async () => {
    addPriceRule("AAPL", "USD", 170);
    serveYahoo({ fixture: aaplChart, price: 160, regularMarketTime: seconds(SEED_AT) - 60 });
    await runAt(SEED_AT);
    const marketTime = "2026-12-08T15:04:00.000Z";
    serveYahoo({ fixture: aaplChart, price: 178.72, regularMarketTime: seconds(marketTime) });

    const result = await runAt(CHECK_AT);

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "AAPL price_crosses_above at $178.72. As of 2026-12-08 10:04 ET (market open).",
    );
    expect(event.providerDataAt).toBe(marketTime);
    expect(service.listAlertRules()[0].lastObservedJson).toMatchObject({
      providerDataAt: marketTime,
      currency: "USD",
    });
    expect(result.lines.find((line) => line.startsWith("TRIGGERED"))).toContain(
      "As of 2026-12-08 10:04 ET (market open).",
    );
  });

  it("still fires on a Yahoo price with no market time and says its age is unknown", async () => {
    addPriceRule("AAPL", "USD", 170);
    serveYahoo({ fixture: aaplChart, price: 160 });
    await runAt(SEED_AT);
    serveYahoo({ fixture: aaplChart, price: 178.72 });

    const result = await runAt(CHECK_AT);

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "AAPL price_crosses_above at $178.72. Price time unknown: the provider reported no market time, so this may not be a live price.",
    );
    // The fetch time must never be stored as the price time.
    expect(event.providerDataAt).toBeNull();
    expect(service.listAlertRules()[0].lastObservedJson).toMatchObject({ providerDataAt: null });
  });

  it("still fires on a stale Yahoo price and says it is not a live quote", async () => {
    addPriceRule("AAPL", "USD", 170);
    const fridayClose = seconds("2026-12-04T21:00:00.000Z");
    serveYahoo({ fixture: aaplChart, price: 160, regularMarketTime: fridayClose });
    await runAt(SEED_AT);
    serveYahoo({ fixture: aaplChart, price: 178.72, regularMarketTime: fridayClose });

    const result = await runAt(CHECK_AT);

    expect(result.triggered).toBe(1);
    expect(service.listAlertEvents()[0].message).toBe(
      "AAPL price_crosses_above at $178.72. Last available price as of 2026-12-04. This is not a live quote.",
    );
  });

  it("says a delayed TradingView price has an unknown market time", async () => {
    addPriceRule("AAPL", "USD", 170, true);
    const serveTradingView = (close: number) => {
      const response = structuredClone(tradingViewFixture);
      response.symbols[0].f[1] = close;
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(response)));
    };
    serveTradingView(160);
    await runAt(SEED_AT);
    serveTradingView(190.5);

    const result = await runAt(CHECK_AT);

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.sourceProvider).toBe("tradingview");
    expect(event.message).toBe(
      "AAPL price_crosses_above at $190.50. Price time unknown: the provider reported no market time (typically ~15m delayed), so this may not be a live price.",
    );
    expect(event.providerDataAt).toBeNull();
  });

  it("prints a London price in pounds, not dollars", async () => {
    addPriceRule("VOD.L", "GBP", 1);
    const marketTime = seconds("2026-12-08T14:59:00.000Z");
    serveYahoo({ fixture: vodChart, price: 0.95, regularMarketTime: marketTime - 60 });
    await runAt(SEED_AT);
    serveYahoo({ fixture: vodChart, price: 1.08, regularMarketTime: marketTime });

    const result = await runAt(CHECK_AT);

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.message).toMatch(/^VOD\.L price_crosses_above at GBP 1\.08\. /);
    expect(event.message).not.toContain("$");
    expect(service.listAlertRules()[0].lastObservedJson).toMatchObject({ currency: "GBP" });
  });

  it("prints an SMA spread in the instrument's currency and dates it by the latest bar", async () => {
    const instrument = service.upsertInstrumentRecord({
      symbol: "VOD.L",
      assetType: "equity",
      name: "Vodafone",
      exchange: "LSE",
      currency: "GBp",
      provider: "yahoo",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: instrument.id,
      conditionType: "sma_cross",
      conditionVersion: ALERT_CONDITION_VERSION,
      condition: smaCross(1, 2, "above"),
      timeframe: "1d",
      cooldownSeconds: 0,
    });
    let closes = [1.1, 1.0];
    const bars = () =>
      closes.map((close, index) => ({
        date: `2026-12-0${index + 7}`,
        open: close,
        high: close,
        low: close,
        close,
        volume: 1_000,
      }));
    const providers = {
      getTradingViewQuotes: vi.fn(),
      getYahooQuote: vi.fn(),
      getHistory: vi.fn(async () => ({
        bars: bars(),
        venue: { exchangeTimezone: "Europe/London" },
        currency: "GBP",
      })),
    };
    await runAlertChecks(service, {
      triggerType: "heartbeat",
      now: SEED_AT,
      providers,
      providerBudget: budget,
    });
    closes = [1.0, 1.2];

    const result = await runAlertChecks(service, {
      triggerType: "heartbeat",
      now: CHECK_AT,
      providers,
      providerBudget: budget,
    });

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "VOD.L fast SMA crossed above slow SMA at +GBP 0.10. As of 2026-12-08 (market session unknown).",
    );
  });

  it("dates a Sydney bar by Sydney's session date, though Yahoo stamps it the UTC day before", async () => {
    const instrument = service.upsertInstrumentRecord({
      symbol: "BHP.AX",
      assetType: "equity",
      name: "BHP Group",
      exchange: "ASX",
      currency: "AUD",
      provider: "yahoo",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: instrument.id,
      conditionType: "sma_cross",
      conditionVersion: ALERT_CONDITION_VERSION,
      condition: smaCross(1, 2, "above"),
      timeframe: "1d",
      cooldownSeconds: 0,
    });
    const seeded = structuredClone(bhpHistory);
    // Seed with the last close below the one before it, so the check crosses.
    seeded.chart.result[0].indicators.quote[0].close[4] = 57;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(seeded)));
    await runAt("2026-12-10T05:30:00.000Z");
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(bhpHistory)));

    // 17:00 in Sydney on Thursday 2026-12-10, after the close.
    const result = await runAt("2026-12-10T06:00:00.000Z");

    expect(result.triggered).toBe(1);
    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "BHP.AX fast SMA crossed above slow SMA at +AUD 0.47. As of 2026-12-10 (market closed).",
    );
  });

  it("gives no date for a history bar whose exchange timezone is unknown", async () => {
    const instrument = service.upsertInstrumentRecord({
      symbol: "BHP.AX",
      assetType: "equity",
      name: "BHP Group",
      exchange: "ASX",
      currency: "AUD",
      provider: "yahoo",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: instrument.id,
      conditionType: "sma_cross",
      conditionVersion: ALERT_CONDITION_VERSION,
      condition: smaCross(1, 2, "above"),
      timeframe: "1d",
      cooldownSeconds: 0,
    });
    const withoutTimezone = (lastClose: number) => {
      const chart = structuredClone(bhpHistory) as { chart: { result: any[] } };
      delete chart.chart.result[0].meta.exchangeTimezoneName;
      chart.chart.result[0].indicators.quote[0].close[4] = lastClose;
      return chart;
    };
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(withoutTimezone(57))));
    await runAt("2026-12-10T05:30:00.000Z");
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(withoutTimezone(58.735))));

    await runAt("2026-12-10T06:00:00.000Z");

    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "BHP.AX fast SMA crossed above slow SMA at +AUD 0.47. Price time unknown: the provider reported no market time, so this may not be a live price.",
    );
  });

  it("uses the history's own currency and session for an instrument saved without a currency", async () => {
    const instrument = service.upsertInstrumentRecord({
      symbol: "AAPL",
      assetType: "equity",
      name: "Apple",
      exchange: null,
      currency: null,
      provider: "yahoo",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: instrument.id,
      conditionType: "sma_cross",
      conditionVersion: ALERT_CONDITION_VERSION,
      condition: smaCross(1, 2, "above"),
      timeframe: "1d",
      cooldownSeconds: 0,
    });
    let closes = [101, 100];
    const providers = {
      getTradingViewQuotes: vi.fn(),
      getYahooQuote: vi.fn(),
      getHistory: vi.fn(async () => ({
        bars: closes.map((close, index) => ({
          date: `2026-12-0${index + 7}`,
          open: close,
          high: close,
          low: close,
          close,
          volume: 1_000,
        })),
        venue: { exchangeTimezone: "America/New_York" },
        currency: "USD",
      })),
    };
    await runAlertChecks(service, {
      triggerType: "heartbeat",
      now: SEED_AT,
      providers,
      providerBudget: budget,
    });
    closes = [100, 102];

    await runAlertChecks(service, {
      triggerType: "heartbeat",
      now: CHECK_AT,
      providers,
      providerBudget: budget,
    });

    const [event] = service.listAlertEvents();
    expect(event.message).toBe(
      "AAPL fast SMA crossed above slow SMA at +$1.00. As of 2026-12-08 ET (market open).",
    );
  });
});
