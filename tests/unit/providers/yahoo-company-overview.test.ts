import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { clearCrumbCache, getYahooCompanyOverview } from "../../../src/providers/yahoo-finance.js";
import aaplSummary from "../../fixtures/yahoo/AAPL-quote-summary.json";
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
// GBp, agorot for ILA), and EPS in whichever currency Yahoo picked.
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

  it("leaves EPS unlabelled when the listing reports in another currency", async () => {
    // TEVA.TA trades in agorot and reports in dollars; Yahoo's EPS there is in
    // dollars, while NPN.JO's (rand-traded, dollar-reporting) is in rand.
    serve(tevaSummary);
    const overview = await getYahooCompanyOverview("TEVA.TA");

    expect(overview.currency).toBe("ILS");
    expect(overview.week52Low).toBeCloseTo(88.6);
    expect(overview.epsCurrency).toBeNull();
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
