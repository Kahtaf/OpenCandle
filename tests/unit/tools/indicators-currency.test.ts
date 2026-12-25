import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { technicalIndicatorsTool } from "../../../src/tools/technical/indicators.js";
import aaplHistory from "../../fixtures/yahoo/AAPL-history-5y.json";

type ChartFixture = {
  chart: {
    result: Array<{
      meta: Record<string, unknown>;
      indicators: { quote: Array<{ close: Array<number | null> }> };
    }>;
  };
};

// The real AAPL chart response, restated in another listing's quote unit. The
// tool sees it only through mocked fetch and the real Yahoo provider, so the
// test fails if the provider drops the currency or stops rescaling pence.
function chartIn(currency: string | null): ChartFixture {
  const chart = structuredClone(aaplHistory) as ChartFixture;
  if (currency === null) delete chart.chart.result[0].meta.currency;
  else chart.chart.result[0].meta.currency = currency;
  return chart;
}

const lastClose = (aaplHistory as ChartFixture).chart.result[0].indicators.quote[0].close
  .filter((close): close is number => typeof close === "number")
  .at(-1) as number;

const originalFetch = globalThis.fetch;

async function run(symbol: string, chart: ChartFixture) {
  globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(chart)));
  const result = await technicalIndicatorsTool.execute(symbol, { symbol });
  return result.content[0]?.type === "text" ? result.content[0].text : "";
}

describe("get_technical_indicators currency labels", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("keeps a US listing's price levels in dollars", async () => {
    const text = await run("AAPL", chartIn("USD"));

    expect(text).toContain(`Price: $${lastClose.toFixed(2)}`);
    expect(text).toMatch(/SMA\(20\): \$\d+\.\d{2} \| SMA\(50\): \$\d+\.\d{2}/);
    expect(text).toMatch(/Bollinger Bands: Upper \$\d/);
    expect(text).toMatch(/VWAP \(cumulative\): \$\d/);
  });

  it("labels a yen listing's price levels in yen", async () => {
    const text = await run("7203.T", chartIn("JPY"));

    expect(text).toContain(`Price: JPY ${lastClose.toFixed(0)}`);
    expect(text).toMatch(/SMA\(20\): JPY \d+ \|/);
    expect(text).toMatch(/SMA\(20\): JPY \d/);
    expect(text).toMatch(/Bollinger Bands: Upper JPY \d/);
    expect(text).not.toContain("$");
  });

  it("prints a pence-quoted listing's levels in pounds, scaled from pence", async () => {
    const text = await run("VOD.L", chartIn("GBp"));

    expect(text).toContain(`Price: GBP ${(lastClose / 100).toFixed(2)}`);
    expect(text).toMatch(/SMA\(20\): GBP \d/);
    expect(text).not.toContain("$");
  });

  it("keeps a plain US ticker in dollars when the history states no currency", async () => {
    const text = await run("AAPL", chartIn(null));

    expect(text).toContain(`Price: $${lastClose.toFixed(2)}`);
    expect(text).toMatch(/SMA\(20\): \$\d+\.\d{2}/);
    expect(text).not.toMatch(/currency/i);
  });

  it("prints bare price levels with a note when a suffixed listing's history states no currency", async () => {
    const text = await run("SAP.DE", chartIn(null));

    expect(text).toContain(`Price: ${lastClose.toFixed(2)}`);
    expect(text).toContain(
      "Currency: not stated by the price history, so price levels carry no currency label.",
    );
    expect(text).not.toContain("$");
  });
});

describe("get_technical_indicators volume signals", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function chartWithVolume(volume: (index: number, count: number) => number): ChartFixture {
    const chart = chartIn("USD");
    const quote = chart.chart.result[0].indicators.quote[0] as unknown as { volume: number[] };
    quote.volume = quote.volume.map((_, index, all) => volume(index, all.length));
    return chart;
  }

  it("shows no OBV or VWAP and draws no volume signal when no bar has volume", async () => {
    const text = await run(
      "AAPL",
      chartWithVolume(() => 0),
    );

    expect(text).toContain("OBV Trend: N/A | VWAP (cumulative): N/A");
    expect(text).not.toMatch(/Volume confirming|cumulative VWAP —/);
  });

  it("calls an unchanged OBV flat, not falling", async () => {
    const text = await run(
      "AAPL",
      chartWithVolume((index, count) => (index < count - 30 ? 1000 : 0)),
    );

    expect(text).toMatch(/OBV Trend: Flat \| VWAP \(cumulative\): \$\d/);
    expect(text).not.toContain("Volume confirming");
  });
});
