import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { runWithAbortSignal } from "../../../src/infra/abort-context.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { lseCacheKey } from "../../../src/providers/lse-transport.js";
import { computeDCF, dcfTool } from "../../../src/tools/fundamentals/dcf.js";
import type { FinancialStatement } from "../../../src/types/fundamentals.js";
import balanceFixture from "../../fixtures/alphavantage/AAPL-balance-sheet.json";
import cashFlowFixture from "../../fixtures/alphavantage/AAPL-cash-flow.json";
import earningsFixture from "../../fixtures/alphavantage/AAPL-earnings.json";
import incomeFixture from "../../fixtures/alphavantage/AAPL-income-statement.json";
import lseBalance from "../../fixtures/lse/financial-reports-AAPL-balance.json";
import lseCashflow from "../../fixtures/lse/financial-reports-AAPL-cashflow.json";
import lseIncome from "../../fixtures/lse/financial-reports-AAPL-income.json";
import quoteFixture from "../../fixtures/yahoo/AAPL-quote.json";
import eurUsdFixture from "../../fixtures/yahoo/EURUSD-fx.json";
import gbpUsdFixture from "../../fixtures/yahoo/GBPUSD-fx.json";
import vodChartFixture from "../../fixtures/yahoo/VOD.L-quote.json";
import vodV7QuoteFixture from "../../fixtures/yahoo/VOD.L-v7-quote.json";
import yahooFundamentals from "../../fixtures/yahoo-finance2/fundamentals-timeseries-AAPL.json";
import { lseCsvResponse, lseUsageFixture } from "../../support/lse.js";
import { tempDir } from "../../support/temp-dir.js";
import { firstText } from "../../support/tool-text.js";

const yahooQuote = vi.hoisted(() => vi.fn());

vi.mock("yahoo-finance2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yahoo-finance2")>();
  return {
    ...actual,
    default: class extends actual.default {
      constructor(...args: ConstructorParameters<typeof actual.default>) {
        super(...args);
        Object.assign(this, { quote: yahooQuote });
      }
    },
  };
});

