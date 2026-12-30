import { vi } from "vitest";
import { ALERT_CONDITION_VERSION } from "../../src/market-state/alert-conditions.js";
import type { AlertRunnerProviders } from "../../src/market-state/alert-runner.js";
import type { MarketStateService } from "../../src/market-state/service.js";

const listing = { exchange: "NMS", currency: "USD", provider: "yahoo" };
const stock = { assetType: "equity", ...listing } as const;

export const AAPL = { symbol: "AAPL", name: "Apple Inc.", ...stock };
export const MSFT = { symbol: "MSFT", name: "Microsoft Corporation", ...stock };
export const TSLA = { symbol: "TSLA", name: "Tesla, Inc.", ...stock };
export const ASTS = { symbol: "ASTS", name: "AST SpaceMobile, Inc.", ...stock };
export const VTI = {
  symbol: "VTI",
  name: "Vanguard Total Stock Market ETF",
  ...listing,
  assetType: "etf",
  exchange: "PCX",
} as const;
export const BTC_USD = {
  symbol: "BTC-USD",
  name: "Bitcoin",
  ...listing,
  assetType: "crypto",
  exchange: null,
} as const;

type RuleInput = Parameters<MarketStateService["createAlertRule"]>[0];

/** Saves an instrument and one alert rule on it, with no cooldown unless overridden. */
export function addAlert(
  service: MarketStateService,
  instrument: Parameters<MarketStateService["upsertInstrumentRecord"]>[0],
  conditionType: RuleInput["conditionType"],
  condition: RuleInput["condition"],
  overrides: Partial<RuleInput> = {},
) {
  return service.createAlertRule({
    scopeType: "instrument",
    instrumentId: service.upsertInstrumentRecord(instrument).id,
    conditionType,
    conditionVersion: ALERT_CONDITION_VERSION,
    condition,
    timeframe: conditionType === "price_crosses_above" ? "quote" : "1d",
    cooldownSeconds: 0,
    ...overrides,
  });
}

/** Alert data sources that return nothing except what the test supplies. */
export function alertProviders(
  overrides: Partial<AlertRunnerProviders> = {},
): AlertRunnerProviders {
  return {
    getTradingViewQuotes: vi.fn(),
    getYahooQuote: vi.fn(),
    getHistory: vi.fn(),
    ...overrides,
  };
}

/** Current TradingView prices for the alert runner, read each time they are asked for. */
export function tradingViewQuotes(
  price: () => number,
  extra: { dataDelayMs?: number } = {},
): AlertRunnerProviders["getTradingViewQuotes"] {
  return vi.fn(async (symbols) =>
    symbols.map((symbol) => ({
      symbol,
      value: price(),
      sourceProvider: "tradingview",
      observedAt: "2026-06-01T12:00:00.000Z",
      providerDataAt: "2026-06-01T11:45:00.000Z",
      cacheStatus: "live",
      ...extra,
    })),
  );
}
