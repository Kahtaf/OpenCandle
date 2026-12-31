import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { compsTool } from "../../../src/tools/fundamentals/comps.js";
import overviewFixture from "../../fixtures/alphavantage/AAPL-overview.json" with { type: "json" };

/** Raw Alpha Vantage OVERVIEW fields that differ from the recorded AAPL response. */
type OverviewFields = Record<string, string>;

describe("compare_companies metrics from Alpha Vantage responses", () => {
  beforeEach(() => {
    cache.clear();
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "test-key");
    vi.spyOn(rateLimiter, "acquire").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    cache.clear();
  });

  async function compare(companies: Record<string, OverviewFields>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const symbol = url.searchParams.get("symbol") ?? "";
        if (url.searchParams.get("function") !== "OVERVIEW" || !companies[symbol]) {
          throw new Error(`Unexpected request: ${url.pathname} ${symbol}`);
        }
        return Response.json({ ...overviewFixture, Symbol: symbol, ...companies[symbol] });
      }),
    );
    const result = await compsTool.execute("comps", { symbols: Object.keys(companies) });
    const text = (result.content[0] as { text: string }).text;
    const row = (metric: string) =>
      text
        .split("\n")
        .find((line) => line.trim().startsWith(`${metric}  `))
        ?.trim()
        .replace(/\s+/g, " ");
    return { result, row };
  }

  it("formats each metric by its unit and ranks only what can be ranked", async () => {
    const { row } = await compare({
      LOW: { Beta: "0.85", EPS: "0.42", QuarterlyRevenueGrowthYOY: "1.2" },
      PEER: { Beta: "0.95", EPS: "0.58", QuarterlyRevenueGrowthYOY: "0.35" },
    });

    // Earnings per share depend on the share count, so neither a median nor a
    // winner means anything. A low beta or a high yield is not a merit either.
    expect(row("EPS")).toBe("EPS $0.42 $0.58");
    expect(row("Beta")).toBe("Beta 0.85 0.95 Med: 0.90");
    expect(row("Dividend Yield")).toMatch(/Med: \S+$/);
    expect(row("Revenue Growth")).toBe("Revenue Growth 120.0% 35.0% Med: 77.5% Highest: LOW");
  });

  it("names no winner among one figure or equal figures", async () => {
    const { row } = await compare({
      ONE: { ProfitMargin: "0.2", ForwardPE: "20" },
      TWO: { ProfitMargin: "None", ForwardPE: "20" },
    });

    expect(row("Profit Margin")).toBe("Profit Margin 20.0% N/A Med: 20.0%");
    expect(row("Forward P/E")).toBe("Forward P/E 20.00 20.00 Med: 20.00");
  });

  it("ranks only positive earnings multiples", async () => {
    const { result, row } = await compare({
      LOSS: { PERatio: "None", ForwardPE: "-8" },
      CHEAP: { PERatio: "None", ForwardPE: "22" },
      RICH: { PERatio: "None", ForwardPE: "30" },
    });

    expect(row("Forward P/E")).toBe("Forward P/E -8.00 22.00 30.00 Med: 26.00 Lowest: CHEAP");
    expect(result.details).toMatchObject({
      metrics: expect.arrayContaining([
        expect.objectContaining({
          metric: "Forward P/E",
          lowest: "CHEAP",
        }),
      ]),
    });
    expect(row("P/E")).toBe("P/E N/A N/A N/A Med: N/A");
  });
});
