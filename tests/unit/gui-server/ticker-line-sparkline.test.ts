import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchTickerLineSparkline } from "../../../gui/server/ticker-line-sparkline.js";
import { cache } from "../../../src/infra/cache.js";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

function tickerLineJson(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

describe("Ticker Line sparkline proxy", () => {
  beforeEach(() => cache.clear());

  afterEach(() => {
    cache.clear();
    vi.unstubAllGlobals();
  });

  it("fetches a market-aware chart once and caches it", async () => {
    const providerFetch = vi
      .fn()
      .mockResolvedValue(tickerLineJson({ dataAsOf: "2026-08-01T00:00:00.000Z", svg: SVG }));
    vi.stubGlobal("fetch", providerFetch);

    await expect(fetchTickerLineSparkline("BTC-USD", "crypto")).resolves.toEqual({
      status: "ok",
      sparkline: { svg: SVG, dataAsOf: "2026-08-01T00:00:00.000Z", stale: false },
    });
    await expect(fetchTickerLineSparkline("BTC-USD", "crypto")).resolves.toMatchObject({
      status: "ok",
    });

    expect(providerFetch).toHaveBeenCalledOnce();
    expect(String(providerFetch.mock.calls[0][0])).toMatch(
      /^https:\/\/ticker-line\.com\/v1\/sparkline\?/,
    );
    expect(String(providerFetch.mock.calls[0][0])).toContain(
      "ticker=BTC%2FUSD&market=crypto&timeframe=1d",
    );
    expect(String(providerFetch.mock.calls[0][0])).toContain("format=json");
  });

  it("coalesces concurrent cold-cache requests for the same instrument", async () => {
    const providerFetch = vi
      .fn()
      .mockResolvedValue(tickerLineJson({ dataAsOf: "2026-08-01T00:00:00.000Z", svg: SVG }));
    vi.stubGlobal("fetch", providerFetch);

    const results = await Promise.all([
      fetchTickerLineSparkline("AAPL", "equity"),
      fetchTickerLineSparkline("AAPL", "equity"),
    ]);

    expect(results).toEqual([
      expect.objectContaining({ status: "ok" }),
      expect.objectContaining({ status: "ok" }),
    ]);
    expect(providerFetch).toHaveBeenCalledOnce();
  });

  it("rejects unsupported symbols without contacting the provider", async () => {
    const providerFetch = vi.fn();
    vi.stubGlobal("fetch", providerFetch);

    await expect(fetchTickerLineSparkline("ES=F", "unknown")).resolves.toEqual({
      status: "invalid_request",
      reason: "Unsupported Ticker Line instrument",
    });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("rejects a provider response without a valid SVG", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(tickerLineJson({ dataAsOf: "2026-08-01T00:00:00.000Z", svg: "nope" })),
    );

    await expect(fetchTickerLineSparkline("AAPL", "equity")).resolves.toEqual({
      status: "unavailable",
      reason: "Ticker Line did not return a valid SVG",
    });
  });

  it("does not cache Ticker Line's HTTP-200 semantic error answer", async () => {
    const providerFetch = vi
      .fn()
      .mockImplementation(async () =>
        tickerLineJson(
          { dataAsOf: "2026-08-01T00:00:00.000Z", svg: SVG },
          { "x-error-code": "INSUFFICIENT_DATA", "x-error-status": "422" },
        ),
      );
    vi.stubGlobal("fetch", providerFetch);

    await expect(fetchTickerLineSparkline("AAPL", "equity")).resolves.toEqual({
      status: "unavailable",
      reason: "Ticker Line unavailable: INSUFFICIENT_DATA",
    });
    await fetchTickerLineSparkline("AAPL", "equity");
    expect(providerFetch).toHaveBeenCalledTimes(2);
  });

  it("passes a STALE answer through as stale data without caching it", async () => {
    const providerFetch = vi
      .fn()
      .mockImplementation(async () =>
        tickerLineJson({ dataAsOf: "2026-07-30T20:00:00.000Z", svg: SVG }, { "x-cache": "STALE" }),
      );
    vi.stubGlobal("fetch", providerFetch);

    await expect(fetchTickerLineSparkline("AAPL", "equity")).resolves.toEqual({
      status: "ok",
      sparkline: { svg: SVG, dataAsOf: "2026-07-30T20:00:00.000Z", stale: true },
    });
    // Ticker Line refreshes in the background, so the next poll asks again
    // rather than pinning the stale chart for the full cache window.
    await fetchTickerLineSparkline("AAPL", "equity");
    expect(providerFetch).toHaveBeenCalledTimes(2);
  });

  it("stops streaming a response as soon as it exceeds the size limit", async () => {
    const cancelStream = vi.fn();
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(300 * 1024));
        controller.enqueue(new Uint8Array(300 * 1024));
      },
      cancel: cancelStream,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(oversizedBody)));

    await expect(fetchTickerLineSparkline("AAPL", "equity")).resolves.toEqual({
      status: "unavailable",
      reason: "Ticker Line response exceeded the size limit",
    });
    expect(cancelStream).toHaveBeenCalledOnce();
  });
});
