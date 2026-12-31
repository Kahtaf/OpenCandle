import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import {
  type BacktestResult,
  backtestTool,
  runBacktest,
} from "../../../src/tools/technical/backtest.js";
import { computeSMA } from "../../../src/tools/technical/indicators.js";
import type { OHLCV } from "../../../src/types/market.js";
import { firstText } from "../../support/tool-text.js";

// Generate deterministic uptrending bars. Opens are deliberately offset from
// closes so fill-price assertions can tell them apart.
function makeUptrend(days: number): OHLCV[] {
  return Array.from({ length: days }, (_, i) => ({
    date: `2024-01-${String(i + 1).padStart(2, "0")}`,
    open: 100 + i * 0.5 + 0.2,
    high: 101 + i * 0.5,
    low: 99 + i * 0.5,
    close: 100 + i * 0.5,
    volume: 1_000_000,
  }));
}

// Generate bars that oscillate for mean-reversion testing
/** Bars that open and close at the same price, one point inside the day's range. */
function priceBars(datePrefix: string, count: number, priceAt: (index: number) => number): OHLCV[] {
  return Array.from({ length: count }, (_, i) => {
    const price = priceAt(i);
    return {
      date: `${datePrefix}${i}`,
      open: price,
      high: price + 1,
      low: price - 1,
      close: price,
      volume: 1_000_000,
    };
  });
}

/** Swings between 90 and 110 over ~30 day cycles. */
function makeOscillating(days: number): OHLCV[] {
  return priceBars("o", days, (i) => 100 + 10 * Math.sin((i / 15) * Math.PI));
}

function expectFiniteBacktestResult(result: BacktestResult): void {
  expect(Number.isFinite(result.totalReturn)).toBe(true);
  expect(Number.isFinite(result.buyAndHoldReturn)).toBe(true);
  expect(Number.isFinite(result.maxDrawdown)).toBe(true);
  for (const trade of result.tradeLog) {
    expect(Number.isFinite(trade.price)).toBe(true);
    if (trade.pnl != null) expect(Number.isFinite(trade.pnl)).toBe(true);
  }
}

