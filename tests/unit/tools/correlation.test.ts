import { afterEach, describe, expect, it, vi } from "vitest";
import { getHistory } from "../../../src/providers/yahoo-finance.js";
import {
  alignReturnsByDate,
  computeCorrelation,
  correlationTool,
} from "../../../src/tools/portfolio/correlation.js";
import type { OHLCV } from "../../../src/types/market.js";

vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getHistory: vi.fn(),
}));

const mockedGetHistory = vi.mocked(getHistory);

afterEach(() => {
  vi.clearAllMocks();
});

describe("computeCorrelation", () => {
  it("returns -1.0 for perfectly inversely correlated data", () => {
    const a = [0.01, 0.02, -0.01, 0.03, -0.02];
    const b = [-0.01, -0.02, 0.01, -0.03, 0.02]; // exact opposite
    expect(computeCorrelation(a, b)).toBeCloseTo(-1.0, 5);
  });

  it("returns near 0 for uncorrelated data", () => {
    // Alternating patterns that cancel out
    const a = [0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01];
    const b = [0.01, 0.01, -0.01, -0.01, 0.01, 0.01, -0.01, -0.01];
    const r = computeCorrelation(a, b);
    expect(r).toBeCloseTo(0, 10);
  });

  it("returns 0 when one series has zero variance", () => {
    const a = [0.01, 0.01, 0.01, 0.01];
    const b = [0.01, 0.02, -0.01, 0.03];
    expect(computeCorrelation(a, b)).toBe(0);
  });

  it("returns 0 for empty return series", () => {
    expect(computeCorrelation([], [])).toBe(0);
  });

  it("handles arrays of different lengths by using the shorter", () => {
    const a = [0.01, 0.02, -0.01, 0.03, -0.02, 0.01, 0.04];
    const b = [0.01, 0.02, -0.01, 0.03, -0.02];
    const r = computeCorrelation(a, b);
    // Should use first 5 elements, which are identical → 1.0
    expect(r).toBeCloseTo(1.0, 5);
  });
});

describe("alignReturnsByDate", () => {
  function makeBars(dates: string[], basePrice: number = 100): OHLCV[] {
    return dates.map((date, i) => ({
      date,
      open: basePrice + i,
      high: basePrice + i + 1,
      low: basePrice + i - 1,
      close: basePrice + i,
      volume: 1_000_000,
    }));
  }

  it("aligns two series with misaligned dates to common dates only", () => {
    // Symbol A has dates 1-5, Symbol B has dates 2-6 (overlap: 2-5)
    const barsA = makeBars(["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05"]);
    const barsB = makeBars(
      ["2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05", "2025-01-06"],
      200,
    );

    const result = alignReturnsByDate(
      new Map([
        ["A", barsA],
        ["B", barsB],
      ]),
      2,
    );

    const returnsA = result.get("A")!;
    const returnsB = result.get("B")!;
    expect(returnsA.length).toBe(returnsB.length);
    // Common dates: 2-5 = 4 dates, returns from 4 dates = 3 returns
    expect(returnsA.length).toBe(3);
  });

  it("handles a gap in one series (e.g., holiday)", () => {
    // Symbol A trades all 5 days, Symbol B misses day 3
    const barsA = makeBars(["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05"]);
    const barsB = makeBars(["2025-01-01", "2025-01-02", "2025-01-04", "2025-01-05"], 200);

    const result = alignReturnsByDate(
      new Map([
        ["A", barsA],
        ["B", barsB],
      ]),
      2,
    );

    const returnsA = result.get("A")!;
    const returnsB = result.get("B")!;
    expect(returnsA.length).toBe(returnsB.length);
    // Common dates: 1, 2, 4, 5 → 3 returns
    expect(returnsA.length).toBe(3);
  });

  it("throws when no histories are provided", () => {
    expect(() => alignReturnsByDate(new Map())).toThrow(/No histories available/);
  });

  it("throws when overlap is below minimum threshold", () => {
    const barsA = makeBars(["2025-01-01", "2025-01-02", "2025-01-03"]);
    const barsB = makeBars(["2025-01-10", "2025-01-11", "2025-01-12"], 200);

    expect(() =>
      alignReturnsByDate(
        new Map([
          ["A", barsA],
          ["B", barsB],
        ]),
      ),
    ).toThrow(/Insufficient date overlap/);
  });
});

