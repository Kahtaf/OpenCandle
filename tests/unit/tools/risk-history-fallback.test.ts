import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { correlationTool } from "../../../src/tools/portfolio/correlation.js";
import { riskAnalysisTool } from "../../../src/tools/portfolio/risk-analysis.js";
import avDailyCompact from "../../fixtures/alphavantage/AAPL-time-series-daily-compact.json";
import yahooHistory5y from "../../fixtures/yahoo/AAPL-history-5y.json";

vi.mock("../../../src/config.js", () => ({
  getConfig: () => ({ alphaVantageApiKey: "av-test-key" }),
}));

const SPLIT_CAVEAT = "Alpha Vantage daily closes are not split-adjusted";

const AV_INVALID_CALL = {
  "Error Message":
    "Invalid API call. Please retry or visit the documentation (https://www.alphavantage.co/documentation/) for TIME_SERIES_DAILY.",
};

function stubProviders(yahooDown: ReadonlySet<string>, avBody: unknown = avDailyCompact) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname.includes("yahoo")) {
      const symbol = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (yahooDown.has(symbol)) return new Response("not found", { status: 404 });
      return Response.json(yahooHistory5y);
    }
    if (url.hostname === "www.alphavantage.co") return Response.json(avBody);
    throw new Error(`Unexpected provider host: ${url.hostname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  const item = result.content[0];
  if (item?.type !== "text" || item.text === undefined) throw new Error("expected text content");
  return item.text;
}

describe("risk tools use the stock history fallback chain", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 100, 100);
    rateLimiter.configure("alphavantage", 100, 100);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    cache.clear();
  });

  it("analyze_risk computes metrics from Alpha Vantage bars when Yahoo history fails", async () => {
    const fetchMock = stubProviders(new Set(["AAPL"]));

    const result = await riskAnalysisTool.execute("risk-fallback", { symbol: "AAPL" });
    const text = textOf(result);

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("alphavantage.co"))).toBe(
      true,
    );
    expect(text).toContain("**AAPL Risk Analysis** (1y lookback:");
    expect(text).toContain("Source: Alpha Vantage");
    expect(text).toContain(SPLIT_CAVEAT);
    expect(result.details).toMatchObject({ symbol: "AAPL", provider: "alphavantage" });
    expect(result.details?.caveats).toEqual([expect.stringContaining(SPLIT_CAVEAT)]);
    expect(Number.isFinite(result.details?.annualizedVolatility)).toBe(true);
  });

  it("analyze_risk attributes Yahoo with no caveats when Yahoo serves the history", async () => {
    stubProviders(new Set());

    const result = await riskAnalysisTool.execute("risk-primary", { symbol: "AAPL" });

    expect(textOf(result)).toContain("Source: Yahoo Finance");
    expect(result.details).toMatchObject({ provider: "yahoo", caveats: [] });
  });

  it("analyze_risk discloses a stale cached history instead of presenting it as fresh", async () => {
    const bars = Array.from({ length: 60 }, (_, i) => ({
      date: `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, "0")}`,
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100 + i + (i % 3),
      volume: 1_000_000,
    }));
    cache.set("yahoo:history:AAPL:1y:1d", bars, -1);
    stubProviders(new Set(["AAPL"]));

    const result = await riskAnalysisTool.execute("risk-stale", { symbol: "AAPL" });

    expect(textOf(result)).toMatch(/stale cache/i);
    expect(result.details).toMatchObject({ provider: "yahoo" });
    expect(result.details?.caveats).toEqual([expect.stringMatching(/stale cache/i)]);
  });

  it("analyze_correlation keeps a symbol whose Yahoo history fails and names its fallback source", async () => {
    stubProviders(new Set(["MSFT"]));

    const result = await correlationTool.execute("corr-fallback", {
      symbols: ["AAPL", "MSFT"],
      period: "1y",
    });
    const text = textOf(result);

    expect(result.details?.matrix).toHaveProperty("MSFT");
    expect(result.details?.dropped).toEqual([]);
    expect(result.details?.sources).toEqual({ AAPL: "yahoo", MSFT: "alphavantage" });
    expect(result.details?.caveats).toEqual([expect.stringContaining(`MSFT: ${SPLIT_CAVEAT}`)]);
    expect(text).toContain("Sources: AAPL Yahoo Finance, MSFT Alpha Vantage");
    expect(text).toContain(`MSFT: ${SPLIT_CAVEAT}`);
  });

  it("analyze_correlation drops a symbol that Alpha Vantage rejects instead of failing the matrix", async () => {
    stubProviders(new Set(["NOPE"]), AV_INVALID_CALL);

    const result = await correlationTool.execute("corr-av-invalid", {
      symbols: ["AAPL", "MSFT", "NOPE"],
      period: "1y",
    });

    expect(result.details?.matrix).toHaveProperty("AAPL");
    expect(result.details?.matrix).not.toHaveProperty("NOPE");
    expect(result.details?.dropped).toEqual([
      { symbol: "NOPE", reason: expect.stringContaining("alphavantage:") },
    ]);
  });

  it("analyze_risk reports unavailable when Yahoo fails and Alpha Vantage rejects the call", async () => {
    stubProviders(new Set(["NOPE"]), AV_INVALID_CALL);

    const result = await riskAnalysisTool.execute("risk-av-invalid", { symbol: "NOPE" });

    expect(result.details).toBeNull();
    expect(textOf(result)).toContain("Risk analysis unavailable for NOPE");
  });

  it("analyze_risk ignores Alpha Vantage bars with a missing or non-finite close", async () => {
    const series = structuredClone(avDailyCompact["Time Series (Daily)"]) as Record<
      string,
      Record<string, string>
    >;
    const dates = Object.keys(series);
    series[dates[10]]["4. close"] = "";
    series[dates[20]]["4. close"] = "Infinity";
    stubProviders(new Set(["AAPL"]), { ...avDailyCompact, "Time Series (Daily)": series });

    const result = await riskAnalysisTool.execute("risk-av-sparse", { symbol: "AAPL" });

    expect(result.details?.provider).toBe("alphavantage");
    expect(textOf(result)).toContain(`${dates.length - 2} days)`);
    expect(result.details?.maxDrawdown).toBeLessThan(0.5);
    expect(Number.isFinite(result.details?.annualizedVolatility)).toBe(true);
  });

  it("analyze_correlation drops a symbol whose Alpha Vantage history has no usable closes", async () => {
    const series = Object.fromEntries(
      Object.entries(avDailyCompact["Time Series (Daily)"]).map(([date, bar]) => [
        date,
        { ...bar, "4. close": "" },
      ]),
    );
    stubProviders(new Set(["MSFT"]), { ...avDailyCompact, "Time Series (Daily)": series });

    const result = await correlationTool.execute("corr-av-empty", {
      symbols: ["AAPL", "MSFT", "QQQ"],
      period: "1y",
    });

    expect(result.details?.matrix).not.toHaveProperty("MSFT");
    expect(result.details?.dropped).toEqual([
      { symbol: "MSFT", reason: expect.stringContaining("alphavantage:") },
    ]);
  });
});
