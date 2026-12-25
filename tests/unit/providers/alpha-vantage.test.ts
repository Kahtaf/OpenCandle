import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import {
  getDailyHistory,
  getEarnings,
  getFinancials,
  getGlobalQuote,
  getOverview,
} from "../../../src/providers/alpha-vantage.js";
import balanceFixture from "../../fixtures/alphavantage/AAPL-balance-sheet.json";
import cashFlowFixture from "../../fixtures/alphavantage/AAPL-cash-flow.json";
import earningsFixture from "../../fixtures/alphavantage/AAPL-earnings.json";
import globalQuoteFixture from "../../fixtures/alphavantage/AAPL-global-quote.json";
import incomeFixture from "../../fixtures/alphavantage/AAPL-income-statement.json";
import dailyHistoryFixture from "../../fixtures/alphavantage/AAPL-time-series-daily.json";

describe("alpha-vantage provider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    // Reset rate limiter tokens so tests don't block each other
    rateLimiter.configure("alphavantage", 5, 0.083);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("getFinancials", () => {
    function mockThreeStatements() {
      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes("EARNINGS")) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(earningsFixture) });
        }
        if (url.includes("INCOME_STATEMENT")) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(incomeFixture) });
        }
        if (url.includes("BALANCE_SHEET")) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(balanceFixture) });
        }
        if (url.includes("CASH_FLOW")) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(cashFlowFixture) });
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      });
    }

    it("sources exact annual EPS rather than absent income EPS", async () => {
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("EARNINGS")
            ? {
                annualEarnings: [{ fiscalDateEnding: "2024-09-30", reportedEPS: "6.08" }],
                quarterlyEarnings: [],
              }
            : { annualReports: [{ fiscalDateEnding: "2024-09-30" }] },
      }));
      const statements = await getFinancials("AAPL", "test-key");
      expect(statements[0].eps).toBe(6.08);
    });

    it("keeps missing statement figures null and never derives free cash flow without capex", async () => {
      const row = (fields: Record<string, string>) => ({
        annualReports: [{ fiscalDateEnding: "2024-12-31", reportedCurrency: "USD", ...fields }],
      });
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
        ok: true,
        json: async () => {
          if (url.includes("EARNINGS"))
            return {
              annualEarnings: [{ fiscalDateEnding: "2024-12-31", reportedEPS: "2.5" }],
              quarterlyEarnings: [],
            };
          if (url.includes("INCOME_STATEMENT"))
            return row({ totalRevenue: "100", grossProfit: "None", netIncome: "0" });
          if (url.includes("CASH_FLOW"))
            return row({ operatingCashflow: "50", capitalExpenditures: "None" });
          return {
            annualReports: [
              { fiscalDateEnding: "2023-12-31", totalAssets: "900", shortLongTermDebtTotal: "0" },
            ],
          };
        },
      }));

      const [statement] = await getFinancials("BANK", "test-key");

      expect(statement).toMatchObject({
        revenue: 100,
        grossProfit: null,
        operatingIncome: null,
        netIncome: 0,
        totalAssets: null,
        totalLiabilities: null,
        totalEquity: null,
        operatingCashFlow: 50,
        freeCashFlow: null,
      });
      expect(statement.totalDebt).toBeUndefined();
    });

    it("keeps a reported zero debt as zero, not missing", async () => {
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("EARNINGS")
            ? {
                annualEarnings: [{ fiscalDateEnding: "2024-12-31", reportedEPS: "2.5" }],
                quarterlyEarnings: [],
              }
            : {
                annualReports: [{ fiscalDateEnding: "2024-12-31", shortLongTermDebtTotal: "0" }],
              },
      }));
      const [statement] = await getFinancials("NODEBT", "test-key");
      expect(statement.totalDebt).toBe(0);
      expect(statement.cashAndEquivalents).toBeUndefined();
    });

    it("states EPS from the currency-less earnings feed in dollars only for a plain US ticker", async () => {
      // TM's statements report in yen, but its annual EPS comes from the
      // EARNINGS endpoint, which states no currency (it is dollars per ADR).
      rateLimiter.configure("alphavantage", 1000, 1000);
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("EARNINGS")
            ? {
                annualEarnings: [{ fiscalDateEnding: "2025-03-31", reportedEPS: "26.65" }],
                quarterlyEarnings: [],
              }
            : { annualReports: [{ fiscalDateEnding: "2025-03-31", reportedCurrency: "JPY" }] },
      }));

      const [tm] = await getFinancials("TM", "test-key");
      expect(tm.currency).toBe("JPY");
      expect(tm.epsCurrency).toBe("USD");

      const [suffixed] = await getFinancials("7203.T", "test-key");
      expect(suffixed.epsCurrency).toBeNull();
    });

    it("rejects a missing quarterly earnings schema", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ unexpected: "payload" }) });
      await expect(getEarnings("AAPL", "test-key")).rejects.toThrow(/schema/i);
    });

    it("rejects earnings whose fiscal year does not match the financial statement", async () => {
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("EARNINGS")
            ? {
                annualEarnings: [{ fiscalDateEnding: "2023-09-30", reportedEPS: "6.13" }],
                quarterlyEarnings: [],
              }
            : { annualReports: [{ fiscalDateEnding: "2024-09-30" }] },
      }));
      await expect(getFinancials("AAPL", "test-key")).rejects.toThrow(
        "missing annual EPS for 2024-09-30",
      );
    });

    it("rejects an earnings row with no fiscal date", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ annualEarnings: [], quarterlyEarnings: [{ reportedEPS: "6.08" }] }),
      });
      await expect(getEarnings("AAPL", "test-key")).rejects.toThrow(
        "malformed quarterlyEarnings row",
      );
    });

    it("does not hide a revoked key behind expired earnings", async () => {
      cache.set("av:earnings:AAPL", { symbol: "AAPL", quarterly: [] }, -1);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ "Error Message": "Invalid API key" }),
      });
      await expect(getEarnings("AAPL", "revoked-key")).rejects.toThrow(
        "credential_required:alpha_vantage:stale",
      );
    });

    it("shares the earnings transport between financials and quarterly earnings", async () => {
      mockThreeStatements();
      await getFinancials("AAPL", "test-key");
      await getEarnings("AAPL", "test-key");
      expect(globalThis.fetch).toHaveBeenCalledTimes(4);
    });

    it.each(["None", "", "Infinity"])("rejects unavailable annual EPS %s", async (reportedEPS) => {
      mockThreeStatements();
      const fetchStatements = globalThis.fetch;
      globalThis.fetch = vi.fn().mockImplementation((url: string, options: RequestInit) =>
        url.includes("EARNINGS")
          ? Promise.resolve({
              ok: true,
              json: async () => ({
                quarterlyEarnings: [],
                annualEarnings: [{ fiscalDateEnding: "2024-09-30", reportedEPS }],
              }),
            })
          : fetchStatements(url, options),
      );
      await expect(getFinancials("AAPL", "test-key")).rejects.toThrow(/annual EPS/);
    });

    it("fetches income statement, balance sheet, and cash flow", async () => {
      mockThreeStatements();
      const _statements = await getFinancials("AAPL", "test-key");

      expect(globalThis.fetch).toHaveBeenCalledTimes(4);

      const urls = (globalThis.fetch as any).mock.calls.map((c: any) => c[0]);
      expect(urls.some((u: string) => u.includes("INCOME_STATEMENT"))).toBe(true);
      expect(urls.some((u: string) => u.includes("BALANCE_SHEET"))).toBe(true);
      expect(urls.some((u: string) => u.includes("CASH_FLOW"))).toBe(true);
    });

    it("merges balance sheet data into financial statements", async () => {
      mockThreeStatements();
      const statements = await getFinancials("AAPL", "test-key");

      expect(statements[0].totalAssets).toBe(364980000000);
      expect(statements[0].totalLiabilities).toBe(308030000000);
      expect(statements[0].totalEquity).toBe(56950000000);
    });

    it("merges cash flow data into financial statements", async () => {
      mockThreeStatements();
      const statements = await getFinancials("AAPL", "test-key");

      expect(statements[0].operatingCashFlow).toBe(118254000000);
      // freeCashFlow = operatingCashflow - capitalExpenditures
      expect(statements[0].freeCashFlow).toBe(118254000000 - 9959000000);
    });

    it("still includes income statement data", async () => {
      mockThreeStatements();
      const statements = await getFinancials("AAPL", "test-key");

      expect(statements[0].fiscalDate).toBe("2024-09-30");
      expect(statements[0].revenue).toBe(391035000000);
      expect(statements[0].netIncome).toBe(93736000000);
    });

    it("matches data across statements by fiscal date", async () => {
      mockThreeStatements();
      const statements = await getFinancials("AAPL", "test-key");

      // Second statement should have 2023 data
      expect(statements[1].fiscalDate).toBe("2023-09-30");
      expect(statements[1].totalAssets).toBe(352583000000);
      expect(statements[1].operatingCashFlow).toBe(110543000000);
    });

    it("uses cached result on second call", async () => {
      mockThreeStatements();
      await getFinancials("AAPL", "test-key");
      await getFinancials("AAPL", "test-key");

      // Should only fetch once (3 calls), second call uses cache
      expect(globalThis.fetch).toHaveBeenCalledTimes(4);
    });

    it("parses totalDebt and cashAndEquivalents from balance sheet", async () => {
      mockThreeStatements();
      const statements = await getFinancials("AAPL", "test-key");

      expect(statements[0].totalDebt).toBe(111088000000);
      expect(statements[0].cashAndEquivalents).toBe(29943000000);
    });

    it("throws on Alpha Vantage rate-limit payloads instead of returning empty financials", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            Note: "Thank you for using Alpha Vantage! Our standard API call frequency is 5 calls per minute.",
          }),
      });

      await expect(getFinancials("AAPL", "test-key")).rejects.toThrow("Alpha Vantage rate limited");
    });
  });

  describe("getEarnings", () => {
    it("throws on Alpha Vantage information payloads instead of returning empty earnings", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            Information:
              "Thank you for using Alpha Vantage! Our standard API call frequency is 5 calls per minute.",
          }),
      });

      await expect(getEarnings("AAPL", "test-key")).rejects.toThrow("Alpha Vantage rate limited");
    });
  });

  describe("getGlobalQuote", () => {
    it("maps GLOBAL_QUOTE response to StockQuote", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(globalQuoteFixture),
      });

      const quote = await getGlobalQuote("AAPL", "test-key");
      expect(quote.symbol).toBe("AAPL");
      expect(quote.price).toBe(186.35);
      expect(quote.change).toBe(1.35);
      expect(quote.changePercent).toBeCloseTo(0.7297);
      expect(quote.open).toBe(185.5);
      expect(quote.high).toBe(187.2);
      expect(quote.low).toBe(184.8);
      expect(quote.previousClose).toBe(185.0);
      expect(quote.volume).toBe(54321000);
      expect(quote.asOf).toBe("2026-04-03");
    });

    it("preserves GLOBAL_QUOTE latest trading day as a date-only as-of value", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            "Global Quote": {
              "01. symbol": "AAPL",
              "02. open": "190.00",
              "03. high": "192.00",
              "04. low": "189.00",
              "05. price": "191.00",
              "06. volume": "1000",
              "07. latest trading day": "2026-07-02",
              "08. previous close": "188.00",
              "09. change": "3.00",
              "10. change percent": "1.59%",
            },
          }),
      });

      const quote = await getGlobalQuote("AAPL", "test-key");

      expect(quote.asOf).toBe("2026-07-02");
    });

    it("sets zero/null for fields not in GLOBAL_QUOTE", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(globalQuoteFixture),
      });

      const quote = await getGlobalQuote("AAPL", "test-key");
      expect(quote.marketCap).toBe(0);
      expect(quote.pe).toBeNull();
      expect(quote.week52High).toBe(0);
      expect(quote.week52Low).toBe(0);
    });

    it("uses cache on second call", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(globalQuoteFixture),
      });

      await getGlobalQuote("AAPL", "test-key");
      await getGlobalQuote("AAPL", "test-key");
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("throws when a GLOBAL_QUOTE payload has no price instead of returning a zero quote", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ "Global Quote": { "01. symbol": "AAPL" } }),
      });

      await expect(getGlobalQuote("AAPL", "test-key")).rejects.toThrow(
        "Alpha Vantage: No quote data for AAPL",
      );
    });

    it("recovers a stale cached quote when a refresh fails after the TTL expires", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(globalQuoteFixture),
      });
      const fresh = await getGlobalQuote("AAPL", "test-key");

      // Expire the entry past its TTL but inside the stale limit, then break
      // the network: the user should still get the last known quote.
      cache.set("av:globalquote:AAPL", fresh, -1);
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("network down"));

      vi.useFakeTimers();
      const quote = getGlobalQuote("AAPL", "test-key");
      await vi.runAllTimersAsync();
      await expect(quote).resolves.toEqual(fresh);
    });
  });

  describe("getDailyHistory", () => {
    it("maps TIME_SERIES_DAILY response to OHLCV[]", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(dailyHistoryFixture),
      });

      const bars = await getDailyHistory("AAPL", "test-key", "1mo");
      expect(bars.length).toBe(3);
      // Sorted chronologically
      expect(bars[0].date).toBe("2026-04-01");
      expect(bars[2].date).toBe("2026-04-03");
      expect(bars[2].close).toBe(186.35);
      expect(bars[2].volume).toBe(54321000);
    });

    it("uses cache on second call", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(dailyHistoryFixture),
      });

      await getDailyHistory("AAPL", "test-key", "1mo");
      await getDailyHistory("AAPL", "test-key", "1mo");
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("returns only current-year bars for ytd ranges", async () => {
      const bar = (close: string) => ({
        "1. open": close,
        "2. high": close,
        "3. low": close,
        "4. close": close,
        "5. volume": "1000",
      });
      const currentYear = new Date().getFullYear();
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            "Time Series (Daily)": {
              [`${currentYear - 1}-12-30`]: bar("100"),
              [`${currentYear - 1}-12-31`]: bar("101"),
              [`${currentYear}-01-02`]: bar("102"),
              [`${currentYear}-01-05`]: bar("103"),
            },
          }),
      });

      const bars = await getDailyHistory("YTDTEST", "test-key", "ytd");
      expect(bars.map((b) => b.date)).toEqual([`${currentYear}-01-02`, `${currentYear}-01-05`]);
    });

    it("requests full daily history for 10y fallback ranges", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(dailyHistoryFixture),
      });

      await getDailyHistory("AAPL", "test-key", "10y");

      const url = (globalThis.fetch as any).mock.calls[0][0] as string;
      expect(url).toContain("function=TIME_SERIES_DAILY");
      expect(url).toContain("outputsize=full");
    });
  });

  describe("getOverview", () => {
    it("keeps an unreported market cap, 52-week range, and average volume null", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          Symbol: "TINY",
          MarketCapitalization: "None",
          "52WeekHigh": "None",
          "52WeekLow": "-",
        }),
      });
      expect(await getOverview("TINY", "test-key")).toMatchObject({
        marketCap: null,
        week52High: null,
        week52Low: null,
        avgVolume: null,
      });
    });

    it("does not map a price field to avgVolume", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            Symbol: "AAPL",
            Name: "Apple Inc",
            Description: "Apple Inc designs and manufactures...",
            Exchange: "NASDAQ",
            Sector: "Technology",
            Industry: "Consumer Electronics",
            MarketCapitalization: "3000000000000",
            PERatio: "30",
            ForwardPE: "28",
            EPS: "6.50",
            DividendYield: "0.005",
            Beta: "1.25",
            "52WeekHigh": "200",
            "52WeekLow": "150",
            "50DayMovingAverage": "180.50",
            ProfitMargin: "0.25",
            QuarterlyRevenueGrowthYOY: "0.08",
          }),
      });

      const overview = await getOverview("AAPL", "test-key");
      // avgVolume should NOT be 180.50 (the 50DayMovingAverage price)
      expect(overview.avgVolume).not.toBe(180.5);
    });
  });

  it.each([
    ["This is a premium endpoint", "entitlement"],
    ["Our limit is 25 requests per day. Subscribe to premium.", "rate limited"],
  ])("classifies upstream capability and quota messages %s", async (Information, category) => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ Information }) });
    await expect(getOverview("AAPL", "test-key")).rejects.toThrow(category);
  });

  describe("credential errors", () => {
    it("throws ProviderCredentialError with reason=stale on 401 from getOverview", async () => {
      const { ProviderCredentialError } = await import(
        "../../../src/providers/provider-credential-error.js"
      );
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: () => Promise.resolve("Unauthorized"),
      });

      try {
        await getOverview("AAPL", "bad-key");
        throw new Error("expected ProviderCredentialError to be thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ProviderCredentialError);
        const credErr = err as InstanceType<typeof ProviderCredentialError>;
        expect(credErr.provider).toBe("alpha_vantage");
        expect(credErr.reason).toBe("stale");
        expect(credErr.httpStatus).toBe(401);
      }
    });

    it("throws ProviderCredentialError with reason=stale on 403 from getFinancials", async () => {
      const { ProviderCredentialError } = await import(
        "../../../src/providers/provider-credential-error.js"
      );
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: () => Promise.resolve("Forbidden"),
      });

      await expect(getFinancials("NVDA", "bad-key")).rejects.toBeInstanceOf(
        ProviderCredentialError,
      );
    });

    it("still throws generic errors for non-auth failures", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: "Server Error",
        text: () => Promise.resolve("Internal Server Error"),
      });

      vi.useFakeTimers();
      const failure = expect(getOverview("AAPL", "test-key")).rejects.toMatchObject({
        name: "HttpError",
        status: 500,
      });
      await vi.runAllTimersAsync();
      await failure;
    });
  });
});
