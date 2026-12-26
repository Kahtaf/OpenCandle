import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import {
  computeDailyReturns,
  computeMaxDrawdown,
  computeRiskMetrics,
  computeVaR,
  periodsPerYear,
  riskAnalysisTool,
} from "../../../src/tools/portfolio/risk-analysis.js";
import aaplHistory5y from "../../fixtures/yahoo/AAPL-history-5y.json";
import bpHistory1y from "../../fixtures/yahoo/BP.L-history-1y.json";
import btcHistory1y from "../../fixtures/yahoo/BTC-USD-history-1y.json";
import sgovHistory1y from "../../fixtures/yahoo/SGOV-history-1y.json";

describe("computeDailyReturns", () => {
  it("returns empty for single price", () => {
    expect(computeDailyReturns([100])).toHaveLength(0);
  });

  it("skips returns whose previous close is zero", () => {
    const returns = computeDailyReturns([100, 0, 110]);
    expect(returns).toEqual([-1]);
  });
});

describe("computeMaxDrawdown", () => {
  it("computes max drawdown from peak", () => {
    // Peak at 200, drops to 100 = 50% drawdown
    const prices = [100, 150, 200, 150, 100, 120];
    const dd = computeMaxDrawdown(prices);
    expect(dd).toBeCloseTo(0.5, 5); // 50%
  });

  it("returns 0 for strictly ascending prices", () => {
    const prices = [100, 110, 120, 130, 140];
    expect(computeMaxDrawdown(prices)).toBe(0);
  });

  it("does not produce NaN when the first close is zero", () => {
    expect(computeMaxDrawdown([0, 100, 90])).toBeCloseTo(0.1, 12);
  });
});

describe("computeVaR", () => {
  it("returns value at specified confidence level", () => {
    // 20 returns, 5% confidence = index 1 (sorted ascending)
    const returns = Array.from({ length: 20 }, (_, i) => (i - 10) / 100);
    // sorted: -0.10, -0.09, ..., 0.09
    const var95 = computeVaR(returns, 0.05);
    expect(var95).toBeCloseTo(0.09, 2); // abs of returns[1] = -0.09
  });

  it("reports no loss when even the 5th-percentile return is a gain", () => {
    expect(computeVaR(new Array(100).fill(0.001), 0.05)).toBe(0);
  });

  it("throws on empty return sets instead of returning NaN", () => {
    expect(() => computeVaR([], 0.05)).toThrow("insufficient usable price history");
  });
});

describe("computeRiskMetrics", () => {
  it("throws when no usable returns remain after zero-close filtering", () => {
    expect(() =>
      computeRiskMetrics(
        "ZERO",
        ["2026-01-01", "2026-01-02", "2026-01-05"].map((date) => ({ date, close: 0 })),
        252,
      ),
    ).toThrow("insufficient usable price history");
  });
});

describe("riskAnalysisTool lookback window", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("fetches a 5y lookback and states the window in the header", async () => {
    const fetchMock = vi.fn(async () => Response.json(aaplHistory5y));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await riskAnalysisTool.execute("risk-5y", { symbol: "AAPL", period: "5y" });
    const text = (result.content[0] as { text: string }).text;

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("range=5y");
    expect(text.split("\n")[0]).toBe(
      "**AAPL Risk Analysis** (5y lookback: 2021-09-27 to 2026-09-25, 1305 days)",
    );
    expect(result.details?.symbol).toBe("AAPL");
  });

  it("states the default 1y lookback when no period is given", async () => {
    const fetchMock = vi.fn(async () => Response.json(aaplHistory5y));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await riskAnalysisTool.execute("risk-default", { symbol: "AAPL" });
    const text = (result.content[0] as { text: string }).text;

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("range=1y");
    expect(text.split("\n")[0]).toContain("(1y lookback:");
  });
});

function isoDates(start: string, count: number, keep: (day: Date) => boolean): string[] {
  const dates: string[] = [];
  for (let day = new Date(`${start}T00:00:00Z`); dates.length < count; ) {
    if (keep(day)) dates.push(day.toISOString().slice(0, 10));
    day = new Date(day.getTime() + 86_400_000);
  }
  return dates;
}

const weekday = (day: Date) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6;

describe("periodsPerYear", () => {
  it("uses 252 for a weekday-only series, holidays included", () => {
    const holidays = new Set([
      "2025-01-01",
      "2025-01-20",
      "2025-02-17",
      "2025-04-18",
      "2025-05-26",
    ]);
    const dates = isoDates(
      "2025-01-01",
      250,
      (day) => weekday(day) && !holidays.has(day.toISOString().slice(0, 10)),
    );
    expect(periodsPerYear(dates)).toBe(252);
  });

  it("uses 252 for the shortest weekday window the tool accepts", () => {
    expect(periodsPerYear(isoDates("2025-03-03", 30, weekday))).toBe(252);
  });

  it("uses 365 for a series with a bar every calendar day", () => {
    expect(periodsPerYear(isoDates("2025-01-01", 365, () => true))).toBe(365);
  });

  it("still uses 365 when a 24/7 series is missing a few days", () => {
    const dates = isoDates("2025-01-01", 365, () => true).filter((_, i) => i % 20 !== 7);
    expect(periodsPerYear(dates)).toBe(365);
  });
});