describe("runBacktest", () => {
  it("scores buy-and-hold from the first bar the strategy could trade", () => {
    const bars = makeUptrend(100);
    const result = runBacktest(bars, "sma_crossover", { costBps: 0 });

    // The 50-day average first exists at bar 49, so the first possible fill is bar 50's open.
    expect(result.startDate).toBe(bars[50].date);
    expect(result.buyAndHoldReturn).toBeCloseTo(bars[99].close / bars[50].open - 1, 10);
    // Always invested in a steady uptrend, the strategy is buy-and-hold.
    expect(result.totalReturn).toBeCloseTo(result.buyAndHoldReturn, 10);
  });

  it("uses bars before the start date only to warm up the averages", () => {
    const bars = priceBars("", 300, (i) => 100 + i).map((bar, i) => ({
      ...bar,
      date: `d${String(i).padStart(4, "0")}`,
    }));
    const result = runBacktest(bars, "sma_50_200_crossover", { costBps: 0, startDate: "d0250" });

    expect(result).toMatchObject({ startDate: "d0250", endDate: "d0299", tradingDays: 50 });
    expect(result.tradeLog[0]).toMatchObject({ type: "buy", date: "d0250" });
    expect(result.buyAndHoldReturn).toBeCloseTo(399 / 350 - 1, 10);
    expect(result.totalReturn).toBeCloseTo(result.buyAndHoldReturn, 10);
  });

  it("never lets later prices change an earlier fill", () => {
    const bars = makeOscillating(260);
    const corrupted = bars.map((bar, i) =>
      i < 200 ? bar : { ...bar, open: 500, high: 501, low: 499, close: 500 },
    );
    for (const strategy of ["sma_crossover", "rsi_mean_reversion"] as const) {
      const early = (input: OHLCV[]) =>
        runBacktest(input, strategy).tradeLog.filter((t) => Number(t.date.slice(1)) < 200);
      expect(early(bars).length).toBeGreaterThan(0);
      expect(early(corrupted)).toEqual(early(bars));
    }
  });

  it("SMA 50/200 crossover requires enough data for the 200-day average", () => {
    const bars = makeUptrend(100);
    const result = runBacktest(bars, "sma_50_200_crossover");
    expect(result.strategy).toBe("sma_50_200_crossover");
    expect(result.trades).toBe(0);
  });

  it("counts round trips and wins on oscillating data", () => {
    const bars = makeOscillating(200);
    const result = runBacktest(bars, "rsi_mean_reversion");
    expect(result.trades).toBe(6);
    expect(result.winRate).toBe(1);
  });

  it("returns zero trades when insufficient data", () => {
    const bars = makeUptrend(10); // Not enough for SMA(50)
    const result = runBacktest(bars, "sma_crossover");
    expect(result.trades).toBe(0);
  });

  it("SMA crossover: captures mark-to-market drawdown when position stays open", () => {
    // Build: 60-bar uptrend → buy signal, then 10-bar mild decline that
    // ends the data (position force-closed). The decline is small enough
    // that SMA20 stays above SMA50, so no sell signal fires.
    // With the bug: equity stays at 1.0 until force-close, drawdown = 0.
    // With the fix: mark-to-market equity drops during the decline.
    const bars: OHLCV[] = [];
    for (let i = 0; i < 60; i++) {
      bars.push({
        date: `2024-01-${String(i + 1).padStart(2, "0")}`,
        open: 100 + i * 0.5,
        high: 101 + i * 0.5,
        low: 99 + i * 0.5,
        close: 100 + i * 0.5,
        volume: 1_000_000,
      });
    }
    const peakPrice = bars[bars.length - 1].close; // ~129.5
    // Decline 15% over 10 bars — too gentle/short to flip SMA20 < SMA50
    for (let i = 0; i < 10; i++) {
      const price = peakPrice * (1 - (0.15 * (i + 1)) / 10);
      bars.push({
        date: `2024-03-${String(i + 1).padStart(2, "0")}`,
        open: price,
        high: price + 1,
        low: price - 1,
        close: price,
        volume: 1_000_000,
      });
    }

    const result = runBacktest(bars, "sma_crossover");
    // Position should still be open at end (force-closed)
    // Max drawdown should reflect the ~15% unrealized loss
    expect(result.maxDrawdown).toBeGreaterThan(0.05);
  });

  it("fills signals at the next bar's open, not the signal bar's close", () => {
    const bars = makeUptrend(120);
    const result = runBacktest(bars, "sma_crossover", { costBps: 0 });
    const openByDate = new Map(bars.map((bar) => [bar.date, bar.open]));
    const lastDate = bars[bars.length - 1].date;
    expect(result.tradeLog.length).toBeGreaterThan(0);
    for (const trade of result.tradeLog) {
      // The forced liquidation of a still-open position reports at the final
      // close; every signal-driven fill must use its bar's open.
      if (trade.type === "sell" && trade.date === lastDate) continue;
      expect(trade.price).toBeCloseTo(openByDate.get(trade.date) ?? Number.NaN, 6);
    }
  });

  it("reports a final-bar entry signal as pending instead of a phantom trade", () => {
    // Downtrend then rally, sliced so the SMA20>SMA50 cross lands exactly on
    // the last bar — there is no next open to fill at.
    const raw = [
      ...priceBars("d", 60, (i) => 200 - i * 1.5),
      ...priceBars("u", 60, (i) => 110 + i * 2),
    ];
    const closes = raw.map((bar) => bar.close);
    const sma20 = computeSMA(closes, 20);
    const sma50 = computeSMA(closes, 50);
    let crossIdx = -1;
    for (let barIdx = 49; barIdx < raw.length; barIdx++) {
      if (sma20[barIdx - 19] > sma50[barIdx - 49]) {
        crossIdx = barIdx;
        break;
      }
    }
    expect(crossIdx).toBeGreaterThan(49);

    const bars = raw.slice(0, crossIdx + 1);
    const result = runBacktest(bars, "sma_crossover", { costBps: 0 });

    expect(result.trades).toBe(0);
    expect(result.forcedClosures).toBe(0);
    expect(result.tradeLog).toHaveLength(0);
    expect(result.pendingSignal).toEqual({ type: "buy", date: bars[bars.length - 1].date });
    expect(result.totalReturn).toBe(0);
  });

  it("does not count a final-bar exit signal as a filled trade", () => {
    const raw = [
      ...priceBars("d", 60, (i) => 200 - i * 1.5),
      ...priceBars("u", 80, (i) => 110 + i * 2),
      ...priceBars("r", 80, (i) => 270 - i * 2),
    ];

    const closes = raw.map((bar) => bar.close);
    const sma20 = computeSMA(closes, 20);
    const sma50 = computeSMA(closes, 50);
    let entered = false;
    let exitIdx = -1;
    for (let barIdx = 49; barIdx < raw.length; barIdx++) {
      const bullish = sma20[barIdx - 19] > sma50[barIdx - 49];
      if (!entered && bullish) {
        entered = true;
        continue;
      }
      if (entered && !bullish) {
        exitIdx = barIdx;
        break;
      }
    }
    expect(exitIdx).toBeGreaterThan(49);

    const bars = raw.slice(0, exitIdx + 1);
    const result = runBacktest(bars, "sma_crossover", { costBps: 0 });
    const forcedSells = result.tradeLog.filter((trade) => trade.type === "sell" && trade.forced);
    const signalSells = result.tradeLog.filter((trade) => trade.type === "sell" && !trade.forced);

    expect(result.pendingSignal).toEqual({ type: "sell", date: bars[bars.length - 1].date });
    expect(result.trades).toBe(0);
    expect(result.forcedClosures).toBe(1);
    expect(signalSells).toHaveLength(0);
    expect(forcedSells).toHaveLength(1);
    expect(result.totalReturn).not.toBe(0);
  });

  it("applies a flat per-side cost to every fill", () => {
    const bars = makeOscillating(200);
    const gross = runBacktest(bars, "rsi_mean_reversion", { costBps: 0 });
    const net = runBacktest(bars, "rsi_mean_reversion", { costBps: 50 });

    expect(gross.trades).toBeGreaterThan(0);
    expect(net.trades).toBe(gross.trades);
    expect(net.totalReturn).toBeLessThan(gross.totalReturn);
    expect(net.costBpsPerSide).toBe(50);
    expect(gross.costBpsPerSide).toBe(0);
    // Leaving the cost out must not make the backtest free of costs.
    expect(runBacktest(bars, "rsi_mean_reversion").costBpsPerSide).toBeGreaterThan(0);
  });

  it("does not trade RSI mean reversion on a price that never moves", () => {
    const flat = makeUptrend(60).map((bar) => ({
      ...bar,
      open: 100,
      high: 100,
      low: 100,
      close: 100,
    }));

    expect(runBacktest(flat, "rsi_mean_reversion").tradeLog).toEqual([]);
  });

  it("does not emit NaN or Infinity for zero-close history", () => {
    const bars = makeUptrend(260);
    bars[0] = { ...bars[0], close: 0 };
    bars[210] = { ...bars[210], close: 0 };

    expectFiniteBacktestResult(runBacktest(bars, "sma_crossover"));
    expectFiniteBacktestResult(runBacktest(bars, "sma_50_200_crossover"));
    expectFiniteBacktestResult(runBacktest(bars, "rsi_mean_reversion"));
  });
});