describe("computeDCF", () => {
  const baseParams = {
    freeCashFlow: 1_000_000_000, // $1B FCF
    growthRate: 0.1, // 10% growth
    discountRate: 0.1, // 10% WACC
    terminalGrowth: 0.03, // 3% terminal growth
    years: 5,
    netDebt: 0,
    sharesOutstanding: 1_000_000_000, // 1B shares
  };

  it("computes intrinsic value per share", () => {
    const result = computeDCF(baseParams);
    // Growth equals the discount rate, so each of the five mid-year PVs is
    // sqrt(1.1) per share, and so is the growth left in the terminal value once
    // it is discounted 4.5 years.
    expect(result.intrinsicValue).toBeCloseTo(Math.sqrt(1.1) * (5 + 1.03 / 0.07), 8);
  });

  it("projected cash flows grow at the specified rate", () => {
    const result = computeDCF(baseParams);
    expect(result.projectedCashFlows).toHaveLength(5);
    // Year 1 FCF should be baseParams.freeCashFlow * (1 + growthRate)
    expect(result.projectedCashFlows[0].fcf).toBeCloseTo(baseParams.freeCashFlow * 1.1, 0);
    // Year 2 should compound
    expect(result.projectedCashFlows[1].fcf).toBeCloseTo(baseParams.freeCashFlow * 1.1 ** 2, 0);
  });

  it("present values use mid-year convention discounting", () => {
    const result = computeDCF(baseParams);
    for (const cf of result.projectedCashFlows) {
      const expected = cf.fcf / (1 + baseParams.discountRate) ** (cf.year - 0.5);
      expect(cf.presentValue).toBeCloseTo(expected, 0);
    }
  });

  it.each([1, 5, 10])("equals a year-by-year sum far past the %i-year forecast", (years) => {
    const { freeCashFlow, growthRate, discountRate, terminalGrowth } = baseParams;
    let fcf = freeCashFlow;
    let summed = 0;
    for (let year = 1; year <= 3000; year++) {
      fcf *= 1 + (year <= years ? growthRate : terminalGrowth);
      summed += fcf / (1 + discountRate) ** (year - 0.5);
    }
    const result = computeDCF({ ...baseParams, years });
    expect(result.enterpriseValue / summed).toBeCloseTo(1, 10);
  });

  describe("fading growth", () => {
    const rates = (params: Partial<Parameters<typeof computeDCF>[0]>) =>
      computeDCF({ ...baseParams, fadeGrowth: true, ...params }).projectedCashFlows.map((year) =>
        Number(year.growthRate.toFixed(10)),
      );

    it("moves evenly from the starting rate in year 1 to terminal growth in the last year", () => {
      expect(rates({ growthRate: 0.15 })).toEqual([0.15, 0.12, 0.09, 0.06, 0.03]);
      expect(rates({ growthRate: 0.15, years: 2 })).toEqual([0.15, 0.03]);
    });

    it("rises when the starting rate is below terminal growth", () => {
      expect(rates({ growthRate: 0.02 })).toEqual([0.02, 0.0225, 0.025, 0.0275, 0.03]);
    });

    it("uses the starting rate when only one year is projected", () => {
      expect(rates({ growthRate: 0.15, years: 1 })).toEqual([0.15]);
    });

    it("compounds the yearly rates and equals a year-by-year sum", () => {
      const result = computeDCF({ ...baseParams, growthRate: 0.15, fadeGrowth: true });
      let fcf = baseParams.freeCashFlow;
      let summed = 0;
      for (let year = 1; year <= 3000; year++) {
        fcf *= 1 + ([0.15, 0.12, 0.09, 0.06][year - 1] ?? 0.03);
        summed += fcf / 1.1 ** (year - 0.5);
      }
      expect(result.enterpriseValue / summed).toBeCloseTo(1, 10);
      expect(result.assumptions).toMatchObject({ growthRate: 0.15, finalGrowthRate: 0.03 });
    });

    it("fades every row of the sensitivity table the same way", () => {
      const params = { ...baseParams, growthRate: 0.15, fadeGrowth: true };
      const { intrinsicValue, sensitivityTable } = computeDCF(params);
      expect(sensitivityTable[12]!.intrinsicValue).toBeCloseTo(intrinsicValue, 8);
      expect(sensitivityTable[24]!.intrinsicValue).toBeCloseTo(
        computeDCF({ ...params, growthRate: 0.17, discountRate: 0.12 }).intrinsicValue,
        8,
      );
    });
  });

  it("subtracts net debt from enterprise value", () => {
    const withDebt = computeDCF({ ...baseParams, netDebt: 500_000_000 });
    const noDebt = computeDCF(baseParams);
    // $500M of debt over 1B shares lowers the value by $0.50 a share.
    expect(withDebt.intrinsicValue).toBeCloseTo(noDebt.intrinsicValue - 0.5, 8);
  });

  it("builds a sensitivity table", () => {
    const result = computeDCF(baseParams);
    expect(result.sensitivityTable).toHaveLength(25);
    // The table has its own copy of the formula; the centre cell must agree.
    const centre = result.sensitivityTable[12];
    expect(centre.growthRate).toBeCloseTo(baseParams.growthRate, 10);
    expect(centre.discountRate).toBeCloseTo(baseParams.discountRate, 10);
    expect(centre.intrinsicValue).toBeCloseTo(result.intrinsicValue, 8);
  });

  it("keeps negative growth in the sensitivity table", () => {
    const { intrinsicValue, sensitivityTable } = computeDCF({ ...baseParams, growthRate: -0.05 });
    const growthRates = [...new Set(sensitivityTable.map((entry) => entry.growthRate))];
    expect(growthRates.map((g) => Number(g.toFixed(2)))).toEqual([
      -0.07, -0.06, -0.05, -0.04, -0.03,
    ]);
    const base = sensitivityTable.find(
      (entry) =>
        Math.abs(entry.growthRate + 0.05) < 1e-9 &&
        Math.abs(entry.discountRate - baseParams.discountRate) < 1e-9,
    );
    expect(base?.intrinsicValue).toBeCloseTo(intrinsicValue, 6);
  });

  it("higher growth rate produces higher intrinsic value", () => {
    const low = computeDCF({ ...baseParams, growthRate: 0.05 });
    const high = computeDCF({ ...baseParams, growthRate: 0.15 });
    expect(high.intrinsicValue).toBeGreaterThan(low.intrinsicValue);
  });

  it("higher discount rate produces lower intrinsic value", () => {
    const low = computeDCF({ ...baseParams, discountRate: 0.08 });
    const high = computeDCF({ ...baseParams, discountRate: 0.12 });
    expect(low.intrinsicValue).toBeGreaterThan(high.intrinsicValue);
  });

  it("warns when terminal value exceeds 85% of enterprise value", () => {
    // Low growth + low discount → terminal value dominates
    const result = computeDCF({
      ...baseParams,
      growthRate: 0.02,
      discountRate: 0.06,
      terminalGrowth: 0.03,
    });
    expect(result.warnings.some((w: string) => w.toLowerCase().includes("terminal value"))).toBe(
      true,
    );
  });

  it("warns when terminal growth approaches discount rate", () => {
    const result = computeDCF({
      ...baseParams,
      discountRate: 0.06,
      terminalGrowth: 0.05, // Only 1% spread
    });
    expect(result.warnings.some((w: string) => w.toLowerCase().includes("terminal growth"))).toBe(
      true,
    );
  });

  it("rejects a terminal growth rate at or above the discount rate", () => {
    expect(() => computeDCF({ ...baseParams, terminalGrowth: baseParams.discountRate })).toThrow(
      /Gordon Growth|terminal growth/i,
    );
    expect(() => computeDCF({ ...baseParams, terminalGrowth: 0.12 })).toThrow(
      /Gordon Growth|terminal growth/i,
    );
  });

  it("adds net cash to equity value instead of clamping it away", () => {
    const netCash = computeDCF({ ...baseParams, netDebt: -500_000_000 });
    const neutral = computeDCF({ ...baseParams, netDebt: 0 });
    expect(netCash.intrinsicValue).toBeCloseTo(
      neutral.intrinsicValue + 500_000_000 / baseParams.sharesOutstanding,
      2,
    );
  });
});

// ---------------------------------------------------------------------------
// compute_dcf tool — drives the registered tool through the real providers
// (Alpha Vantage / LSE / Yahoo), wrapProvider, cache, and rate limiter using
// fixture HTTP responses. No provider module is mocked. This follows the
// tests/AGENTS.md convention of mocking globalThis.fetch with fixture JSON.
// ---------------------------------------------------------------------------

