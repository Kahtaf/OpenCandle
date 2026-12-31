import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { correlationTool } from "../../../src/tools/portfolio/correlation.js";
import historyFixture from "../../fixtures/yahoo/AAPL-history.json" with { type: "json" };
import bilHistory from "../../fixtures/yahoo/BIL-history-1y.json" with { type: "json" };
import sgovHistory from "../../fixtures/yahoo/SGOV-history-1y.json" with { type: "json" };

const DAY = 86_400;
const BARS = 60;

/** The recorded Yahoo chart response, extended to enough daily bars to correlate. */
function chartResponse(symbol: string, basePrice: number) {
  const chart = structuredClone(historyFixture);
  const result = chart.chart.result[0]!;
  const start = result.timestamp[0]!;
  const closes = Array.from({ length: BARS }, (_, i) => basePrice + 5 * Math.sin(i));
  return Response.json({
    chart: {
      ...chart.chart,
      result: [
        {
          ...result,
          meta: { ...result.meta, symbol },
          timestamp: closes.map((_, i) => start + i * DAY),
          indicators: {
            quote: [
              {
                open: closes,
                high: closes,
                low: closes,
                close: closes,
                volume: closes.map(() => 1_000),
              },
            ],
          },
        },
      ],
    },
  });
}

describe("correlation warnings from Yahoo chart responses", () => {
  beforeEach(() => {
    cache.clear();
    vi.spyOn(rateLimiter, "acquire").mockResolvedValue(undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const symbol = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        return chartResponse(symbol, symbol === "AAPL" ? 100 : 110);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    cache.clear();
  });

  it("warns about a highly correlated pair whatever order the symbols are given in", async () => {
    const result = await correlationTool.execute("order", { symbols: ["MSFT", "AAPL"] });
    const text = (result.content[0] as { text: string }).text;

    expect(result.details.warnings).toEqual([expect.stringMatching(/^MSFT\/AAPL: r=/)]);
    expect(text).toContain("**Concentration Warnings:**");
    expect(text).not.toContain("No pair");
  });

  it("measures two Treasury-bill funds on total return, without calling them diversified", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        Response.json(String(input).includes("/SGOV") ? sgovHistory : bilHistory),
      ),
    );

    const result = await correlationTool.execute("bills", { symbols: ["SGOV", "BIL"] });
    const text = (result.content[0] as { text: string }).text;

    // Raw closes give 0.88: both funds drop by their payout on the same days.
    expect(result.details.returnBasis).toBe("total");
    expect(result.details.matrix.SGOV.BIL).toBeCloseTo(0.61, 1);
    expect(result.details.caveats).toEqual([]);
    expect(text).toContain("total return, dividends reinvested");
    expect(text).toContain("does not show that the portfolio is diversified");
  });

  it("rejects one symbol given twice instead of calling it diversified", async () => {
    await expect(correlationTool.execute("t", { symbols: ["AAPL", "aapl"] })).rejects.toThrow(
      /at least 2 symbols/,
    );
  });
});
