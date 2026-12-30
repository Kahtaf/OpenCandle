import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { searchTickerTool } from "../../../src/tools/market/search-ticker.js";

function httpFailure(status: number, statusText: string, retryAfter?: string) {
  const headers = retryAfter ? { "retry-after": retryAfter } : undefined;
  return new Response("provider refused", { status, statusText, headers });
}

/** A TradingView scan that matched one NASDAQ listing. */
function scanOf(row: [ticker: string, ...unknown[]]) {
  return {
    fields: ["name", "description", "exchange", "type", "typespecs"],
    symbols: [{ s: `NASDAQ:${row[0]}`, f: row }],
  };
}

describe("search_ticker tool", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    rateLimiter.configure("tradingview", 1000, 1000);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns Yahoo search results without calling TradingView", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          quotes: [
            {
              symbol: "AAPL",
              shortname: "Apple Inc.",
              longname: "Apple Inc.",
              quoteType: "EQUITY",
              exchange: "NMS",
              score: 12345,
            },
          ],
        }),
    });

    const result = await searchTickerTool.execute("call-yahoo", { query: "apple" });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect((result.content[0] as any).text).toContain("AAPL");
    expect(result.details).toEqual([
      {
        symbol: "AAPL",
        shortname: "Apple Inc.",
        longname: "Apple Inc.",
        quoteType: "EQUITY",
        exchange: "NMS",
        score: 12345,
      },
    ]);
  });

  it("falls back to TradingView on Yahoo 429 while preserving the Yahoo quote shape", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests", "60"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests", "60"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests", "60"))
      .mockResolvedValueOnce(
        Response.json(scanOf(["AAPL", "Apple Inc.", "NASDAQ", "stock", ["common"]])),
      );

    const resultPromise = searchTickerTool.execute("call-fallback", { query: "AAPL" });

    // A 60s Retry-After is capped at 1s before the next Yahoo attempt.
    await vi.advanceTimersByTimeAsync(999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);

    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(fetch).toHaveBeenCalledTimes(4);
    expect(String(vi.mocked(fetch).mock.calls[3][0])).toContain(
      "scanner.tradingview.com/america/scan2",
    );
    expect((result.content[0] as any).text).toContain("TradingView fallback");
    expect(result.details).toEqual([
      {
        symbol: "AAPL",
        shortname: "Apple Inc.",
        longname: "Apple Inc.",
        quoteType: "EQUITY",
        exchange: "NASDAQ",
        score: 101000,
      },
    ]);
  });

  it("falls back to TradingView when Yahoo returns no matches", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ quotes: [] }))
      .mockResolvedValueOnce(
        Response.json(scanOf(["MSFT", "Microsoft Corporation", "NASDAQ", "stock", ["common"]])),
      );

    const result = await searchTickerTool.execute("call-empty", { query: "MSFT" });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect((result.content[0] as any).text).toContain("MSFT");
    expect(result.details).toMatchObject([
      {
        symbol: "MSFT",
        longname: "Microsoft Corporation",
        quoteType: "EQUITY",
        exchange: "NASDAQ",
      },
    ]);
  });

  it("reuses the cached TradingView fallback for a repeated search", async () => {
    globalThis.fetch = vi.fn(async (url) => ({
      ok: true,
      json: async () =>
        String(url).includes("tradingview.com")
          ? { fields: ["name"], symbols: [{ s: "NASDAQ:MSFT", f: ["MSFT"] }] }
          : { quotes: [] },
    })) as unknown as typeof fetch;

    const first = await searchTickerTool.execute("call-1", { query: "MSFT" });
    const second = await searchTickerTool.execute("call-2", { query: "MSFT" });

    expect(second).toEqual(first);
    const scans = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes("tradingview.com"));
    expect(scans).toHaveLength(1);
  });

  it("tries TradingView company-name matching when an exact ticker fallback is empty", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(Response.json({ fields: ["name", "description"], symbols: [] }))
      .mockResolvedValueOnce(
        Response.json(scanOf(["AAPL", "Apple Inc.", "NASDAQ", "stock", ["common"]])),
      );

    const resultPromise = searchTickerTool.execute("call-company-fallback", { query: "apple" });
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(fetch).toHaveBeenCalledTimes(5);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[3][1]?.body)).filter[0]).toEqual({
      left: "name",
      operation: "equal",
      right: "APPLE",
    });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[4][1]?.body)).filter[0]).toEqual({
      left: "description",
      operation: "match",
      right: "apple",
    });
    expect(result.details).toMatchObject([
      {
        symbol: "AAPL",
        longname: "Apple Inc.",
        quoteType: "EQUITY",
        exchange: "NASDAQ",
      },
    ]);
  });

  it("returns a structured no-result message if Yahoo and TradingView are both unavailable", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(httpFailure(429, "Too Many Requests"))
      .mockResolvedValueOnce(httpFailure(500, "Server Error"))
      .mockResolvedValueOnce(httpFailure(500, "Server Error"))
      .mockResolvedValueOnce(httpFailure(500, "Server Error"));

    const resultPromise = searchTickerTool.execute("call-double-failure", { query: "AAPL" });
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect((result.content[0] as any).text).toContain("Yahoo search was unavailable");
    expect((result.content[0] as any).text).toContain("TradingView fallback was unavailable");
    expect(result.details).toEqual([]);
  });
});