const AV_FINANCIALS_KEY = "av:financials:AAPL";
const YAHOO_FINANCIALS_KEY = "yahoo:financials:AAPL";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function lseIncomeWithoutStatementShares(): typeof lseIncome {
  return lseIncome.map((row) => {
    const data = JSON.parse(row.data) as Record<string, unknown>;
    delete data.weightedAverageShsOut;
    return { ...row, data: JSON.stringify(data) };
  }) as typeof lseIncome;
}

const staleStatement: FinancialStatement = {
  fiscalDate: "2025-09-27",
  revenue: 416_161_000_000,
  grossProfit: 195_201_000_000,
  operatingIncome: 133_050_000_000,
  netIncome: 112_010_000_000,
  eps: 7.49,
  totalAssets: 359_241_000_000,
  totalLiabilities: 285_508_000_000,
  totalEquity: 73_733_000_000,
  operatingCashFlow: 111_482_000_000,
  freeCashFlow: 98_767_000_000,
  totalDebt: 112_377_000_000,
  cashAndEquivalents: 35_934_000_000,
  sharesOutstanding: 14_948_500_000,
  currency: "USD",
};

interface FetchState {
  lse: "fixtures" | "fail" | "incomplete";
  av: "fixtures" | "fail" | "overview-missing";
  yahooFinancials: "fixture" | "fail";
  quote: "fixture" | "zero-price" | "zero-market-cap" | "london" | "no-currency";
  lseIncome: typeof lseIncome;
  income: typeof incomeFixture;
  balance: typeof balanceFixture;
  cashFlow: typeof cashFlowFixture;
  /** Overrides `reportedCurrency` on every Alpha Vantage statement row; null removes it. */
  avReportedCurrency?: string | null;
  /** Yahoo FX chart responses keyed by symbol; a missing symbol answers 404. */
  fx: Record<string, typeof eurUsdFixture>;
  /** Yahoo FX observation time in seconds; defaults to now. Real Yahoo FX meta has no market state. */
  fxObservedAt?: number;
  calls: string[];
}

function withReportedCurrency<T extends { annualReports: Array<Record<string, unknown>> }>(
  fixture: T,
): T {
  if (state.avReportedCurrency === undefined) return fixture;
  const copy = structuredClone(fixture);
  for (const report of copy.annualReports) {
    if (state.avReportedCurrency === null) delete report.reportedCurrency;
    else report.reportedCurrency = state.avReportedCurrency;
  }
  return copy;
}

let state: FetchState;
let openCandleHome: string;

function handleFetch(input: RequestInfo | URL): Promise<Response> {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  state.calls.push(url);

  // yahoo-finance2's optional version notice hits the npm registry.
  if (url.includes("registry.npmjs.org"))
    return Promise.resolve(jsonResponse({ version: "4.0.2" }));

  if (url.includes("query1.finance.yahoo.com/ws/fundamentals-timeseries")) {
    if (state.yahooFinancials === "fail") return Promise.resolve(jsonResponse({}, 500));
    return Promise.resolve(jsonResponse(yahooFundamentals));
  }

  const chartSymbol = /\/v8\/finance\/chart\/([^?]+)/.exec(url)?.[1];
  if (chartSymbol && decodeURIComponent(chartSymbol).endsWith("=X")) {
    const fixture = state.fx[decodeURIComponent(chartSymbol)];
    if (!fixture) return Promise.resolve(jsonResponse({}, 404));
    const fresh = structuredClone(fixture);
    const meta = fresh.chart.result[0]!.meta as { regularMarketTime: number; marketState?: string };
    meta.regularMarketTime = state.fxObservedAt ?? Math.floor(Date.now() / 1000);
    if (state.fxObservedAt !== undefined) delete meta.marketState;
    return Promise.resolve(jsonResponse(fresh));
  }

  if (url.includes("/v8/finance/chart/")) {
    if (state.quote === "london") return Promise.resolve(jsonResponse(vodChartFixture));
    const quote = structuredClone(quoteFixture);
    if (state.quote === "zero-price") quote.chart.result[0].meta.regularMarketPrice = 0;
    if (state.quote === "no-currency")
      delete (quote.chart.result[0].meta as { currency?: string }).currency;
    return Promise.resolve(jsonResponse(quote));
  }

  if (url.includes("www.alphavantage.co")) {
    const fn = new URL(url).searchParams.get("function");
    if (fn === "OVERVIEW") {
      if (state.av === "overview-missing") return Promise.resolve(jsonResponse({}));
      return Promise.resolve(
        jsonResponse({ Symbol: "AAPL", Name: "Apple Inc.", MarketCapitalization: "3000000000000" }),
      );
    }
    if (state.av === "fail") return Promise.resolve(jsonResponse({}, 400));
    if (fn === "EARNINGS") return Promise.resolve(jsonResponse(earningsFixture));
    if (fn === "INCOME_STATEMENT")
      return Promise.resolve(jsonResponse(withReportedCurrency(state.income)));
    if (fn === "BALANCE_SHEET")
      return Promise.resolve(jsonResponse(withReportedCurrency(state.balance)));
    if (fn === "CASH_FLOW")
      return Promise.resolve(jsonResponse(withReportedCurrency(state.cashFlow)));
  }

  if (url.includes("download.londonstrategicedge.com")) {
    if (new URL(url).pathname === "/v3/usage")
      return Promise.resolve(jsonResponse(lseUsageFixture));
    if (state.lse === "fail")
      return Promise.resolve(
        jsonResponse({ code: "data-unavailable", message: "Unavailable" }, 404),
      );
    return Promise.resolve(
      lseCsvResponse(
        state.lse === "incomplete"
          ? state.lseIncome
          : [...state.lseIncome, ...lseBalance, ...lseCashflow],
      ),
    );
  }

  if (url.includes("fc.yahoo.com") || url.includes("getcrumb")) {
    return Promise.resolve(jsonResponse({}, 500));
  }

  return Promise.resolve(jsonResponse({ error: `unexpected fetch: ${url}` }, 404));
}

