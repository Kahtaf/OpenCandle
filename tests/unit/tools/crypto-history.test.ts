import { validateToolArguments } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { cryptoHistoryTool } from "../../../src/tools/market/crypto-history.js";

describe("get_crypto_history tool", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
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
