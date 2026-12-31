import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { optionChainTool } from "../../../src/tools/options/option-chain.js";
import billFixture from "../../fixtures/yahoo/IRX-quote.json";
import vzFixture from "../../fixtures/yahoo/options-VZ-december-2027.json";
import { yahooOptionsFetch } from "../../helpers/option-chain-results.js";

const CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/";
const originalFetch = globalThis.fetch;
let billRequests: string[];

beforeEach(() => {
  cache.clear();
  clearCrumbCache();
  billRequests = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  // The minute the fixtures were captured.
  vi.setSystemTime(new Date(vzFixture.optionChain.result[0].quote.regularMarketTime * 1000));
  rateLimiter.configure("yahoo", 1000, 1000);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

/** Run the tool on the VZ chain with some quote fields replaced. */
async function run(
  quote: Record<string, unknown> = {},
  bill: () => Response = () => Response.json(billFixture),
) {
  const chain = structuredClone(vzFixture);
  Object.assign(chain.optionChain.result[0].quote, quote);
  globalThis.fetch = vi.fn(
    yahooOptionsFetch(chain, (async (input: unknown) => {
      const url = String(input);
      if (!url.startsWith(CHART_URL)) throw new Error(`Unexpected URL: ${url}`);
      billRequests.push(url);
      return bill();
    }) as typeof fetch),
  );
  const result = await optionChainTool.execute("greeks", { symbol: "VZ" });
  const text = (result.content[0] as { text: string }).text;
  const details = result.details!;
  return {
    details,
    greeksLine: text.split("\n").find((line) => line.includes("Greeks:")) ?? "",
    callDelta: details.calls.find((c) => c.strike === 50)!.greeks!.delta,
    putDelta: details.puts.find((c) => c.strike === 50)!.greeks!.delta,
  };
}

const bill = (price: unknown) => {
  const fixture = structuredClone(billFixture) as {
    chart: { result: Array<{ meta: Record<string, unknown> }> };
  };
  fixture.chart.result[0].meta.regularMarketPrice = price;
  return () => Response.json(fixture);
};

describe("get_option_chain Greeks inputs", () => {
  it("prices a high-yield stock's Greeks with its dividend yield and says so", async () => {
    const { details, greeksLine, callDelta, putDelta } = await run();

    // 0.668 when the dividend is ignored.
    expect(callDelta).toBeGreaterThan(0.52);
    expect(callDelta).toBeLessThan(0.56);
    expect(putDelta).toBeLessThan(-0.4);
    expect(details.greeksModel.dividendYield).toBeCloseTo(
      vzFixture.optionChain.result[0].quote.dividendYield / 100,
      10,
    );
    expect(greeksLine).toContain(
      `${vzFixture.optionChain.result[0].quote.dividendYield.toFixed(2)}% annual dividend yield`,
    );
    expect(greeksLine).toMatch(/European-style/);
    expect(greeksLine).toMatch(/early exercise/);
    expect(greeksLine).toMatch(/spread evenly over the year/);
  });

  it("ignores Yahoo's trailing yield, which mixes currencies on an ADR", async () => {
    // TSM, 2026-12-31: a TWD payout over a USD price reads as 8.2%, not 1.18%.
    const { details } = await run({ dividendYield: 1.18, trailingAnnualDividendYield: 0.08202004 });
    expect(details.greeksModel.dividendYield).toBeCloseTo(0.0118, 10);
  });

  it("reports a non-payer's zero yield as a fact, not an assumption", async () => {
    const { details, greeksLine } = await run({
      dividendYield: 0,
      trailingAnnualDividendYield: 0,
    });
    expect(details.greeksModel.dividendYield).toBe(0);
    expect(greeksLine).toContain("0.00% annual dividend yield");
    expect(greeksLine).not.toMatch(/assume|⚠/);
  });

  it.each([undefined, null, Number.NaN, -1])(
    "warns that a yield Yahoo gives as %s is assumed to be zero",
    async (dividendYield) => {
      // SCHD pays, yet its trailing field is 0, so that zero proves nothing.
      const { details, greeksLine, callDelta } = await run({
        dividendYield,
        trailingAnnualDividendYield: 0,
      });
      expect(details.greeksModel.dividendYield).toBeNull();
      expect(greeksLine).toMatch(/⚠.*no dividend yield.*assume 0%/);
      expect(greeksLine).toMatch(/call deltas.*too high/);
      expect(callDelta).toBeGreaterThan(0.63);
    },
  );

  it("uses the 13-week Treasury bill, converted from its discount quote", async () => {
    const { details, greeksLine } = await run({}, bill(4.298));

    // 91 days at a 4.298% bank discount: -ln(1 - 0.04298 * 91 / 360) * 365 / 91.
    expect(details.greeksModel.riskFreeRate).toBeCloseTo(0.04382, 5);
    expect(greeksLine).toMatch(/4\.38% risk-free rate \(13-week US Treasury bill, 2026-12-31\)/);
    expect(billRequests).toEqual([expect.stringContaining("%5EIRX")]);
  });

  it("shares one bill rate between chains without marking a new chain as cached", async () => {
    await run();
    cache.set("yahoo:options:VZ:nearest", undefined, -1);
    const { details } = await run();

    expect(billRequests).toHaveLength(1);
    expect(details.freshness.cacheStatus).toBe("live");
  });

  it.each([
    ["the request fails", () => new Response("", { status: 500 })],
    ["the price is missing", bill(undefined)],
    ["the price is zero", bill(0)],
    ["the unit is ten times the percent", bill(42.98)],
  ])("says the rate is an assumed 5%% when %s", async (_name, response) => {
    const { details, greeksLine } = await run({}, response);
    expect(details.greeksModel).toMatchObject({ riskFreeRate: 0.05, riskFreeRateAsOf: null });
    expect(greeksLine).toMatch(/5\.00% risk-free rate \(assumed/);
  });

  it.each([
    ["the request fails", () => new Response("", { status: 500 })],
    ["the new quote is unusable", bill(0)],
  ])("keeps the last bill rate when %s", async (_name, response) => {
    await run();
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    const { details } = await run({}, response);

    expect(details.greeksModel.riskFreeRate).toBeCloseTo(0.04382, 5);
    expect(details.greeksModel.riskFreeRateAsOf).toBe("2026-12-31");
    expect(details.freshness.cacheStatus).toBe("live");
  });

  it("does not claim a yield or rate for an expired chain", async () => {
    vi.setSystemTime(new Date("2027-12-17T21:30:00.000Z"));
    const { greeksLine, callDelta } = await run();
    expect(callDelta).toBe(1);
    expect(greeksLine).toMatch(/expired/);
    expect(greeksLine).not.toMatch(/dividend yield|risk-free/);
  });
});
