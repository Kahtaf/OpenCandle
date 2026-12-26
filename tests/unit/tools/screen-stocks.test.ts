import { Value } from "@sinclair/typebox/value";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/providers/tradingview.js", () => ({
  screenStocks: vi.fn(),
}));

vi.mock("../../../src/providers/wrap-provider.js", () => ({
  wrapProvider: vi.fn(),
}));

import { screenStocks } from "../../../src/providers/tradingview.js";
import { wrapProvider } from "../../../src/providers/wrap-provider.js";
import { screenStocksTool } from "../../../src/tools/market/screen-stocks.js";

describe("screen_stocks tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns formatted rows ending with the delayed-data notice", async () => {
    vi.mocked(wrapProvider).mockImplementation(async (_provider, fn) => ({
      status: "ok",
      data: await fn(),
      timestamp: "2026-06-01T00:00:00.000Z",
    }));
    vi.mocked(screenStocks).mockResolvedValue([
      {
        tvSymbol: "NASDAQ:AAPL",
        symbol: "AAPL",
        values: { close: 190.5, volume: 123456789, "RSI|60": 29.4 },
        sourceProvider: "tradingview",
        dataCaveat:
          "TradingView scanner data may be delayed about 15 minutes and comes from an unofficial endpoint.",
      },
    ]);

    const result = await screenStocksTool.execute("call-1", {
      market: "america",
      filter: [{ field: "RSI|60", op: "less", value: 30 }],
      sort: { field: "volume", direction: "desc" },
      columns: ["close", "volume", "RSI|60"],
      limit: 10,
    });

    expect(wrapProvider).toHaveBeenCalledWith("tradingview", expect.any(Function));
    expect(screenStocks).toHaveBeenCalledWith({
      market: "america",
      filter: [{ field: "RSI|60", op: "less", value: 30 }],
      sort: { field: "volume", direction: "desc" },
      columns: ["close", "volume", "RSI|60"],
      limit: 10,
    });
    expect(result.content[0]?.type).toBe("text");
    expect((result.content[0] as any).text).toContain("AAPL");
    expect((result.content[0] as any).text).toContain("~15m delayed");
    expect((result.content[0] as any).text.trim().split("\n").at(-1)).toContain("~15m delayed");
    expect(result.details).toHaveLength(1);
    expect((result.details as any).freshness).toBeUndefined();
  });

  it("names the currency of each price, and of the company figures when it differs", async () => {
    vi.mocked(wrapProvider).mockImplementation(async (_provider, fn) => ({
      status: "ok",
      data: await fn(),
      timestamp: "2026-12-26T01:52:01.000Z",
    }));
    const row = { sourceProvider: "tradingview" as const, dataCaveat: "Delayed." };
    vi.mocked(screenStocks).mockResolvedValue([
      {
        ...row,
        tvSymbol: "LSE:0HD6",
        symbol: "0HD6",
        values: { close: 289.0255, market_cap_basic: 2784306347809 },
        currency: "USD",
        fundamentalCurrency: "GBP",
      },
      {
        ...row,
        tvSymbol: "LSE:VOD",
        symbol: "VOD",
        values: { close: 127.05 },
        currency: "GBX",
        fundamentalCurrency: "GBP",
      },
    ]);

    const result = await screenStocksTool.execute("call-uk", { market: "uk" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("0HD6 (LSE:0HD6; price in USD, company figures in GBP) — close: 289.03");
    expect(text).toContain("VOD (LSE:VOD; price in GBX, company figures in GBP) — close: 127.05");
  });

  it("accepts natural comparison and field aliases in any letter case", async () => {
    vi.mocked(wrapProvider).mockImplementation(async (_provider, fn) => ({
      status: "ok",
      data: await fn(),
      timestamp: "2026-06-01T00:00:00.000Z",
    }));
    vi.mocked(screenStocks).mockResolvedValue([]);
    const args = {
      market: "america",
      columns: ["name", "RSI|14D", "total_volume", "market_cap"],
      filter: [
        { field: "market_cap", op: "GTE", value: "10B" },
        { field: "RSI|14D", op: "lt", value: 30 },
      ],
      sort: { field: "total_volume", direction: "DESC" },
      limit: 10,
    };

    expect(Value.Check(screenStocksTool.parameters, args)).toBe(true);
    await screenStocksTool.execute("call-aliases", args as any);

    expect(screenStocks).toHaveBeenCalledWith({
      market: "america",
      columns: ["name", "RSI", "volume", "market_cap_basic"],
      filter: [
        { field: "market_cap_basic", op: "egreater", value: 10_000_000_000 },
        { field: "RSI", op: "less", value: 30 },
      ],
      sort: { field: "volume", direction: "desc" },
      limit: 10,
    });
  });

  it("converts shorthand range bounds to numbers and leaves text values alone", async () => {
    vi.mocked(wrapProvider).mockImplementation(async (_provider, fn) => ({
      status: "ok",
      data: await fn(),
      timestamp: "2026-06-01T00:00:00.000Z",
    }));
    vi.mocked(screenStocks).mockResolvedValue([]);
    const sectors = ["Electronic Technology", "Technology Services"];

    await screenStocksTool.execute("call-range", {
      filter: [
        { field: "market_cap", op: "in_range", value: ["2B", "10B"] },
        { field: "RSI", op: "in_range", value: ["30", 50] },
        { field: "sector", op: "in_range", value: sectors },
        // Tokyo tickers and some company names look like numbers but are text.
        { field: "name", op: "in_range", value: ["7203", "6758"] },
        { field: "company", op: "equal", value: "3M" },
      ],
    } as any);

    expect(vi.mocked(screenStocks).mock.calls[0]?.[0].filter).toEqual([
      { field: "market_cap_basic", op: "in_range", value: [2_000_000_000, 10_000_000_000] },
      { field: "RSI", op: "in_range", value: [30, 50] },
      { field: "sector", op: "in_range", value: sectors },
      { field: "name", op: "in_range", value: ["7203", "6758"] },
      { field: "description", op: "equal", value: "3M" },
    ]);
  });

  it("normalizes percent-change aliases for mover screens", async () => {
    vi.mocked(wrapProvider).mockImplementation(async (_provider, fn) => ({
      status: "ok",
      data: await fn(),
      timestamp: "2026-06-01T00:00:00.000Z",
    }));
    vi.mocked(screenStocks).mockResolvedValue([]);

    await screenStocksTool.execute("call-movers", {
      columns: ["change_percent", "market_cap_basic"],
      filter: [{ field: "change_percent", op: "<", value: "-3" }],
      sort: { field: "change_percent", direction: "asc" },
      limit: 5,
    } as any);

    expect(screenStocks).toHaveBeenCalledWith({
      market: undefined,
      columns: ["change", "market_cap_basic"],
      filter: [{ field: "change", op: "less", value: -3 }],
      sort: { field: "change", direction: "asc" },
      limit: 5,
    });
  });

  it("labels stale cached TradingView screens with the cache timestamp", async () => {
    vi.mocked(wrapProvider).mockResolvedValue({
      status: "ok",
      data: [
        {
          tvSymbol: "NASDAQ:AAPL",
          symbol: "AAPL",
          values: { close: 190.5 },
          sourceProvider: "tradingview",
          dataCaveat:
            "TradingView scanner data may be delayed about 15 minutes and comes from an unofficial endpoint.",
        },
      ],
      timestamp: "2026-06-01T00:00:00.000Z",
      stale: true,
    });

    const result = await screenStocksTool.execute("call-stale", { market: "america" });

    const text = (result.content[0] as any).text;
    expect(text).toContain("Using cached data from");
  });

  it("includes freshness disclosure when a stale cached screen has no rows", async () => {
    vi.mocked(wrapProvider).mockResolvedValue({
      status: "ok",
      data: [],
      timestamp: "2026-06-01T00:00:00.000Z",
      stale: true,
    });

    const result = await screenStocksTool.execute("call-stale-empty", { market: "america" });

    const text = (result.content[0] as any).text;
    expect(text).toContain("No stocks matched the screen.");
    expect(text).toContain("Using cached data from");
  });

  it("returns structured unavailable text without fabricating rows", async () => {
    vi.mocked(wrapProvider).mockResolvedValue({
      status: "unavailable",
      reason: "HTTP 429 Too Many Requests",
      provider: "tradingview",
    });

    const result = await screenStocksTool.execute("call-2", { market: "america" });

    expect((result.content[0] as any).text).toContain("screening unavailable");
    expect((result.content[0] as any).text).not.toContain("RSI < 30");
    expect(result.details).toEqual([]);
  });
});