function toolDetails(result: { details?: any }): any {
  return result.details;
}

describe("compute_dcf tool (real providers over fixture HTTP)", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("alphavantage", 1000, 1000);
    rateLimiter.configure("lse", 1000, 1000);
    openCandleHome = tempDir("opencandle-dcf-");
    vi.stubEnv("OPENCANDLE_HOME", openCandleHome);
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    state = {
      lse: "fixtures",
      av: "fixtures",
      yahooFinancials: "fixture",
      quote: "fixture",
      lseIncome,
      income: structuredClone(incomeFixture),
      balance: structuredClone(balanceFixture),
      cashFlow: structuredClone(cashFlowFixture),
      fx: {},
      calls: [],
    };
    vi.stubGlobal("fetch", vi.fn(handleFetch));
    yahooQuote.mockReset();
    yahooQuote.mockImplementation(async () =>
      state.quote === "zero-market-cap"
        ? { financialCurrency: "USD" }
        : { marketCap: 2_780_000_000_000, financialCurrency: "USD" },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigCache();
    cache.clear();
  });

  function alphavantageCalled(): boolean {
    return state.calls.some((url) => url.includes("www.alphavantage.co"));
  }

  function yahooFinancialsCalled(): boolean {
    return state.calls.some((url) => url.includes("fundamentals-timeseries"));
  }

  function overviewCalled(): boolean {
    return state.calls.some(
      (url) => url.includes("www.alphavantage.co") && url.includes("OVERVIEW"),
    );
  }

  function callIndex(fragment: string): number {
    return state.calls.findIndex((url) => url.includes(fragment));
  }

  it("uses the fresh LSE statement set without calling Alpha Vantage or Yahoo statements", async () => {
    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: London Strategic Edge");
    expect(toolDetails(result)).not.toBeNull();
    expect(alphavantageCalled()).toBe(false);
    expect(yahooFinancialsCalled()).toBe(false);
  });

  it("says free cash flow is unavailable when the source omits capital expenditure", async () => {
    state.lse = "fail";
    state.cashFlow.annualReports[0].capitalExpenditures = "None";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("free cash flow is unavailable");
    expect(firstText(result)).toContain("Alpha Vantage");
    expect(firstText(result)).not.toContain("negative or zero");
    expect(toolDetails(result)).toBeNull();
  });

  it("derives shares from the quote market cap without calling the Alpha Vantage overview", async () => {
    state.lseIncome = lseIncomeWithoutStatementShares();

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: London Strategic Edge");
    expect(toolDetails(result)?.currentPrice).toBe(178.72);
    expect(Number.isFinite(toolDetails(result)?.intrinsicValue)).toBe(true);
    expect(overviewCalled()).toBe(false);
  });

  it("uses financial-statement shares when the quote market cap is unavailable", async () => {
    state.quote = "zero-market-cap";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(toolDetails(result)).not.toBeNull();
    expect(firstText(result)).toContain("Financial statements source: London Strategic Edge");
    expect(overviewCalled()).toBe(false);
  });

  it("falls through an unavailable LSE to Alpha Vantage and then to Yahoo", async () => {
    state.lse = "fail";
    state.av = "fail";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: Yahoo Finance");
    expect(toolDetails(result)).not.toBeNull();
    expect(callIndex("download.londonstrategicedge.com")).toBeGreaterThanOrEqual(0);
    expect(callIndex("www.alphavantage.co")).toBeGreaterThan(
      callIndex("download.londonstrategicedge.com"),
    );
    expect(callIndex("fundamentals-timeseries")).toBeGreaterThan(callIndex("www.alphavantage.co"));
  });

  it("treats an LSE statement set with no complete statements as unavailable and falls back to Alpha Vantage", async () => {
    state.lse = "incomplete";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: Alpha Vantage");
    expect(toolDetails(result)).not.toBeNull();
  });

  it("reaches Yahoo financial statements when no Alpha Vantage key is configured", async () => {
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "");
    resetConfigCache();
    state.lse = "fail";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: Yahoo Finance");
    expect(alphavantageCalled()).toBe(false);
  });

  it("falls back to fresh Yahoo financial statements when Alpha Vantage returns stale cache", async () => {
    state.lse = "fail";
    state.av = "fail";
    cache.set(AV_FINANCIALS_KEY, [staleStatement], -1);

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Financial statements source: Yahoo Finance");
    expect(toolDetails(result)).not.toBeNull();
  });

  it("refuses stale Alpha Vantage financial statements when no fresh Yahoo fallback is available", async () => {
    state.lse = "fail";
    state.av = "fail";
    state.yahooFinancials = "fail";
    cache.set(AV_FINANCIALS_KEY, [staleStatement], -1);

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Alpha Vantage: stale cached financial statements");
    expect(firstText(result)).toMatch(/from \d{4}-\d{2}-\d{2}T/);
    expect(firstText(result)).not.toContain("Intrinsic Value:");
    expect(toolDetails(result)).toBeNull();
  });

  it("refuses the stale-only statement chain after LSE, Alpha Vantage, and Yahoo are all stale", async () => {
    state.lse = "fail";
    state.av = "fail";
    state.yahooFinancials = "fail";
    cache.set(
      lseCacheKey("financial_reports", {
        dataset: "financial_reports",
        symbol: "AAPL",
        format: "csv",
      }),
      [...lseIncome, ...lseBalance, ...lseCashflow],
      -1,
    );
    cache.set(AV_FINANCIALS_KEY, [staleStatement], -1);
    cache.set(YAHOO_FINANCIALS_KEY, [staleStatement], -1);

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("Yahoo Finance returned stale cached financial statements");
    expect(firstText(result)).toMatch(/from \d{4}-\d{2}-\d{2}T/);
    expect(firstText(result)).not.toContain("Intrinsic Value:");
    expect(toolDetails(result)).toBeNull();
  });

  // BRK-B's statement counts class A shares and an ADR's counts ordinary shares,
  // while the quote prices another unit. Market cap over price is in the quoted unit.
  it.each([
    ["one quoted share is many statement shares (ADR)", 463_333_333_333],
    ["one statement share is many quoted shares (BRK-B)", 4_170_000_000_000_000],
  ])("uses the quoted share's unit when %s", async (_case, marketCap) => {
    yahooQuote.mockResolvedValue({ marketCap, financialCurrency: "USD" });

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    const details = toolDetails(result);
    const quotedShares = marketCap / 178.72;
    expect(details.sharesOutstanding).toBeCloseTo(quotedShares, -3);
    expect(details.sharesBasis).toBe("market_cap");
    expect(details.intrinsicValue).toBeCloseTo(
      (details.enterpriseValue - details.netDebt) / quotedShares,
      4,
    );
    expect(details.warnings.join(" ")).toMatch(/statements count .* shares/i);
    expect(firstText(result)).toMatch(/Shares: .*market capitalization/);
  });

  it("keeps the statement share count when it roughly agrees with the market cap", async () => {
    const details = toolDetails(await dcfTool.execute("t", { symbol: "AAPL" }));

    expect(details.sharesBasis).toBe("statement");
    expect(details.warnings.join(" ")).not.toMatch(/shares/i);
  });

  it("says when the share count could not be checked against a market cap", async () => {
    state.quote = "zero-market-cap";

    const details = toolDetails(await dcfTool.execute("t", { symbol: "AAPL" }));

    expect(details.sharesBasis).toBe("statement");
    expect(details.warnings.join(" ")).toMatch(/share count .*not .*checked/i);
  });

  it("refuses a preferred share, which has no claim on the common equity value", async () => {
    state.quote = "zero-market-cap";

    const result = await dcfTool.execute("t", { symbol: "BAC-PL" });

    expect(firstText(result)).toMatch(/preferred/i);
    expect(firstText(result)).not.toContain("Intrinsic Value:");
    expect(toolDetails(result)).toBeNull();
  });

  it("gives no margin of safety when debt exceeds the enterprise value", async () => {
    state.lse = "fail";
    state.balance.annualReports[0].shortLongTermDebtTotal = "99000000000000";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    const details = toolDetails(result);
    expect(details.intrinsicValue).toBeLessThan(0);
    expect(details).toMatchObject({ marginOfSafety: null, upside: null, currencyRefusal: null });
    expect(firstText(result)).toContain("Margin of Safety: not computed");
    expect(firstText(result)).toMatch(/net debt exceeds/i);
    expect(firstText(result)).toMatch(/Net Debt: \$/);
  });

  it("requires a positive current quote price even when statement shares are available", async () => {
    state.quote = "zero-price";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toContain("DCF valuation unavailable");
    expect(firstText(result)).toContain("stock quote");
    expect(firstText(result)).not.toContain("Current Price: $0.00");
    expect(toolDetails(result)).toBeNull();
  });

  it("refuses per-share output when shares outstanding cannot be derived", async () => {
    state.lseIncome = lseIncomeWithoutStatementShares();
    state.quote = "zero-market-cap";
    state.av = "overview-missing";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(firstText(result)).toMatch(/cannot compute|shares outstanding/i);
    expect(firstText(result)).not.toContain("Intrinsic Value:");
    expect(toolDetails(result)).toBeNull();
  });

  it("labels a London current price in pounds, not dollars", async () => {
    state.quote = "london";

    const result = await dcfTool.execute("t", { symbol: "VOD.L" });

    expect(toolDetails(result)?.currentPrice).toBe(1.08);
    expect(firstText(result)).toContain("Current Price: GBP 1.08");
    expect(firstText(result)).not.toContain("Current Price: $");
  });

  describe("statement and quote currencies", () => {
    const anyUpside = /Upside\/Downside: [+-]?\d/;

    it("refuses the upside when EUR statements meet a GBP quote and no FX rate is available", async () => {
      state.lse = "fail";
      state.avReportedCurrency = "EUR";
      state.quote = "london";

      const result = await dcfTool.execute("t", { symbol: "VOD.L" });
      const text = firstText(result);

      expect(text).toContain("Current Price: GBP 1.08");
      expect(text).toMatch(/Intrinsic Value: EUR \d/);
      expect(text).toContain("Free Cash Flow: EUR ");
      expect(text).not.toMatch(anyUpside);
      expect(text).not.toMatch(/Margin of Safety: [+-]?\d/);
      expect(text).toContain("statements report in EUR and the quote is in GBP");
      expect(text).toContain("no current EUR→GBP exchange rate was available");
      expect(text).toContain(
        "Do not convert these values with an exchange rate from any other source, including web search or memory",
      );
      expect(text).toContain("give no converted intrinsic value, price target, or rating");
      expect(text).not.toContain("$");
      expect(toolDetails(result)).toMatchObject({
        currency: "EUR",
        priceCurrency: "GBP",
        upside: null,
        marginOfSafety: null,
        currencyRefusal: {
          symbol: "VOD.L",
          statementCurrency: "EUR",
          priceCurrency: "GBP",
          reason:
            "Alpha Vantage statements report in EUR and the quote is in GBP, and no current EUR→GBP exchange rate was available",
          code: expect.stringContaining("404"),
        },
      });
    });

    it("converts EUR intrinsic value to GBP with Yahoo FX before comparing it with a GBP quote", async () => {
      state.lse = "fail";
      state.avReportedCurrency = "EUR";
      state.quote = "london";
      state.fx = { "EURUSD=X": eurUsdFixture, "GBPUSD=X": gbpUsdFixture };

      const result = await dcfTool.execute("t", { symbol: "VOD.L" });
      const text = firstText(result);
      const details = toolDetails(result);
      // EURUSD 1.25 and GBPUSD 2 make 1 EUR = 0.625 GBP.
      const converted = details.intrinsicValue * 0.625;

      expect(text).toContain(
        `Intrinsic Value: EUR ${details.intrinsicValue.toFixed(2)} (GBP ${converted.toFixed(2)} at 1 EUR = 0.6250 GBP from Yahoo Finance EURUSD=X and GBPUSD=X`,
      );
      expect(text).toMatch(/Upside\/Downside: [+-]\d+\.\d%/);
      expect(text).not.toContain("Currency mismatch");
      expect(text).not.toContain("$");
      expect(details.intrinsicValueInPriceCurrency).toBeCloseTo(converted, 10);
      expect(details.upside).toBeCloseTo((converted - 1.08) / 1.08, 10);
      expect(details.marginOfSafety).toBeCloseTo((converted - 1.08) / converted, 10);
      expect(details.fx).toMatchObject({ source: "EUR", target: "GBP", rate: 0.625 });
      expect(details.currencyRefusal).toBeNull();
      expect(Math.abs(details.fx.observedAt - Date.now())).toBeLessThan(60_000);
      expect(text).toContain(`, observed ${new Date(details.fx.observedAt).toISOString()})`);
    });

    it("converts at the last FX close over the weekend and labels the close time", async () => {
      // Saturday 2026-12-05 12:00 UTC; FX last closed Friday 17:00 New York (22:00 UTC).
      vi.useFakeTimers({ now: Date.UTC(2026, 11, 5, 12, 0), toFake: ["Date"] });
      // Token buckets refill from Date.now(); restart them on the faked clock.
      for (const provider of ["yahoo", "alphavantage", "lse"])
        rateLimiter.configure(provider, 1000, 1000);
      try {
        state.lse = "fail";
        state.avReportedCurrency = "EUR";
        state.quote = "london";
        state.fx = { "EURUSD=X": eurUsdFixture, "GBPUSD=X": gbpUsdFixture };
        state.fxObservedAt = Date.UTC(2026, 11, 4, 21, 58) / 1000;

        const result = await dcfTool.execute("t", { symbol: "VOD.L" });
        const text = firstText(result);

        expect(text).toContain(", last close 2026-12-04T21:58:00.000Z)");
        expect(text).toMatch(/Upside\/Downside: [+-]\d+\.\d%/);
        expect(toolDetails(result).fx).toMatchObject({ rate: 0.625, lastSession: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuses the upside when Yahoo statements report in EUR for a GBP quote", async () => {
      state.lse = "fail";
      state.av = "fail";
      state.quote = "london";
      yahooQuote.mockResolvedValue(vodV7QuoteFixture.quoteResponse.result[0]);

      const result = await dcfTool.execute("t", { symbol: "VOD.L" });
      const text = firstText(result);

      expect(text).toContain("Financial statements source: Yahoo Finance");
      expect(text).toMatch(/Intrinsic Value: EUR \d/);
      expect(text).not.toMatch(anyUpside);
      expect(text).toContain("statements report in EUR and the quote is in GBP");
      expect(toolDetails(result)?.upside).toBeNull();
    });

    it("refuses the upside when the statements state no reporting currency", async () => {
      state.lse = "fail";
      state.avReportedCurrency = null;

      const result = await dcfTool.execute("t", { symbol: "AAPL" });
      const text = firstText(result);

      expect(text).toContain("Current Price: $178.72");
      expect(text).not.toMatch(anyUpside);
      expect(text).toContain("statements do not state a reporting currency");
      expect(toolDetails(result)).toMatchObject({
        currency: null,
        upside: null,
        currencyRefusal: {
          symbol: "AAPL",
          statementCurrency: null,
          priceCurrency: "USD",
          reason: "Alpha Vantage statements do not state a reporting currency",
          code: "unknown_statement_currency",
        },
      });
    });

    it("refuses the upside when the quote states no currency", async () => {
      state.quote = "no-currency";

      const result = await dcfTool.execute("t", { symbol: "AAPL" });
      const text = firstText(result);

      expect(text).toMatch(/Intrinsic Value: \$\d/);
      expect(text).not.toMatch(anyUpside);
      expect(text).toContain("statements report in USD and the quote states no currency");
      expect(toolDetails(result)).toMatchObject({ priceCurrency: null, upside: null });
    });

    it.each([
      ["London Strategic Edge", "fixtures", "fixtures"],
      ["Alpha Vantage", "fail", "fixtures"],
      ["Yahoo Finance", "fail", "fail"],
    ] as const)("keeps the USD upside for USD statements from %s", async (source, lse, av) => {
      state.lse = lse;
      state.av = av;

      const result = await dcfTool.execute("t", { symbol: "AAPL" });
      const text = firstText(result);
      const details = toolDetails(result);

      expect(text).toContain(`Financial statements source: ${source}`);
      expect(text).toMatch(/Intrinsic Value: \$\d/);
      expect(text).toMatch(/Upside\/Downside: [+-]\d+\.\d%/);
      expect(text).toMatch(/Margin of Safety: -?\d+\.\d%/);
      expect(text).toContain("Free Cash Flow: $");
      expect(text).not.toContain("currency");
      expect(details.currency).toBe("USD");
      expect(details.upside).toBeCloseTo((details.intrinsicValue - 178.72) / 178.72, 10);
    });

    it("labels intrinsic value and FCF in GBP when statements and quote are both GBP", async () => {
      state.lse = "fail";
      state.avReportedCurrency = "GBP";
      state.quote = "london";

      const result = await dcfTool.execute("t", { symbol: "VOD.L" });
      const text = firstText(result);
      const details = toolDetails(result);

      expect(text).toMatch(/Intrinsic Value: GBP \d/);
      expect(text).toContain("Free Cash Flow: GBP ");
      expect(text).toMatch(/Year 1 \(growth [\d.]+%\): FCF GBP [\d.]+B → PV GBP /);
      expect(text).toContain("Enterprise Value: GBP ");
      expect(text).toMatch(/Upside\/Downside: [+-]\d+\.\d%/);
      expect(text).not.toContain("$");
      expect(details.upside).toBeCloseTo((details.intrinsicValue - 1.08) / 1.08, 10);
    });
  });

  it("applies signed net debt so net cash raises the intrinsic value", async () => {
    state.lse = "fail";
    state.balance = structuredClone(balanceFixture);
    state.balance.annualReports[0].shortLongTermDebtTotal = "30000000000";
    state.balance.annualReports[0].cashAndCashEquivalentsAtCarryingValue = "90000000000";

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    // 30B debt vs 90B cash → net cash of 60B must be added.
    expect(toolDetails(result)?.netDebt).toBe(-60_000_000_000);
  });

  it("values the firm on cash flow from before interest, and says how it got there", async () => {
    state.lse = "fail";
    Object.assign(state.income.annualReports[0], {
      interestExpense: "10000000000",
      interestIncome: "4000000000",
      incomeBeforeTax: "100000000000",
      incomeTaxExpense: "20000000000",
    });
    Object.assign(state.balance.annualReports[0], { shortTermInvestments: "35000000000" });

    const result = await dcfTool.execute("t", { symbol: "AAPL", growth_rate: 0.05 });

    const details = toolDetails(result);
    // 118.254 - 9.959 reported, plus (10 - 4) x (1 - 20%).
    expect(details.assumptions.fcf).toBeCloseTo(113_095_000_000, -3);
    expect(details.netDebt).toBe(111_088_000_000 - 29_943_000_000 - 35_000_000_000);
    expect(details.fcfBasis.basis).toBe("before_interest");
    // Alpha Vantage does not say where the interest was booked.
    expect(details.warnings.join(" ")).toMatch(/Alpha Vantage does not say .*too high/);
    expect(firstText(result)).toMatch(
      /Free Cash Flow: \$113\.\d+B \(.*reported, plus .*interest expense/,
    );
    expect(firstText(result)).toMatch(/Net Debt: .*and short-term investments/);
  });

  it("omits the net debt adjustment when debt and cash fields are unavailable", async () => {
    state.lse = "fail";
    state.balance = structuredClone(balanceFixture);
    for (const report of state.balance.annualReports) {
      (report as Record<string, unknown>).shortLongTermDebtTotal = undefined;
      (report as Record<string, unknown>).cashAndCashEquivalentsAtCarryingValue = undefined;
    }

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(toolDetails(result)?.netDebt).toBe(0);
    expect(toolDetails(result)?.warnings).toContain(
      "Net debt adjustment omitted because total debt and cash equivalents were unavailable.",
    );
    expect(firstText(result)).toMatch(/Net debt adjustment omitted/i);
  });

  it("honours an explicit zero growth rate instead of estimating one", async () => {
    const result = await dcfTool.execute("t", { symbol: "AAPL", growth_rate: 0 });

    expect(firstText(result)).toContain("Growth Rate: 0.0%");
    const details = toolDetails(result);
    expect(details.assumptions.growthRate).toBe(0);
    for (const year of details.projectedCashFlows) expect(year.fcf).toBe(details.assumptions.fcf);
    expect(details.growthBasis.source).toBe("supplied");
    expect(firstText(result)).toContain("Growth basis: the growth_rate given in the request");
  });

  it("holds a supplied growth rate constant and says so", async () => {
    const result = await dcfTool.execute("t", { symbol: "AAPL", growth_rate: 0.18 });

    const { assumptions, projectedCashFlows } = toolDetails(result);
    expect(projectedCashFlows.map((year: any) => year.growthRate)).toEqual(Array(5).fill(0.18));
    expect(assumptions).toMatchObject({ growthRate: 0.18, finalGrowthRate: 0.18 });
    expect(firstText(result)).toContain(
      "Growth Rate: 18.0% in every projected year (constant, not faded), then 3.0% terminal growth",
    );
    expect(firstText(result)).toContain("growth is held constant in every row");
  });

  it.each([
    [5, "from 10.0% in year 1, falling evenly to the 3.0% terminal growth rate in year 5"],
    [1, "10.0% in the single projected year, then 3.0% terminal growth"],
  ])("states the growth path of an estimated rate over %i year(s)", async (years, path) => {
    const [latestDate] = lseIncome.map((row) => row.date).sort((a, b) => b.localeCompare(a));
    state.lseIncome = lseIncome.filter((row) => row.date === latestDate) as typeof lseIncome;

    const result = await dcfTool.execute("t", { symbol: "AAPL", projection_years: years });

    expect(firstText(result)).toContain(`Growth Rate: ${path}`);
    expect(firstText(result)).toMatch(/Year 1 \(growth 10\.0%\): FCF/);
  });

  it("states the lowest and highest value in the sensitivity table", async () => {
    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    const values = toolDetails(result).sensitivityTable.map((cell: any) => cell.intrinsicValue);
    expect(firstText(result)).toContain(
      `Range across the table: $${Math.min(...values).toFixed(0)} to $${Math.max(...values).toFixed(0)}`,
    );
  });

  it("says growth rises when the starting rate is below terminal growth", async () => {
    const result = await dcfTool.execute("t", { symbol: "AAPL", terminal_growth: 0.09 });

    expect(firstText(result)).toMatch(
      /Growth Rate: from \d\.\d% in year 1, rising evenly to the 9\.0% terminal growth rate in year 5/,
    );
  });

  it("estimates growth over every annual statement and says so", async () => {
    const byDate = lseCashflow
      .filter((row) => row.period === "FY")
      .map((row) => ({ date: row.date, fcf: Number(JSON.parse(row.data).freeCashFlow) }))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 4);
    const latest = byDate[0]!;
    const oldest = byDate.at(-1)!;
    expect(byDate.length).toBeGreaterThan(2);

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    const measured = (latest.fcf / oldest.fcf) ** (1 / (byDate.length - 1)) - 1;
    const details = toolDetails(result);
    expect(details.assumptions.growthRate).toBeCloseTo(
      Math.min(0.15, Math.max(0.02, measured)),
      10,
    );
    expect(firstText(result)).toContain(
      `Growth basis: compound annual rate of free cash flow over ${byDate.length - 1} years`,
    );
    expect(firstText(result)).toContain(oldest.date);
  });

  it("flags the default growth rate when there is no earlier year", async () => {
    const [latestDate] = lseIncome.map((row) => row.date).sort((a, b) => b.localeCompare(a));
    state.lseIncome = lseIncome.filter((row) => row.date === latestDate) as typeof lseIncome;

    const result = await dcfTool.execute("t", { symbol: "AAPL" });

    expect(toolDetails(result).assumptions.growthRate).toBe(0.1);
    expect(toolDetails(result).growthBasis.source).toBe("default");
    expect(firstText(result)).toMatch(/\*\*Warnings\*\*[\s\S]*default 10% starting growth rate/);
  });

  it("rejects an invalid terminal spread before computing", async () => {
    const result = await dcfTool.execute("t", {
      symbol: "AAPL",
      discount_rate: 0.03,
      terminal_growth: 0.05,
    });

    expect(firstText(result)).toMatch(/terminal growth.*discount rate|Gordon Growth/i);
    expect(firstText(result)).not.toContain("Intrinsic Value:");
    expect(toolDetails(result)).toBeNull();
  });

  it("leaves no unhandled rejection when Stop lands while financials and the quote are in flight", async () => {
    // Requests that carry the run's signal wait until Stop, then fail with its
    // abort reason, as a real fetch does. The LSE financials request carries
    // no signal, so it is still pending when the quote request fails.
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        if (!signal) {
          return new Promise<Response>((resolve) => setTimeout(resolve, 100)).then(() =>
            handleFetch(input),
          );
        }
        state.calls.push(String(input));
        return new Promise<Response>((_resolve, reject) => {
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }),
    );
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const run = new AbortController();
      const execution = runWithAbortSignal(run.signal, () =>
        dcfTool.execute("t", { symbol: "AAPL" }),
      );
      const outcome = execution.then(
        () => "resolved",
        (error: Error) => error.name,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      run.abort();

      expect(await outcome).toBe("AbortError");
      // Unhandled rejections are reported after the microtask queue drains.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
      expect(state.calls.some((url) => url.includes("/v8/finance/chart/"))).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
