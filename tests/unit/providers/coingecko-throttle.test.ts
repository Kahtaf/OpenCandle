import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { getCryptoHistory, getCryptoPrice } from "../../../src/providers/coingecko.js";
import { wrapProvider } from "../../../src/providers/wrap-provider.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";
import priceFixture from "../../fixtures/coingecko/bitcoin.json";
import ohlcFixture from "../../fixtures/coingecko/bitcoin-ohlc.json";
import rateLimitedFixture from "../../fixtures/coingecko/rate-limited.json";

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function rateLimited(retryAfter?: string) {
  return {
    ok: false,
    status: 429,
    statusText: "Too Many Requests",
    headers: {
      get: (name: string) => (name.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null),
    },
    text: async () => JSON.stringify(rateLimitedFixture),
  };
}

function serverError() {
  return {
    ok: false,
    status: 500,
    statusText: "Internal Server Error",
    headers: { get: () => null },
    text: async () => "",
  };
}

function history(tracker: ProviderTracker, id: string) {
  return runWithProviderTracker(tracker, () =>
    wrapProvider("coingecko", () => getCryptoHistory(id, 7)),
  );
}

// The shared CoinGecko token bucket lives for the whole file. Each test starts
// an hour after the last one so the bucket is full again.
let clock = Date.now();

describe("coingecko throttling (HTTP 429)", () => {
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

  it("waits out a 429 without Retry-After, then succeeds with the circuit closed", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(rateLimited())
      .mockResolvedValueOnce(okResponse(ohlcFixture));
    const tracker = new ProviderTracker();

    const result = history(tracker, "bitcoin");

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: "ok", provider: "coingecko" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(tracker.isCircuitOpen("coingecko")).toBe(false);
  });

  it("honours Retry-After below the cap", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(rateLimited("20"))
      .mockResolvedValueOnce(okResponse(ohlcFixture));

    const result = history(new ProviderTracker(), "bitcoin");

    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: "ok" });
  });

  it("caps a long Retry-After at 30 seconds", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(rateLimited("600"))
      .mockResolvedValueOnce(okResponse(ohlcFixture));

    const result = history(new ProviderTracker(), "bitcoin");

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: "ok" });
  });

  it("returns rate-limited unavailable within 60s and keeps the circuit closed for later calls", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(rateLimited());
    const tracker = new ProviderTracker();

    for (const id of ["solana", "cardano"]) {
      const result = history(tracker, id);
      await vi.advanceTimersByTimeAsync(60_000);
      const settled = await result;
      expect(settled.status).toBe("unavailable");
      if (settled.status === "unavailable") {
        expect(settled.reason).toMatch(/rate limited/i);
        expect(settled.reason).toContain("429");
      }
    }
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(tracker.isCircuitOpen("coingecko")).toBe(false);

    vi.mocked(fetch).mockResolvedValue(okResponse(ohlcFixture) as unknown as Response);
    await expect(history(tracker, "bitcoin")).resolves.toMatchObject({ status: "ok" });
  });

  it.each([
    ["HTTP 500", () => vi.fn().mockResolvedValue(serverError())],
    ["network error", () => vi.fn().mockRejectedValue(new TypeError("fetch failed"))],
  ])("still opens the circuit after two real failures (%s)", async (_label, makeFetch) => {
    globalThis.fetch = makeFetch();
    const tracker = new ProviderTracker();

    for (const id of ["solana", "cardano"]) {
      const result = history(tracker, id);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toMatchObject({ status: "unavailable" });
    }
    const callsBefore = vi.mocked(fetch).mock.calls.length;

    await expect(history(tracker, "bitcoin")).resolves.toEqual({
      status: "unavailable",
      reason: "provider_circuit_open",
      provider: "coingecko",
    });
    expect(fetch).toHaveBeenCalledTimes(callsBefore);
  });

  it("sends at most 5 calls at once, then one every 12 seconds", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(priceFixture));
    const ids = ["bitcoin", "ethereum", "solana", "cardano", "ripple", "dogecoin"];

    const prices = Promise.all(ids.map((id) => getCryptoPrice(id)));

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);
    await prices;
    expect(fetch).toHaveBeenCalledTimes(6);
  });
});