describe("riskAnalysisTool annualization", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("annualizes a 24/7 crypto series with 365 periods per year", async () => {
    globalThis.fetch = vi.fn(async () => Response.json(btcHistory1y)) as unknown as typeof fetch;

    const result = await riskAnalysisTool.execute("risk-btc", { symbol: "BTC-USD" });
    const text = (result.content[0] as { text: string }).text;

    // Hand-computed from the fixture closes: the compound yearly change of the first and last
    // close, and the mean and population stddev of simple daily returns × 365.
    expect(result.details?.annualizedVolatility).toBeCloseTo(0.478643, 5);
    expect(result.details?.annualizedReturn).toBeCloseTo(-0.488701, 3);
    expect(result.details?.sharpeRatio).toBeCloseTo(-1.26121, 5);
    expect(result.details?.periodsPerYear).toBe(365);
    expect(result.details?.maxDrawdown).toBeCloseTo(0.556189, 5);
    expect(result.details?.var95).toBeCloseTo(0.036212, 5);
    expect(text).toContain("Annualized with 365 periods/year");
  });

  it("keeps the 252-day results for a stock series", async () => {
    globalThis.fetch = vi.fn(async () => Response.json(aaplHistory5y)) as unknown as typeof fetch;

    const result = await riskAnalysisTool.execute("risk-aapl", { symbol: "AAPL", period: "5y" });
    const text = (result.content[0] as { text: string }).text;

    expect(result.details?.annualizedVolatility).toBeCloseTo(0.11892443676532792, 12);
    expect(result.details?.annualizedReturn).toBeCloseTo(0.166851, 5);
    expect(result.details?.sharpeRatio).toBeCloseTo(0.8915701094485307, 12);
    expect(result.details?.periodsPerYear).toBe(252);
    expect(result.details?.maxDrawdown).toBeCloseTo(0.07222016992981155, 12);
    expect(result.details?.var95).toBeCloseTo(0.012073218226665024, 12);
    expect(text).toContain("Annualized with 252 periods/year");
  });
});

// Expected figures come from a separate script over the same raw Yahoo closes and adjusted closes.
describe("riskAnalysisTool return basis", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function analyze(symbol: string, history: unknown) {
    globalThis.fetch = vi.fn(async () => Response.json(history)) as unknown as typeof fetch;
    const result = await riskAnalysisTool.execute("risk", { symbol, period: "1y" });
    return { text: (result.content[0] as { text: string }).text, details: result.details };
  }

  it("counts a Treasury bill fund's income in its return and risk figures", async () => {
    const { text, details } = await analyze("SGOV", sgovHistory1y);

    expect(details?.returnBasis).toBe("total");
    expect(details?.periodReturn).toBeCloseTo(0.037485, 5);
    expect(details?.annualizedReturn).toBeCloseTo(0.037721, 5);
    // On price alone each monthly payout looks like a loss: volatility 1.01%, drawdown 0.44%.
    expect(details?.annualizedVolatility).toBeCloseTo(0.001841, 5);
    expect(details?.maxDrawdown).toBeCloseTo(0.0001, 5);
    expect(text).toContain("total return, dividends reinvested");
    expect(text).toMatch(/Annualized Return: 3\.77% \(compound\)/);
    expect(text).not.toContain("losing money");
  });

  it("states a price-only basis where the adjusted closes cannot be used", async () => {
    // Yahoo takes pence dividends off a London listing as if they were pounds, so
    // its adjusted closes leave out nearly all of BP's dividends.
    const { text, details } = await analyze("BP.L", bpHistory1y);

    expect(details?.returnBasis).toBe("price");
    expect(details?.periodReturn).toBeCloseTo(0.319009, 5);
    expect(details?.maxDrawdown).toBeCloseTo(0.248557, 5);
    expect(text).toContain("dividends are not included");
    expect(details?.caveats.join(" ")).toContain("dividends are not included");
  });

  it("does not mix adjusted and unadjusted closes in one series", async () => {
    const partial = structuredClone(sgovHistory1y);
    partial.chart.result[0].indicators.adjclose[0].adjclose[100] = null as unknown as number;
    const { details } = await analyze("SGOV", partial);

    expect(details?.returnBasis).toBe("price");
    expect(details?.annualizedReturn).toBeCloseTo(0.000301, 5);
  });

  it("gives no verdict on money lost from a price-only figure", async () => {
    const noAdjusted = structuredClone(sgovHistory1y);
    noAdjusted.chart.result[0].indicators.adjclose[0].adjclose = [];
    const { text, details } = await analyze("SGOV", noAdjusted);

    expect(details?.sharpeRatio).toBeLessThan(0);
    expect(text).not.toMatch(/losing money|Flags:/);
  });
});