describe("the closes a correlation is computed from", () => {
  const dates = Array.from({ length: 30 }, (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`);
  const wave = (i: number) => 100 + 5 * Math.sin(i);
  const flat = (close: number) => ({ open: close, high: close, low: close, close, volume: 1 });
  const raw = (closeAt: (i: number) => number): OHLCV[] =>
    dates.map((date, i) => ({ date, ...flat(closeAt(i)) }));
  const withAdjusted = (bars: OHLCV[], adjustedAt: (i: number) => number): OHLCV[] =>
    bars.map((bar, i) => ({ ...bar, adjustedClose: adjustedAt(i) }));

  function serve(histories: Record<string, OHLCV[]>) {
    mockedGetHistory.mockImplementation(async (symbol: string) => histories[symbol]);
    return correlationTool.execute("basis", { symbols: Object.keys(histories) });
  }

  it("uses raw closes for every symbol, and says which one had no adjusted closes", async () => {
    const result = await serve({
      // Adjusted closes that move against the raw ones, so a mixed basis would show as r = -1.
      FUND: withAdjusted(raw(wave), (i) => 200 - wave(i)),
      "PENCE.L": raw(wave),
    });

    expect(result.details.returnBasis).toBe("price");
    expect(result.details.matrix.FUND["PENCE.L"]).toBeCloseTo(1, 6);
    expect(result.details.caveats).toEqual([
      expect.stringMatching(/dividends are not included.*PENCE\.L/),
    ]);
    expect(result.details.caveats[0]).not.toContain("FUND");
  });

  it("falls back to raw closes for the whole comparison when one bar lacks an adjusted close", async () => {
    const gapped = withAdjusted(raw(wave), (i) => 200 - wave(i));
    delete gapped[12].adjustedClose;

    const result = await serve({ GAP: gapped, FULL: withAdjusted(raw(wave), wave) });

    expect(result.details.returnBasis).toBe("price");
    expect(result.details.matrix.GAP.FULL).toBeCloseTo(1, 6);
  });

  it.each([0, Number.NaN])(
    "drops a day with an unusable close of %s from both series",
    async (bad) => {
      const broken = withAdjusted(raw(wave), wave);
      broken[10] = { ...broken[10], close: bad, adjustedClose: bad };

      const result = await serve({ BROKEN: broken, WHOLE: withAdjusted(raw(wave), wave) });

      expect(result.details.returnBasis).toBe("total");
      expect(result.details.matrix.BROKEN.WHOLE).toBeCloseTo(1, 6);
    },
  );
});

describe("correlationTool", () => {
  function makeBars(symbolOffset: number): OHLCV[] {
    return Array.from({ length: 30 }, (_, i) => ({
      date: `2025-01-${String(i + 1).padStart(2, "0")}`,
      open: 100 + symbolOffset + i,
      high: 101 + symbolOffset + i,
      low: 99 + symbolOffset + i,
      close: 100 + symbolOffset + i,
      volume: 1_000_000,
    }));
  }

  it("computes a matrix over survivors and reports one dropped symbol", async () => {
    mockedGetHistory.mockImplementation(async (symbol: string) => {
      if (symbol === "BAD") throw new Error("Invalid symbol BAD for yahoo");
      return makeBars(symbol === "AAPL" ? 0 : 10);
    });

    const result = await correlationTool.execute("test", {
      symbols: ["AAPL", "BAD", "MSFT"],
      period: "1y",
    });

    expect(result.content[0].text).toContain("Symbols dropped:");
    expect(result.content[0].text).toContain("BAD: Invalid symbol BAD for yahoo");
    expect(result.details.matrix).toHaveProperty("AAPL");
    expect(result.details.matrix).toHaveProperty("MSFT");
    expect(result.details.matrix).not.toHaveProperty("BAD");
  });

  it("fetches a 5y lookback and states the window in the header", async () => {
    mockedGetHistory.mockImplementation(async (symbol: string) =>
      makeBars(symbol === "AAPL" ? 0 : 10),
    );

    const result = await correlationTool.execute("test-5y", {
      symbols: ["AAPL", "MSFT"],
      period: "5y",
    });

    expect(mockedGetHistory).toHaveBeenCalledWith("AAPL", "5y", "1d");
    expect(mockedGetHistory).toHaveBeenCalledWith("MSFT", "5y", "1d");
    expect(result.content[0].text.split("\n")[0]).toBe(
      "**Correlation Matrix** (5y lookback, daily returns)",
    );
  });

  it("rejects a request with fewer than two symbols before fetching", async () => {
    await expect(correlationTool.execute("t", { symbols: ["AAPL"] })).rejects.toThrow(
      /at least 2 symbols/,
    );
    expect(mockedGetHistory).not.toHaveBeenCalled();
  });

  it("returns unavailable when fewer than two symbols have history", async () => {
    mockedGetHistory.mockImplementation(async (symbol: string) => {
      if (symbol === "AAPL") return makeBars(0);
      throw new Error(`Invalid symbol ${symbol} for yahoo`);
    });

    const result = await correlationTool.execute("test", {
      symbols: ["AAPL", "BAD1", "BAD2"],
      period: "1y",
    });

    expect(result.content[0].text).toContain("⚠ Correlation analysis unavailable");
    expect(result.content[0].text).toContain("BAD1: Invalid symbol BAD1 for yahoo");
    expect(result.content[0].text).toContain("BAD2: Invalid symbol BAD2 for yahoo");
    expect(result.details).toBeNull();
  });
});
