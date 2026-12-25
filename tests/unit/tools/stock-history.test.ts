import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cache } from "../../../src/infra/cache.js";
import { getDailyHistory } from "../../../src/providers/alpha-vantage.js";
import { getLseCandles } from "../../../src/providers/lse.js";
import { getHistorySeries } from "../../../src/providers/yahoo-finance.js";
import {
  fetchHistorySeriesWithFallback,
  historyRangeToStart,
  stockHistoryTool,
} from "../../../src/tools/market/stock-history.js";
import candlesFixture from "../../fixtures/lse/candles-AAPL-1d.json";

const configMock = vi.hoisted(() => ({
  alphaVantageApiKey: undefined as string | undefined,
  lseApiKey: "lse-test-key" as string | undefined,
}));
const budgetMock = vi.hoisted(() => ({ overSoftThreshold: false }));

vi.mock("../../../src/config.js", () => ({
  getConfig: () => ({ ...configMock }),
}));
vi.mock("../../../src/infra/lse-byte-budget.js", () => ({
  isOverSoftThreshold: () => budgetMock.overSoftThreshold,
}));
vi.mock("../../../src/providers/yahoo-finance.js", () => ({
  getHistorySeries: vi.fn(),
}));
vi.mock("../../../src/providers/alpha-vantage.js", () => ({
  getDailyHistory: vi.fn(),
}));
vi.mock("../../../src/providers/lse.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/providers/lse.js")>();
  return { ...actual, getLseCandles: vi.fn() };
});

describe("get_stock_history tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configMock.alphaVantageApiKey = undefined;
    configMock.lseApiKey = "lse-test-key";
    budgetMock.overSoftThreshold = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("falls back to LSE for intraday history and maps candles to OHLCV", async () => {
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));
    vi.mocked(getLseCandles).mockResolvedValue(candlesFixture);

    const result = await stockHistoryTool.execute("call-1", {
      symbol: "aapl",
      range: "5d",
      interval: "5m",
    });

    expect(result.details[0]).toEqual({
      date: candlesFixture[0].ts.slice(0, 10),
      timestamp: Date.parse(`${candlesFixture[0].ts}Z`) / 1_000,
      open: candlesFixture[0].open,
      high: candlesFixture[0].high,
      low: candlesFixture[0].low,
      close: candlesFixture[0].close,
      volume: candlesFixture[0].volume,
    });
    expect(result.content[0]).toMatchObject({ type: "text" });
    if (result.content[0].type !== "text") throw new Error("expected text content");
    expect(result.content[0].text).not.toContain("Stock history unavailable");
  });

  it("renames the weekly interval when the chain reaches LSE", async () => {
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));
    vi.mocked(getLseCandles).mockResolvedValue(candlesFixture);

    await stockHistoryTool.execute("call-2", {
      symbol: "AAPL",
      range: "1y",
      interval: "1wk",
    });

    expect(getLseCandles).toHaveBeenCalledWith(
      "AAPL",
      "1w",
      expect.objectContaining({ order: "asc" }),
    );
  });

  it("preserves the no-alternate-source message for intraday history without an LSE key", async () => {
    configMock.lseApiKey = undefined;
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));

    const result = await stockHistoryTool.execute("call-3", {
      symbol: "AAPL",
      interval: "5m",
    });

    expect(result.content[0]).toMatchObject({ type: "text" });
    if (result.content[0].type !== "text") throw new Error("expected text content");
    expect(result.content[0].text).toContain("No alternate source for 5m data.");
    expect(getLseCandles).not.toHaveBeenCalled();
  });

  it("tries daily history in Yahoo, Alpha Vantage, then LSE order", async () => {
    configMock.alphaVantageApiKey = "av-test-key";
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));
    vi.mocked(getDailyHistory).mockRejectedValue(new Error("Alpha Vantage unavailable"));
    vi.mocked(getLseCandles).mockResolvedValue(candlesFixture);

    const result = await stockHistoryTool.execute("call-4", {
      symbol: "AAPL",
      range: "1y",
      interval: "1d",
    });

    expect(result.details).toHaveLength(candlesFixture.length);
    expect(getHistorySeries).toHaveBeenCalledOnce();
    expect(getDailyHistory).toHaveBeenCalledOnce();
    expect(getLseCandles).toHaveBeenCalledOnce();
    expect(vi.mocked(getHistorySeries).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(getDailyHistory).mock.invocationCallOrder[0],
    );
    expect(vi.mocked(getDailyHistory).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(getLseCandles).mock.invocationCallOrder[0],
    );
  });

  it("removes LSE from the chain when the byte budget is over its soft threshold", async () => {
    budgetMock.overSoftThreshold = true;
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));

    const result = await stockHistoryTool.execute("call-5", {
      symbol: "AAPL",
      interval: "5m",
    });

    expect(result.content[0]).toMatchObject({ type: "text" });
    if (result.content[0].type !== "text") throw new Error("expected text content");
    expect(result.content[0].text).toContain("No alternate source for 5m data.");
    expect(getLseCandles).not.toHaveBeenCalled();
  });

  it("converts deep ranges to a date-only LSE start and omits start for max", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T12:34:56.000Z"));
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));
    vi.mocked(getLseCandles).mockResolvedValue(candlesFixture);

    await stockHistoryTool.execute("call-6", {
      symbol: "AAPL",
      range: "10y",
      interval: "1h",
    });

    expect(getLseCandles).toHaveBeenLastCalledWith("AAPL", "1h", {
      start: "2016-07-16",
      order: "asc",
    });

    await stockHistoryTool.execute("call-7", {
      symbol: "AAPL",
      range: "max",
      interval: "1h",
    });

    expect(getLseCandles).toHaveBeenLastCalledWith("AAPL", "1h", { order: "asc" });
  });

  it("discloses stale history in text and structured freshness details", async () => {
    const bars = candlesFixture.map((row) => ({
      date: row.ts.slice(0, 10),
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    }));
    const staleCache = new Cache();
    staleCache.set("history", bars, 60_000);
    vi.mocked(getHistorySeries).mockImplementation(async () => ({
      bars: staleCache.getStale<typeof bars>("history", 86_400_000)!.value,
      venue: { exchangeTimezone: "America/New_York" },
    }));

    const result = await stockHistoryTool.execute("call-stale", {
      symbol: "AAPL",
      range: "1y",
      interval: "1d",
    });

    expect(result.details).toMatchObject({
      bars,
      provider: "yahoo",
      stale: true,
      providerTimestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      freshness: { cacheStatus: "stale" },
    });
    expect(result.content[0]).toMatchObject({ type: "text" });
    if (result.content[0].type !== "text") throw new Error("expected text content");
    expect(result.content[0].text).toMatch(/stale cache/i);
  });
});