describe("backtest_strategy tool", () => {
  const LAST_DAY = Date.UTC(2026, 11, 30, 14, 30) / 1000;
  const requested: string[] = [];

  /** Serves `days` consecutive daily bars ending 2026-12-30, whatever range is asked for. */
  function serveHistory(days: number, priceAt: (daysBeforeEnd: number) => number): void {
    const back = Array.from({ length: days }, (_, i) => days - 1 - i);
    const prices = back.map(priceAt);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        requested.push(String(url));
        return Response.json({
          chart: {
            result: [
              {
                meta: { currency: "USD", symbol: "TEST", exchangeTimezoneName: "America/New_York" },
                timestamp: back.map((d) => LAST_DAY - d * 86_400),
                indicators: {
                  quote: [
                    {
                      open: prices,
                      high: prices,
                      low: prices,
                      close: prices,
                      volume: prices.map(() => 1000),
                    },
                  ],
                },
              },
            ],
          },
        });
      }),
    );
  }

  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    requested.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    cache.clear();
  });

  const run = (args: Partial<Parameters<typeof backtestTool.execute>[1]> = {}) =>
    backtestTool.execute("t", {
      symbol: "TEST",
      strategy: "sma_50_200_crossover",
      period: "1y",
      cost_bps: 0,
      ...args,
    });

  it("warms up on earlier history so the whole requested period is tested", async () => {
    serveHistory(730, (d) => 1000 - d);

    const result = await run();

    expect(requested[0]).toContain("range=2y");
    expect(firstText(result)).toContain("(2025-12-30 to 2026-12-30, 366 days)");
    expect((result.details as BacktestResult).tradeLog[0].date).toBe("2025-12-30");
    expect(firstText(result)).toContain("Outperformance: +0.00%");
    expect(firstText(result)).toContain("matched buy-and-hold");
    expect(firstText(result)).not.toMatch(/outperformed|shorter than/);
  });

  it("gives no verdict when the strategy never traded", async () => {
    serveHistory(730, (d) => 100 + d);

    const text = firstText(await run());

    expect(text).toContain("never bought");
    expect(text).not.toMatch(/outperformed/);
    expect(text).toContain("Outperformance: not judged");
  });

  it("says when a young listing leaves less than the requested period", async () => {
    serveHistory(300, (d) => 1000 - d);

    const text = firstText(await run());

    expect(text).toContain("shorter than the requested 1y");
    expect(text).toContain("100 days)");
  });
});
