import { describe, expect, it, vi } from "vitest";
import {
  acquirePortfolioValuation,
  assessSecurity,
  securityFromProvider,
  securityFromSnapshot,
} from "../../../src/portfolio/acquisition.js";
import { resolveFx } from "../../../src/portfolio/fx.js";

const now = Date.parse("2026-11-09T12:00:00Z"); // Monday premarket: Friday security close is eligible.
const asOf = "2026-11-06T21:00:00Z";
const lots = [
  { id: "a", symbol: "EU", quantity: 2, avgCost: 8, costCurrency: "EUR" },
  { id: "b", symbol: "US", quantity: 1, avgCost: 5, costCurrency: "USD" },
];
const leg = {
  provider: "yahoo",
  requestedSymbol: "EURUSD=X",
  returnedSymbol: "EURUSD=X",
  rawUnit: "USD",
  source: "EUR",
  target: "USD",
  rate: 1.25,
  observedAt: now,
  fetchedAt: now,
  cacheStatus: "fresh" as const,
  marketState: "REGULAR",
};
const observation = (symbol: string) => ({
  status: "ok" as const,
  price: 10,
  currency: symbol === "EU" ? "EUR" : "USD",
  asOf,
  fetchedAt: new Date(now).toISOString(),
  cached: true,
});

describe("shared acquisition contract for tracker/local/hosted consumers", () => {
  it("maps provider and GUI observations identically without resetting security time", async () => {
    const provider = (symbol: string) =>
      securityFromProvider({
        status: "ok",
        data: { ...observation(symbol) },
        timestamp: new Date(now).toISOString(),
        cached: true,
      });
    const snapshot = (symbol: string) =>
      securityFromSnapshot({ ...observation(symbol), dataAsOf: asOf });
    const run = (resolveSecurity: typeof provider) =>
      acquirePortfolioValuation({
        lots,
        reportingCurrency: "USD",
        now,
        resolveSecurity,
        resolveFx: (source, target) => resolveFx(source, target, leg, now),
      });
    const result = await run(provider);
    expect(await run(snapshot)).toEqual(result);
    expect(result.valuation).toMatchObject({
      status: "complete",
      totalValue: { amount: 35, currency: "USD" },
      totalCost: null,
      totalPnl: null,
    });
    expect(result.valuation.rows[0]?.securityObservedAt).toBe(Date.parse(asOf));
    expect(result.securities.EU?.freshness?.isStaleForSession).toBe(false);
  });
  it("preserves pair-specific unavailable FX reasons and partial accounting", async () => {
    const result = await acquirePortfolioValuation({
      lots,
      reportingCurrency: "USD",
      now,
      resolveSecurity: observation,
      resolveFx: (source, target) => ({
        status: "unavailable",
        source,
        target,
        reason: "provider_rate_limited",
      }),
    });
    expect(result.valuation).toMatchObject({
      status: "partial",
      totalValue: null,
      valuedSubtotal: { amount: 10 },
      totalPnl: null,
      excludedLotIds: ["a"],
    });
    expect(result.valuation.rows[0]).toMatchObject({
      reason: "provider_rate_limited",
      fx: { status: "unavailable", source: "EUR", target: "USD", reason: "provider_rate_limited" },
    });
    expect(result.valuation.rows[1]?.valuedAllocationPercent).toBe(100);
  });
  it.each([
    [{ ...observation("EU"), stale: true }, "stale_security_cache"],
    [{ ...observation("EU"), asOf: "2026-11-05T21:00:00Z" }, "stale_security_observation"],
    [{ ...observation("EU"), asOf: undefined }, "missing_security_timestamp"],
    [
      { status: "unavailable" as const, reason: "security_source_offline" },
      "security_source_offline",
    ],
  ])("does not let fresh FX rescue rejected security data (%s)", async (security, reason) => {
    const fx = vi.fn();
    const result = await acquirePortfolioValuation({
      lots: [lots[0]!],
      reportingCurrency: "USD",
      now,
      resolveSecurity: () => security,
      resolveFx: fx,
    });
    expect(result.valuation).toMatchObject({
      status: "unavailable",
      totalValue: null,
      valuedSubtotal: null,
    });
    expect(result.valuation.rows[0]?.reason).toBe(reason);
    expect(fx).not.toHaveBeenCalled();
  });
  it("deduplicates securities and FX pairs across repeated lots", async () => {
    const security = vi.fn(observation);
    const fx = vi.fn((source: string, target: string) => resolveFx(source, target, leg, now));
    await acquirePortfolioValuation({
      lots: [lots[0]!, { ...lots[0]!, id: "repeat" }],
      reportingCurrency: "USD",
      now,
      resolveSecurity: security,
      resolveFx: fx,
    });
    expect(security).toHaveBeenCalledTimes(1);
    expect(fx).toHaveBeenCalledTimes(1);
  });
  it("keeps equity session eligibility separate from FX age", async () => {
    const result = await acquirePortfolioValuation({
      lots: [lots[0]!],
      reportingCurrency: "USD",
      now,
      resolveSecurity: observation,
      resolveFx: (source, target) =>
        resolveFx(source, target, { ...leg, observedAt: Date.parse(asOf) }, now),
    });
    expect(result.securities.EU?.eligible).toBe(true);
    expect(result.valuation.rows[0]?.reason).toBe("stale_fx_observation");
  });
});