describe("get_stock_history freshness on a non-US listing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("judges a stale London series by London's session, not a New York holiday", async () => {
    // Thanksgiving 2026-11-26, 10:00 ET: New York is closed, London trades.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-26T15:00:00.000Z") });
    const bars = [
      {
        date: "2026-11-25",
        timestamp: Date.parse("2026-11-25T08:00:00.000Z") / 1000,
        open: 1,
        high: 1,
        low: 1,
        close: 1,
        volume: 1,
      },
    ];
    const staleCache = new Cache();
    staleCache.set("history", bars, 60_000);
    vi.mocked(getHistorySeries).mockImplementation(async () => ({
      bars: staleCache.getStale<typeof bars>("history", 86_400_000)!.value,
      venue: {
        exchangeTimezone: "Europe/London",
        regularSession: { start: "2026-11-26T08:00:00.000Z", end: "2026-11-26T16:30:00.000Z" },
      },
    }));

    const result = await stockHistoryTool.execute("call-london-stale", {
      symbol: "VOD.L",
      range: "5d",
      interval: "1d",
    });

    expect(result.details).toMatchObject({
      freshness: { marketSession: "open", isStaleForSession: true },
    });
    if (result.content[0].type !== "text") throw new Error("expected text content");
    expect(result.content[0].text).toContain(
      "Last available price as of 2026-11-25. This is not a live quote.",
    );
  });
});

describe("historyRangeToStart", () => {
  const now = new Date("2026-06-15T12:00:00Z");

  it.each([
    ["1d", "2026-06-14"],
    ["5d", "2026-06-10"],
    ["1mo", "2026-05-15"],
    ["3mo", "2026-03-15"],
    ["6mo", "2025-12-15"],
    ["ytd", "2026-01-01"],
    ["1y", "2025-06-15"],
    ["2y", "2024-06-15"],
    ["5y", "2021-06-15"],
    ["10y", "2016-06-15"],
    ["max", undefined],
  ] as const)("starts the %s LSE window at %s", (range, start) => {
    expect(historyRangeToStart(range, now)).toBe(start);
  });

  it.each([
    ["1mo", "2026-03-31", "2026-02-28"],
    ["1mo", "2028-03-31", "2028-02-29"],
    ["1mo", "2026-05-31", "2026-04-30"],
    ["3mo", "2026-05-31", "2026-02-28"],
    ["6mo", "2026-08-31", "2026-02-28"],
    ["1mo", "2026-01-31", "2025-12-31"],
    ["1y", "2028-02-29", "2027-02-28"],
  ] as const)("starts a %s window taken on %s at %s, not days later", (range, from, start) => {
    expect(historyRangeToStart(range, new Date(`${from}T12:00:00Z`))).toBe(start);
  });
});

describe("fallback history venue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configMock.alphaVantageApiKey = undefined;
    configMock.lseApiKey = "lse-test-key";
    budgetMock.overSoftThreshold = false;
    vi.mocked(getHistorySeries).mockRejectedValue(new Error("Yahoo unavailable"));
    vi.mocked(getLseCandles).mockResolvedValue(candlesFixture);
  });

  async function venueOf(symbol: string) {
    const result = await fetchHistorySeriesWithFallback(symbol, "5d", "1d");
    if (result.status !== "ok") throw new Error(`expected ok, got ${result.status}`);
    return result.data.venue;
  }

  it.each([
    ["VOD.L", "Europe/London"],
    ["bp.uk", "Europe/London"],
    ["SHOP.TO", "America/Toronto"],
    ["AAPL", "America/New_York"],
    ["BRK-B", "America/New_York"],
  ])("labels London Strategic Edge bars for %s with the %s session", async (symbol, timezone) => {
    expect(await venueOf(symbol)).toEqual({ exchangeTimezone: timezone });
  });

  it("gives Alpha Vantage bars the listing's venue, and none when the suffix is unknown", async () => {
    configMock.alphaVantageApiKey = "av-test-key";
    vi.mocked(getDailyHistory).mockResolvedValue([
      { date: "2026-12-08", open: 1, high: 1, low: 1, close: 1, volume: 1 },
    ]);

    expect(await venueOf("AAPL")).toEqual({ exchangeTimezone: "America/New_York" });
    expect(await venueOf("7203.T")).toEqual({});
  });
});
