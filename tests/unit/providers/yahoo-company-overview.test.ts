import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { clearCrumbCache, getYahooCompanyOverview } from "../../../src/providers/yahoo-finance.js";
import aaplSummary from "../../fixtures/yahoo/AAPL-quote-summary.json";
import summaries from "../../fixtures/yahoo/overview-summaries.json";
import tevaSummary from "../../fixtures/yahoo/TEVA.TA-quote-summary.json";
import tscoSummary from "../../fixtures/yahoo/TSCO.L-quote-summary.json";

// The library transport is unavailable here, so the overview comes from the
// direct quoteSummary request served by mocked fetch.
const librarySummary = vi.hoisted(() => vi.fn());
vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quoteSummary: librarySummary };
  }),
}));

const originalFetch = globalThis.fetch;

function serve(fixture: unknown) {
  globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(fixture)));
}

// Fixtures hold live quoteSummary values (December 2026). Market cap arrives in
// the major trading currency, the 52-week range in the quoted unit (pence for
// GBp, agorot for ILA), and EPS in the major trading currency.
describe("getYahooCompanyOverview currency", () => {
  beforeEach(() => {
    cache.clear();
    clearCrumbCache();
    rateLimiter.configure("yahoo", 1000, 1000);
    librarySummary.mockReset().mockRejectedValue(new Error("Library transport unavailable"));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("states a US listing's dollars for market cap, range and EPS", async () => {
    serve(aaplSummary);
    const overview = await getYahooCompanyOverview("AAPL");

    expect(overview.currency).toBe("USD");
    expect(overview.epsCurrency).toBe("USD");
    expect(overview.marketCap).toBe(5_119_251_841_024);
    expect(overview.week52High).toBe(360.83);
    expect(overview.eps).toBe(9.05);
  });

  it("scales a pence-quoted range to pounds and labels EPS reported in pounds", async () => {
    serve(tscoSummary);
    const overview = await getYahooCompanyOverview("TSCO.L");

    expect(overview.currency).toBe("GBP");
    expect(overview.marketCap).toBe(33_606_250_496);
    expect(overview.week52High).toBeCloseTo(5.602);
    expect(overview.week52Low).toBeCloseTo(4.117);
    // 5.436 / 0.30 matches Yahoo's 18.12 trailing P/E, so this EPS is in pounds.
    expect(overview.epsCurrency).toBe("GBP");
    expect(overview.eps).toBe(0.3);
  });

  it("labels EPS in the trading currency when the company reports in another", async () => {
    // Teva's New York line earns $0.43 a share, which is these 1.33 shekels, and
    // the Tel Aviv price over 1.33 is Yahoo's own P/E.
    serve(tevaSummary);
    const overview = await getYahooCompanyOverview("TEVA.TA");

    expect(overview.currency).toBe("ILS");
    expect(overview.week52Low).toBeCloseTo(88.6);
    expect(overview.epsCurrency).toBe("ILS");
  });

  it("withholds a forward P/E that divides a shekel or rand price by dollar or euro earnings", async () => {
    librarySummary.mockImplementation(async (symbol: keyof typeof summaries) => summaries[symbol]);

    // Yahoo says 47.7 and 219; the same companies are near 12 and 20 on their main listings.
    expect((await getYahooCompanyOverview("TEVA.TA")).forwardPe).toBeNull();
    expect((await getYahooCompanyOverview("CFR.JO")).forwardPe).toBeNull();
    expect((await getYahooCompanyOverview("TSM")).forwardPe).toBeCloseTo(14.44, 1);
  });

  // Live Yahoo answers (December 2026). NVIDIA's own listing shows a P/E of 14.4.
  it.each([
    "NVDA.BA", // CEDEAR: P/E 0.74
    "NVDA.NE", // Canadian receipt: P/E 47
    "AAPL01.BK", // Thai receipt: P/E 0.12
    "HBBD.SI", // Alibaba in Singapore: P/E 2.5
    "NVDA.SN", // dollar line in Santiago, earnings in pesos: P/E 0.02
    "SMSN.IL", // Samsung's London receipt: forward P/E 52
    "NNND.F", // Tencent on the Frankfurt floor: old earnings, market cap 0
  ])(
    "withholds per-share figures and market cap for the receipt or secondary line %s",
    async (symbol) => {
      librarySummary.mockResolvedValue(summaries[symbol as keyof typeof summaries]);
      const overview = await getYahooCompanyOverview(symbol);

      expect(overview).toMatchObject({
        marketCap: null,
        pe: null,
        forwardPe: null,
        eps: null,
        dividendYield: null,
        profitMargin: expect.any(Number),
        revenueGrowth: expect.any(Number),
      });
      expect(overview.withheldNote).toMatch(/^Withheld: .*EPS.*home listing/);
    },
  );

  it.each([
    "PAMP.BA", // Argentine company reporting in dollars
    "PTTEP.BK", // Thai company reporting in dollars
    "SHOP.TO", // Canadian company reporting in dollars
    "NVDC34.SA", // Brazilian receipts are restated per receipt
    "TSM",
    "SHEL",
  ])("keeps the sound figures of %s", async (symbol) => {
    const summary = summaries[symbol as keyof typeof summaries];
    librarySummary.mockResolvedValue(summary);

    expect(await getYahooCompanyOverview(symbol)).toMatchObject({
      marketCap: expect.any(Number),
      pe: expect.any(Number),
      eps: expect.any(Number),
    });
  });

  it.each([
    ["GGAL.BA", "Withheld: forward P/E"],
    ["EMBJ3.SA", "Withheld: forward P/E"],
    ["NTDOY", "Withheld: forward P/E"],
    ["KSPI", "Withheld: forward P/E"],
    ["900948.SS", "Withheld: forward P/E"], // B share in dollars, estimates in yuan
  ])("withholds only the forward P/E of %s", async (symbol, note) => {
    librarySummary.mockResolvedValue(summaries[symbol as keyof typeof summaries]);
    const overview = await getYahooCompanyOverview(symbol);

    expect(overview.forwardPe).toBeNull();
    expect(overview.pe).toBeGreaterThan(5);
    expect(overview.marketCap).toBeGreaterThan(1e9);
    expect(overview.withheldNote).toContain(note);
  });

  it.each([
    "KOD.BA", // dollar line of a receipt: P/E 0.41
    "GGALD.BA", // dollar line of an Argentine company, earnings in pesos: P/E 0.14
  ])("withholds the P/E and EPS of the Buenos Aires dollar line %s", async (symbol) => {
    librarySummary.mockResolvedValue(summaries[symbol as keyof typeof summaries]);
    const overview = await getYahooCompanyOverview(symbol);

    expect(overview).toMatchObject({ pe: null, eps: null });
    expect(overview.withheldNote).toMatch(/^Withheld: P\/E.*EPS/);
  });

  it("withholds only the market cap of a Toronto receipt", async () => {
    librarySummary.mockResolvedValue(summaries["NVDA.TO"]);
    const overview = await getYahooCompanyOverview("NVDA.TO");

    expect(overview.marketCap).toBeNull();
    expect(overview.pe).toBeCloseTo(14.8, 0);
    expect(overview.withheldNote).toContain("Withheld: market cap");
  });

  it("reads a fund's yield and says it is a fund", async () => {
    librarySummary.mockResolvedValue(summaries.SPY);

    expect(await getYahooCompanyOverview("SPY")).toMatchObject({
      instrumentType: "ETF",
      marketCap: null,
      dividendYield: 0.010299999,
      eps: null,
      profitMargin: null,
    });
  });

  it("calls an unknown symbol invalid instead of reporting a failed crumb request", async () => {
    librarySummary.mockRejectedValue(new Error("Quote not found for symbol: ZZZZQ"));
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("", { status: 429 }));
    await expect(getYahooCompanyOverview("ZZZZQ")).rejects.toThrow("Invalid symbol ZZZZQ");

    // The hosted app reads Yahoo directly, where the same answer is a 404.
    librarySummary.mockRejectedValue(new Error("Library transport unavailable"));
    globalThis.fetch = vi.fn().mockResolvedValue(
      Response.json(
        {
          quoteSummary: {
            result: null,
            error: { code: "Not Found", description: "Quote not found for symbol: ZZZZQ" },
          },
        },
        { status: 404 },
      ),
    );
    await expect(getYahooCompanyOverview("ZZZZQ")).rejects.toThrow("Invalid symbol ZZZZQ");
  });

  it("rejects a symbol Yahoo answers with no figures at all", async () => {
    librarySummary.mockResolvedValue(summaries["BRK.B"]);

    await expect(getYahooCompanyOverview("BRK.B")).rejects.toThrow("Invalid symbol BRK.B");
  });

  it("keeps figures Yahoo omits null instead of zero", async () => {
    const summary = structuredClone(aaplSummary) as {
      quoteSummary: {
        result: Array<{ price: Record<string, unknown>; summaryDetail: Record<string, unknown> }>;
      };
    };
    const [result] = summary.quoteSummary.result;
    delete result.price.marketCap;
    delete result.summaryDetail.fiftyTwoWeekHigh;
    delete result.summaryDetail.fiftyTwoWeekLow;
    delete result.summaryDetail.averageVolume;
    serve(summary);

    expect(await getYahooCompanyOverview("AAPL")).toMatchObject({
      marketCap: null,
      week52High: null,
      week52Low: null,
      avgVolume: null,
    });
  });

  it("does not pass off a forward EPS estimate as reported EPS", async () => {
    const summary = structuredClone(aaplSummary) as unknown as {
      quoteSummary: { result: Array<{ defaultKeyStatistics: Record<string, unknown> }> };
    };
    const [result] = summary.quoteSummary.result;
    delete result.defaultKeyStatistics.trailingEps;
    result.defaultKeyStatistics.forwardEps = { raw: 9.9, fmt: "9.90" };
    serve(summary);

    expect((await getYahooCompanyOverview("AAPL")).eps).toBeNull();
  });

  it("states no currency when Yahoo gives none", async () => {
    const summary = structuredClone(aaplSummary) as {
      quoteSummary: { result: Array<{ price: Record<string, unknown> }> };
    };
    delete summary.quoteSummary.result[0].price.currency;
    serve(summary);
    const overview = await getYahooCompanyOverview("AAPL");

    expect(overview.currency).toBeNull();
    expect(overview.epsCurrency).toBeNull();
    expect(overview.week52High).toBe(360.83);
  });
});
