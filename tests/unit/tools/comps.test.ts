import { beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { ProviderCredentialError } from "../../../src/providers/provider-credential-error.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";
import { type CompsResult, compsTool } from "../../../src/tools/fundamentals/comps.js";
import type { CompanyOverview } from "../../../src/types/fundamentals.js";

const { mockGetOverview, mockGetYahooCompanyOverview, config } = vi.hoisted(() => ({
  mockGetOverview: vi.fn(),
  mockGetYahooCompanyOverview: vi.fn(),
  config: { alphaVantageApiKey: "test-key" as string | undefined },
}));

vi.mock("../../../src/providers/alpha-vantage.js", () => ({
  getOverview: mockGetOverview,
}));

vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getYahooCompanyOverview: mockGetYahooCompanyOverview,
}));

vi.mock("../../../src/config.js", () => ({ getConfig: () => config }));

function company(symbol: string, fields: Partial<CompanyOverview> = {}): CompanyOverview {
  return {
    symbol,
    name: `${symbol} Inc`,
    description: "",
    exchange: "NASDAQ",
    sector: "Tech",
    industry: "Software",
    marketCap: 100,
    pe: 20,
    forwardPe: 18,
    eps: 5,
    dividendYield: 0.01,
    beta: 1.1,
    week52High: 200,
    week52Low: 100,
    avgVolume: 1000,
    profitMargin: 0.25,
    revenueGrowth: 0.1,
    currency: "USD",
    ...fields,
  };
}

/** Serves the named symbols and fails every other one. */
function serves(...symbols: string[]) {
  return async (symbol: string) => {
    if (!symbols.includes(symbol)) throw new Error(`No data found for ${symbol}`);
    return company(symbol);
  };
}

async function compare(symbols: string[]) {
  const result = await compsTool.execute("comps", { symbols });
  const text = (result.content[0] as { text: string }).text;
  const row = (metric: string) =>
    text
      .split("\n")
      .find((line) => line.trim().startsWith(`${metric}  `))
      ?.trim()
      .replace(/\s+/g, " ");
  return { text, row, details: result.details as CompsResult | null };
}

