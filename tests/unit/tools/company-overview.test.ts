import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { companyOverviewTool } from "../../../src/tools/fundamentals/company-overview.js";
import aaplOverview from "../../fixtures/alphavantage/AAPL-overview.json";
import ryOverview from "../../fixtures/alphavantage/RY.TRT-overview.json";
import summaries from "../../fixtures/yahoo/overview-summaries.json";

const yahooSummary = vi.hoisted(() => vi.fn());
vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quoteSummary: yahooSummary };
  }),
}));

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

function serve(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );
}

describe("get_company_overview currency labels", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("alphavantage", 1000, 1000);
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
    resetConfigCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  it("labels USD overview values with $", async () => {
    serve(aaplOverview);
    const output = text(await companyOverviewTool.execute("t", { symbol: "AAPL" }));

    expect(output).toContain("Market Cap: $3.78T");
    expect(output).toContain("EPS: $7.49");
    expect(output).toContain("52W: $169.21 - $288.62");
  });

  it("labels overview values in the currency Alpha Vantage reports, not dollars", async () => {
    serve(ryOverview);
    const result = await companyOverviewTool.execute("t", { symbol: "RY.TRT" });
    const output = text(result);

    expect(output).toContain("Market Cap: CAD 241.50B");
    expect(output).toContain("EPS: CAD 12.21");
    expect(output).toContain("52W: CAD 148.70 - CAD 183.36");
    expect(output).not.toContain("$");
    expect(result.details).toMatchObject({ currency: "CAD" });
  });

  it("prints N/A for an unreported market cap and 52-week range", async () => {
    serve({
      ...aaplOverview,
      MarketCapitalization: "None",
      "52WeekHigh": "None",
      "52WeekLow": "None",
    });
    const output = text(await companyOverviewTool.execute("t", { symbol: "AAPL" }));

    expect(output).toContain("Market Cap: N/A |");
    expect(output).toContain("52W: N/A");
  });

  it("prints bare numbers when the overview states no currency", async () => {
    const { Currency: _currency, ...noCurrency } = ryOverview;
    serve(noCurrency);
    const output = text(await companyOverviewTool.execute("t", { symbol: "RY.TRT" }));

    expect(output).toContain("Market Cap: 241.50B");
    expect(output).toContain("52W: 148.70 - 183.36");
    expect(output).not.toContain("$");
  });
});