it("retains unavailable provider identity through security mapping", async () => {
  const source = {
    status: "unavailable" as const,
    reason: "provider_circuit_open",
    provider: "yahoo",
  };
  const result = await acquirePortfolioValuation({
    lots,
    reportingCurrency: "USD",
    now,
    resolveSecurity: () => securityFromProvider(source),
    resolveFx: vi.fn(),
  });
  expect(result.securities.EU?.observation).toEqual(source);
});

describe("security eligibility by the listing's own exchange", () => {
  // Wednesday 2026-12-09 10:00 JST (Tuesday 20:00 ET): Tokyo is trading, New York is closed.
  const tokyoMorning = Date.parse("2026-12-09T01:00:00Z");
  // Tuesday's Tokyo close, 15:30 JST.
  const tuesdayClose = "2026-12-08T06:30:00Z";
  const tokyoQuote = {
    price: 3000,
    currency: "JPY",
    asOf: tuesdayClose,
    exchangeTimezone: "Asia/Tokyo",
    regularSession: { start: "2026-12-09T00:00:00Z", end: "2026-12-09T06:30:00Z" },
    marketState: "REGULAR" as const,
  };

  it("flags yesterday's Tokyo close as stale once Tokyo trades, from a provider quote", () => {
    const security = assessSecurity(
      securityFromProvider({
        status: "ok",
        data: tokyoQuote,
        timestamp: new Date(tokyoMorning).toISOString(),
      }),
      tokyoMorning,
    );

    expect(security.freshness?.marketSession).toBe("open");
    expect(security.reason).toBe("stale_security_observation");
  });

  it("flags it the same way from a GUI snapshot quote", () => {
    const security = assessSecurity(
      securityFromSnapshot({
        status: "ok",
        price: tokyoQuote.price,
        currency: tokyoQuote.currency,
        dataAsOf: tuesdayClose,
        fetchedAt: new Date(tokyoMorning).toISOString(),
        exchangeTimezone: tokyoQuote.exchangeTimezone,
        regularSession: tokyoQuote.regularSession,
        marketState: tokyoQuote.marketState,
      }),
      tokyoMorning,
    );

    expect(security.reason).toBe("stale_security_observation");
  });

  it("never judges a non-dollar quote with no venue data by New York hours", () => {
    const security = assessSecurity(
      {
        status: "ok",
        price: 3000,
        currency: "JPY",
        asOf: tuesdayClose,
        fetchedAt: new Date(tokyoMorning).toISOString(),
      },
      tokyoMorning,
    );

    expect(security.freshness?.marketSession).toBe("unknown");
  });
});