describe("compare_companies sources", () => {
  beforeEach(() => {
    config.alphaVantageApiKey = "test-key";
    mockGetOverview.mockReset().mockImplementation(serves("AAPL", "MSFT", "KO"));
    mockGetYahooCompanyOverview.mockReset().mockImplementation(serves("AAPL", "MSFT", "KO"));
  });

  it("compares without a key, from Yahoo Finance", async () => {
    config.alphaVantageApiKey = undefined;
    const { text, details } = await compare(["aapl", "MSFT"]);

    expect(text).toContain("AAPL vs MSFT");
    expect(text).toContain("Source: Yahoo Finance");
    expect(text).not.toContain("CREDENTIAL_REQUIRED");
    expect(details).toMatchObject({ dataSource: "Yahoo Finance", unavailableSymbols: [] });
    expect(mockGetOverview).not.toHaveBeenCalled();
  });

  it("keeps Alpha Vantage when it covers every company", async () => {
    const { text } = await compare(["AAPL", "MSFT"]);

    expect(text).toContain("Source: Alpha Vantage");
    expect(mockGetYahooCompanyOverview).not.toHaveBeenCalled();
  });

  it("takes every company from Yahoo when Alpha Vantage misses one, not a mix", async () => {
    mockGetOverview.mockImplementation(async (symbol: string) => {
      if (symbol === "MSFT") throw new Error("Alpha Vantage rate limited");
      return company(symbol, { pe: 99 });
    });
    const { text, row } = await compare(["AAPL", "MSFT", "KO"]);

    expect(text).toContain("Source: Yahoo Finance for every company");
    expect(text).toContain("Alpha Vantage rate limited");
    expect(row("P/E")).toContain("P/E 20.00 20.00 20.00");
    // The rest of the key's daily quota is not spent on figures that would be dropped.
    expect(mockGetOverview).toHaveBeenCalledTimes(2);
  });

  it("uses Yahoo when the key is rejected", async () => {
    mockGetOverview.mockRejectedValue(new ProviderCredentialError("alpha_vantage", "stale"));
    const { text } = await compare(["AAPL", "MSFT"]);

    expect(text).toContain("Source: Yahoo Finance");
    expect(text).toContain("rejected the configured API key");
  });

  it("keeps expired Alpha Vantage figures when Yahoo's pages have none", async () => {
    mockGetOverview.mockImplementation(async (symbol: string) => {
      cache.set(`expired:${symbol}`, company(symbol), -1);
      return cache.getStale<CompanyOverview>(`expired:${symbol}`, 60_000)?.value;
    });
    // Only market data such as beta is left on the page.
    const bare = { pe: null, forwardPe: null, eps: null, profitMargin: null, revenueGrowth: null };
    mockGetYahooCompanyOverview.mockImplementation(async (symbol: string) => company(symbol, bare));
    const { text, row } = await compare(["AAPL", "MSFT"]);

    expect(text).toContain("Source: Alpha Vantage");
    expect(text).toContain("⚠ Using cached fundamentals from");
    expect(row("P/E")).toContain("P/E 20.00 20.00");
  });

  it("stays on Alpha Vantage when Yahoo covers no more companies", async () => {
    const { text, details } = await compare(["AAPL", "NOPE", "MSFT"]);

    expect(text).toContain("Source: Alpha Vantage");
    expect(details?.companies.map(({ symbol }) => symbol)).toEqual(["AAPL", "MSFT"]);
    expect(details?.unavailableSymbols).toEqual(["NOPE"]);
    expect(text).toContain(
      "NOPE (Alpha Vantage: No data found for NOPE; Yahoo Finance: No data found for NOPE)",
    );
  });

  it("says so when no source has any of the companies", async () => {
    config.alphaVantageApiKey = undefined;
    mockGetYahooCompanyOverview.mockRejectedValue(new Error("HTTP 401"));
    const { text, details } = await compare(["AAPL", "MSFT"]);

    expect(details).toBeNull();
    expect(text).toContain("Company fundamentals unavailable for all symbols: AAPL, MSFT");
    expect(text).toContain("HTTP 401");
    expect(text).toContain("Alpha Vantage API key not configured");
  });

  it("does not turn off Yahoo quotes for the run when Yahoo's company data is down", async () => {
    config.alphaVantageApiKey = undefined;
    mockGetYahooCompanyOverview.mockRejectedValue(new Error("crumb request failed"));
    const tracker = new ProviderTracker();
    await runWithProviderTracker(tracker, () => compare(["AAPL", "MSFT", "KO", "PEP"]));

    expect(tracker.isCircuitOpen("yahoo")).toBe(false);
  });

  it("leaves out an asset with no company figures", async () => {
    config.alphaVantageApiKey = undefined;
    mockGetYahooCompanyOverview.mockImplementation(async (symbol: string) =>
      symbol === "BTC-USD"
        ? company(symbol, {
            instrumentType: "CRYPTOCURRENCY",
            pe: null,
            forwardPe: null,
            eps: null,
            dividendYield: null,
            beta: null,
            profitMargin: null,
            revenueGrowth: null,
          })
        : company(symbol),
    );
    const { details } = await compare(["AAPL", "BTC-USD"]);

    expect(details?.unavailableSymbols).toEqual(["BTC-USD"]);
  });

  it("keeps a receipt's row, leaves its withheld figures out of the ranking, and says why", async () => {
    config.alphaVantageApiKey = undefined;
    mockGetYahooCompanyOverview.mockImplementation(async (symbol: string) =>
      company(
        symbol,
        symbol === "NVDA.BA"
          ? {
              pe: null,
              forwardPe: null,
              eps: null,
              dividendYield: null,
              withheldNote: "Withheld: P/E.",
            }
          : {},
      ),
    );
    const { row, text } = await compare(["NVDA.BA", "MSFT"]);

    expect(row("P/E")).toBe("P/E N/A 20.00 Med: 20.00");
    expect(text).toContain("⚠ NVDA.BA: Withheld: P/E.");
  });

  it("says a fund's P/E is that of its holdings", async () => {
    config.alphaVantageApiKey = undefined;
    mockGetYahooCompanyOverview.mockImplementation(async (symbol: string) =>
      company(symbol, symbol === "SPY" ? { instrumentType: "ETF", eps: null } : {}),
    );
    const { text } = await compare(["AAPL", "SPY"]);

    expect(text).toContain("SPY is a fund: its P/E is the average of its holdings");
  });
});
