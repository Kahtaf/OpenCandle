import { validateToolArguments } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { candleDrawdown, cryptoHistoryTool } from "../../../src/tools/market/crypto-history.js";

describe("get_crypto_history tool", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows raw candles and source caveats without stock-daily risk metrics", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(makeOhlcRows(45)),
    });

    const result = await cryptoHistoryTool.execute("call-1", {
      id: "bitcoin",
      symbol: "BTC",
      days: 45,
    });
    const text = result.content[0].text;

    expect(text).toContain("Candle spacing");
    expect(text).toContain("volume is unavailable");
    expect(text).not.toMatch(/Annualized|Sharpe|Value at Risk/);
    expect(result.details).toMatchObject({ volumeAvailable: false });
    expect(result.details.bars).toHaveLength(45);
    for (const caveat of result.details.caveats) {
      expect(text).toContain(caveat);
    }
    expect(result.details.caveats.join(" ")).toMatch(/Candle spacing/);
    expect(result.details.caveats.join(" ")).toMatch(/volume is unavailable/);
  });

  it("reports the largest peak-to-trough decline of the fetched candles (#375)", async () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    // [time, open, high, low, close]: the high of 120 on day 2 falls to a low of 85 on day 4.
    const rows = [
      [start, 100, 110, 95, 105],
      [start + day, 105, 120, 100, 118],
      [start + 2 * day, 118, 119, 90, 95],
      [start + 3 * day, 95, 100, 85, 99],
    ];
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(rows) });

    const result = await cryptoHistoryTool.execute("call-1", {
      id: "bitcoin",
      symbol: "BTC",
      days: 7,
    });
    const text = result.content[0].text;

    expect(result.details).toMatchObject({
      maxDrawdown: {
        percent: 29.17,
        peak: { date: "2026-01-02", price: 120 },
        trough: { date: "2026-01-04", price: 85 },
      },
    });
    expect(text).toContain(
      "Largest peak-to-trough decline in these candles: -29.17% (high 120.00 on 2026-01-02 to low 85.00 on 2026-01-04)",
    );
  });

  it("shows sub-cent candle prices instead of rounding them to zero", async () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    const rows = [
      [start, 0.00001234, 0.00001312, 0.0000121, 0.00001288],
      [start + day, 0.00001288, 0.000013, 0.00001052, 0.0000111],
      // A price below one hundred-millionth still has digits to show.
      [start + 2 * day, 0.0000000004567, 0.0000000004567, 0.0000000004567, 0.0000000004567],
    ];
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(rows) });

    const result = await cryptoHistoryTool.execute("call-1", {
      id: "shiba-inu",
      symbol: "SHIB",
      days: 7,
    });
    const text = result.content[0].text;

    expect(text).toContain("O:0.00001234 H:0.00001312 L:0.00001210 C:0.00001288");
    expect(text).toContain("C:0.0000000004567");
    expect(text).toContain("(high 0.00001312 on 2026-01-01 to low 0.0000000004567 on 2026-01-03)");
    expect(text).not.toMatch(/(?<!\d)0\.00(?!\d)/);
  });

  it("never pairs a candle's own high with its own low (#375)", () => {
    const bar = (date: string, high: number, low: number) => ({
      date,
      open: low,
      high,
      low,
      close: high,
      volume: 0,
    });
    // Day 2 spans 200 down to 100 inside one candle; only day 3's low of 180
    // falls after the 200 high, a 10% decline.
    expect(
      candleDrawdown([
        bar("2026-01-01", 100, 95),
        bar("2026-01-02", 200, 100),
        bar("2026-01-03", 190, 180),
      ]),
    ).toEqual({
      percent: 10,
      peak: { date: "2026-01-02", price: 200 },
      trough: { date: "2026-01-03", price: 180 },
    });
    expect(candleDrawdown([bar("2026-01-01", 200, 50)])).toBeUndefined();
  });

  it("labels its candles with the coin id and the symbol the caller shows", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(makeOhlcRows(3)),
    });

    const result = await cryptoHistoryTool.execute("call-1", {
      id: "Bitcoin",
      symbol: "BTC",
      days: 7,
    });

    expect(result.details).toMatchObject({ id: "bitcoin", symbol: "BTC" });
  });

  it("rejects a call without the ticker the coin is shown as", () => {
    const call = (args: Record<string, unknown>) =>
      validateToolArguments(cryptoHistoryTool, {
        type: "toolCall",
        id: "call-1",
        name: "get_crypto_history",
        arguments: args,
      });

    expect(() => call({ id: "bitcoin", days: 7 })).toThrow(/symbol/);
    expect(call({ id: "bitcoin", symbol: "BTC", days: 7 })).toMatchObject({ symbol: "BTC" });
  });

  it("discloses expired cached candles when CoinGecko is down", async () => {
    const cachedAt = new Date("2026-02-20T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"], now: cachedAt });
    // Anchor the shared bucket to the frozen clock, or it never refills.
    rateLimiter.configure("coingecko", 5, 5);
    const args = { id: "bitcoin", symbol: "BTC", days: 7 };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve(makeOhlcRows(3)) });
    const live = await cryptoHistoryTool.execute("call-1", args);
    expect(live.content[0].text).not.toMatch(/stale/i);
    expect(live.details).not.toHaveProperty("stale");

    vi.setSystemTime(new Date("2026-02-20T20:00:00.000Z"));
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("not found", { status: 404 }));
    const result = await cryptoHistoryTool.execute("call-2", args);

    const notice =
      "Stale cache from 2026-02-20T12:00:00.000Z; live CoinGecko history was unavailable.";
    expect(result.content[0].text).toContain(notice);
    expect(result.details).toMatchObject({
      stale: true,
      providerTimestamp: "2026-02-20T12:00:00.000Z",
      caveats: expect.arrayContaining([notice]),
    });
  });

  it("returns no structured evidence when the provider returns no candles", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });

    const result = await cryptoHistoryTool.execute("call-1", {
      id: "bitcoin",
      symbol: "BTC",
      days: 7,
    });

    expect(result.details).toEqual([]);
  });
});

function makeOhlcRows(count: number): number[][] {
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index * 2 + Math.sin(index) * 5;
    return [start + index * 86_400_000, close - 1, close + 2, close - 3, close];
  });
}
