import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { getCryptoHistory, getCryptoPrice } from "../../../src/providers/coingecko.js";
import priceFixture from "../../fixtures/coingecko/bitcoin.json";
import ohlcFixture from "../../fixtures/coingecko/bitcoin-ohlc.json";

// The shared CoinGecko token bucket allows 5 calls at once. Each test starts
// an hour after the last one so the bucket is full again.
let clock = Date.now();

describe("coingecko provider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clock += 3_600_000;
    vi.useFakeTimers({ now: clock });
    cache.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("getCryptoPrice", () => {
    it("returns CryptoPrice for valid coin id", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(priceFixture),
      });

      const crypto = await getCryptoPrice("bitcoin");
      expect(crypto.id).toBe("bitcoin");
      expect(crypto.symbol).toBe("btc");
      expect(crypto.name).toBe("Bitcoin");
      expect(crypto.price).toBe(69420.5);
      expect(crypto.changePercent24h).toBe(1.81);
      expect(crypto.marketCap).toBe(1362000000000);
      expect(crypto.ath).toBe(73750.0);
      expect(crypto.asOf).toBe("2026-07-03T18:50:00.000Z");
      expect(crypto.circulatingSupply).toBe(19625000);
      expect(crypto.totalSupply).toBe(21000000);
      const init = vi.mocked(globalThis.fetch).mock.calls[0]?.[1];
      expect(new Headers(init?.headers).get("accept")).toBe("application/json");
      expect(new Headers(init?.headers).get("user-agent")).toContain("OpenCandle/");
    });

    it("caches results", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(priceFixture),
      });

      await getCryptoPrice("bitcoin");
      await getCryptoPrice("bitcoin");
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("getCryptoHistory", () => {
    it("returns OHLCV array for valid coin", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(ohlcFixture),
      });

      const bars = await getCryptoHistory("bitcoin", 7);
      expect(bars).toHaveLength(4);
      expect(bars[0].open).toBe(67500.0);
      expect(bars[3].close).toBe(69420.5);
      expect(bars[0].volume).toBe(0); // OHLC endpoint doesn't include volume
    });

    it.each([
      [
        [1711900800000, 1, 2, 0.5, 1],
        [1711900800000, 1, 2, 0.5, 1],
      ],
      [[1711900800000, 5, 2, 1, 4]],
      [[1711900800000, 1, 2, 0.5, null]],
    ])("rejects malformed or unordered source candles", async (...rows) => {
      globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => rows });
      await expect(getCryptoHistory("bitcoin", 1)).rejects.toThrow("Invalid CoinGecko OHLC");
    });

    it("caches history results", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(ohlcFixture),
      });

      await getCryptoHistory("bitcoin", 7);
      await getCryptoHistory("bitcoin", 7);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});
