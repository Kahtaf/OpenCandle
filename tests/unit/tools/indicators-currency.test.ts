import { beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { getHistorySeries } from "../../../src/providers/yahoo-finance.js";
import { technicalIndicatorsTool } from "../../../src/tools/technical/indicators.js";
import type { HistorySeries, OHLCV } from "../../../src/types/market.js";

vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getHistorySeries: vi.fn(),
}));

function bars(count: number): OHLCV[] {
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + i * 0.5;
    return {
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      open: close - 0.25,
      high: close + 1,
      low: close - 1,
      close,
      volume: 1_000_000 + i,
    };
  });
}

function series(currency: string | undefined): HistorySeries {
  return { bars: bars(60), venue: {}, ...(currency ? { currency } : {}) };
}

async function run(symbol: string) {
  const result = await technicalIndicatorsTool.execute(symbol, { symbol });
  return result.content[0]?.type === "text" ? result.content[0].text : "";
}

describe("get_technical_indicators currency labels", () => {
  beforeEach(() => {
    cache.clear();
    vi.mocked(getHistorySeries).mockReset();
  });

  it("keeps a US listing's price levels in dollars", async () => {
    vi.mocked(getHistorySeries).mockResolvedValue(series("USD"));
    const text = await run("AAPL");

    expect(text).toContain("Price: $129.50");
    expect(text).toMatch(/SMA\(20\): \$\d+\.\d{2} \| SMA\(50\): \$\d+\.\d{2}/);
    expect(text).toMatch(/Bollinger Bands: Upper \$\d/);
    expect(text).toMatch(/VWAP \(cumulative\): \$\d/);
  });

  it("labels a yen listing's price levels in yen", async () => {
    vi.mocked(getHistorySeries).mockResolvedValue(series("JPY"));
    const text = await run("7203.T");

    expect(text).toContain("Price: JPY 129.50");
    expect(text).toMatch(/SMA\(20\): JPY \d/);
    expect(text).toMatch(/Bollinger Bands: Upper JPY \d/);
    expect(text).not.toContain("$");
  });

  it("prints bare price levels with a note when the history states no currency", async () => {
    vi.mocked(getHistorySeries).mockResolvedValue(series(undefined));
    const text = await run("XYZ");

    expect(text).toContain("Price: 129.50");
    expect(text).toContain(
      "Currency: not stated by the price history, so price levels carry no currency label.",
    );
    expect(text).not.toContain("$");
  });
});