describe("get_company_overview sources", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("alphavantage", 1000, 1000);
    rateLimiter.configure("yahoo", 1000, 1000);
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "");
    resetConfigCache();
    yahooSummary
      .mockReset()
      .mockImplementation(async (symbol: keyof typeof summaries) => summaries[symbol]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  function useKey() {
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
    resetConfigCache();
  }

  it("works without a key, from Yahoo Finance", async () => {
    const result = await companyOverviewTool.execute("t", { symbol: "f" });
    const output = text(result);

    expect(output).toContain("**Ford Motor Company** (F)");
    // A loss-maker: no P/E, and the loss and falling revenue keep their signs.
    expect(output).toContain("P/E: N/A | Fwd P/E: 6.60");
    expect(output).toContain("EPS: $-1.98");
    expect(output).toContain("Div Yield: 4.83%");
    expect(output).toContain("Profit Margin (trailing 12 months): -4.2%");
    expect(output).toContain("Revenue Growth (latest quarter, year over year): -2.0%");
    expect(output).toContain("Source: Yahoo Finance");
    expect(output).not.toContain("CREDENTIAL_REQUIRED");
    expect(result.details).toMatchObject({ symbol: "F", dataSource: "Yahoo Finance" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a real zero yield as 0% and a missing figure as N/A", async () => {
    const zero = text(await companyOverviewTool.execute("t", { symbol: "BRK-B" }));
    expect(zero).toContain("Div Yield: 0.00%");

    const coin = text(await companyOverviewTool.execute("t", { symbol: "BTC-USD" }));
    expect(coin).toContain("Div Yield: N/A");
    expect(coin).toContain("Profit Margin (trailing 12 months): N/A");
  });

  it("says a fund is a fund and whose P/E it shows", async () => {
    const result = await companyOverviewTool.execute("t", { symbol: "SPY" });

    expect(text(result)).toContain("Type: ETF");
    expect(text(result)).toContain("P/E is the average of its holdings");
    expect(text(result)).toContain("Div Yield: 1.03%");
    expect(text(result)).toContain("EPS: N/A");
    expect(result.details).toMatchObject({ instrumentType: "ETF" });
  });

  it("keeps Alpha Vantage first when it works", async () => {
    useKey();
    serve(aaplOverview);
    const output = text(await companyOverviewTool.execute("t", { symbol: "AAPL" }));

    expect(output).toContain("Source: Alpha Vantage");
    expect(yahooSummary).not.toHaveBeenCalled();
  });

  it.each([
    ["rejected", { "Error Message": "Invalid API key" }, "rejected the configured API key"],
    ["rate limited", { Note: "API call frequency is 25 requests per day" }, "rate limited"],
    ["without data for the symbol", {}, "No data found"],
  ])("uses Yahoo and says why when Alpha Vantage is %s", async (_case, body, reason) => {
    useKey();
    serve(body);
    const result = await companyOverviewTool.execute("t", { symbol: "KO" });

    expect(text(result)).toContain("Source: Yahoo Finance (Alpha Vantage");
    expect(text(result)).toContain(reason);
    expect(result.details).toMatchObject({ symbol: "KO", dataSource: "Yahoo Finance" });
  });

  it("prefers fresh Yahoo figures to an expired Alpha Vantage copy, which stays the last resort", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useKey();
    serve({ ...aaplOverview, Symbol: "KO" });
    await companyOverviewTool.execute("t", { symbol: "KO" });
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    serve({ Note: "API call frequency is 25 requests per day" });

    yahooSummary.mockRejectedValue(new Error("down"));
    const expired = text(await companyOverviewTool.execute("t", { symbol: "KO" }));
    expect(expired).toContain("⚠ Using cached fundamentals from");
    expect(expired).toContain("Source: Alpha Vantage");

    yahooSummary.mockResolvedValue(summaries.KO);
    const fresh = text(await companyOverviewTool.execute("t", { symbol: "KO" }));
    expect(fresh).toContain("Source: Yahoo Finance (Alpha Vantage unavailable");
    expect(fresh).not.toContain("cached");
  });

  it("keeps an expired Alpha Vantage copy when Yahoo has only a page without figures", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    useKey();
    for (const symbol of ["KO", "NVDA.BA"]) {
      serve({ ...aaplOverview, Symbol: symbol });
      await companyOverviewTool.execute("t", { symbol });
    }
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    serve({ Note: "API call frequency is 25 requests per day" });

    yahooSummary.mockResolvedValue({
      ...summaries.KO,
      summaryDetail: {},
      defaultKeyStatistics: {},
      financialData: {},
    });
    const expired = await companyOverviewTool.execute("t", { symbol: "KO" });
    expect(text(expired)).toContain("⚠ Using cached fundamentals from");
    expect(expired.details).toMatchObject({ dataSource: "Alpha Vantage", eps: 7.49 });

    // A receipt's withheld figures are not a missing page: its margin and growth stand.
    yahooSummary.mockResolvedValue(summaries["NVDA.BA"]);
    const receipt = await companyOverviewTool.execute("t", { symbol: "NVDA.BA" });
    expect(receipt.details).toMatchObject({ dataSource: "Yahoo Finance", eps: null });

    // With no margin or growth either, nothing is left and the expired copy wins.
    yahooSummary.mockResolvedValue({ ...summaries["NVDA.BA"], financialData: {} });
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    const bare = await companyOverviewTool.execute("t", { symbol: "NVDA.BA" });
    expect(bare.details).toMatchObject({ dataSource: "Alpha Vantage", eps: 7.49 });
  });

  it("says which figures of a receipt are withheld, why, and where to look", async () => {
    const result = await companyOverviewTool.execute("t", { symbol: "NVDA.BA" });

    expect(text(result)).toContain("Market Cap: N/A | P/E: N/A | Fwd P/E: N/A");
    expect(text(result)).toContain("EPS: N/A | Div Yield: N/A");
    expect(text(result)).toContain("⚠ Withheld: market cap, P/E, EPS, and dividend yield, because");
    expect(text(result)).toContain("home listing");
    expect(text(result)).toMatch(/Profit Margin \(trailing 12 months\): \d/);
  });

  it("reports both reasons and no figures when neither source answers", async () => {
    yahooSummary.mockRejectedValue(new Error("down"));
    const result = await companyOverviewTool.execute("t", { symbol: "KO" });

    expect(result.details).toBeNull();
    expect(text(result)).toContain("Company overview unavailable for KO");
    expect(text(result)).toContain("Alpha Vantage API key not configured");
    expect(text(result)).toContain("Yahoo Finance: network down");
  });

  it("points a dotted share class at Yahoo's spelling", async () => {
    const result = await companyOverviewTool.execute("t", { symbol: "BRK.B" });

    expect(result.details).toBeNull();
    expect(text(result)).toContain("BRK-B");
  });

  it("does not count a company page without any fundamentals as an overview", async () => {
    yahooSummary.mockResolvedValue({
      ...summaries.KO,
      summaryDetail: {},
      defaultKeyStatistics: {},
      financialData: {},
    });
    const result = await companyOverviewTool.execute("t", { symbol: "KO" });

    expect(result.details).toBeNull();
    expect(text(result)).toContain("no earnings, margin or growth figures");
    expect(text(result)).toContain("Coca-Cola");
  });
});
