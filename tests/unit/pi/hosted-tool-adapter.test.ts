import { Value } from "@sinclair/typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { getHostedOpenCandleToolDefinitions } from "../../../src/pi/hosted-tool-adapter.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import exaMcpFixture from "../../fixtures/exa/mcp-json-response.json";
import finnhubNewsFixture from "../../fixtures/finnhub/company-news.json";
import braveNewsFixture from "../../fixtures/web-search/brave-news.json";
import yahooQuoteFixture from "../../fixtures/yahoo/AAPL-quote.json";

const hasCredential = vi.hoisted(() => vi.fn(() => false));

vi.mock("../../../src/onboarding/providers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/onboarding/providers.js")>();
  return { ...actual, hasCredential };
});

vi.mock("../../../src/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/config.js")>();
  return {
    ...actual,
    getConfig: () => ({
      ...actual.getConfig(),
      braveApiKey: "test-key",
      exaApiKey: undefined,
      finnhubApiKey: "test-key",
    }),
  };
});

const HOST_FIXTURES: Record<string, unknown> = {
  "api.search.brave.com": braveNewsFixture,
  "finnhub.io": finnhubNewsFixture,
  "mcp.exa.ai": exaMcpFixture,
  "query1.finance.yahoo.com": yahooQuoteFixture,
};

describe("hosted tool adapter", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    cache.clear();
  });

  beforeEach(() => {
    hasCredential.mockReset();
    hasCredential.mockReturnValue(false);
  });

  it("registers only tools with a complete direct-browser provider path", () => {
    expect(getHostedOpenCandleToolDefinitions().map((tool) => tool.name)).toEqual([
      "get_crypto_price",
      "get_crypto_history",
      "get_event_probabilities",
    ]);
  });

  it("advertises only daily stock history until an intraday-capable relay is available", () => {
    hasCredential.mockReturnValue(true);
    const directHistory = getHostedOpenCandleToolDefinitions().find(
      (tool) => tool.name === "get_stock_history",
    );
    const relayedHistory = getHostedOpenCandleToolDefinitions({ relayProviders: ["yahoo"] }).find(
      (tool) => tool.name === "get_stock_history",
    );

    expect(directHistory).toBeDefined();
    expect(Value.Check(directHistory?.parameters, { symbol: "AAPL", interval: "1d" })).toBe(true);
    expect(Value.Check(directHistory?.parameters, { symbol: "AAPL", interval: "1m" })).toBe(false);
    expect(Value.Check(relayedHistory?.parameters, { symbol: "AAPL", interval: "1m" })).toBe(true);
  });

  it("advertises only daily price comparisons until an intraday-capable relay is available", () => {
    hasCredential.mockReturnValue(true);
    const directComparison = getHostedOpenCandleToolDefinitions().find(
      (tool) => tool.name === "get_price_comparison",
    );
    const relayedComparison = getHostedOpenCandleToolDefinitions({
      relayProviders: ["yahoo"],
    }).find((tool) => tool.name === "get_price_comparison");
    const dailyArgs = { symbols: ["AAPL", "MSFT"], range: "1mo", interval: "1wk" };
    const intradayArgs = { symbols: ["AAPL", "MSFT"], range: "1d", interval: "1m" };

    expect(directComparison).toBeDefined();
    expect(Value.Check(directComparison?.parameters, dailyArgs)).toBe(true);
    expect(Value.Check(directComparison?.parameters, intradayArgs)).toBe(false);
    expect(Value.Check(relayedComparison?.parameters, intradayArgs)).toBe(true);
  });

  it("advertises direct Alpha Vantage quotes when its key is configured", () => {
    hasCredential.mockReturnValue(true);
    expect(getHostedOpenCandleToolDefinitions().map((tool) => tool.name)).toContain(
      "get_stock_quote",
    );
  });

  it("does not advertise an API-key provider from relay negotiation alone", () => {
    const withoutKey = getHostedOpenCandleToolDefinitions({ relayProviders: ["lse"] }).map(
      (tool) => tool.name,
    );
    hasCredential.mockImplementation((provider) => provider === "lse");
    const withKey = getHostedOpenCandleToolDefinitions({ relayProviders: ["lse"] }).map(
      (tool) => tool.name,
    );

    expect(withoutKey).not.toContain("get_stock_history");
    expect(withoutKey).not.toContain("get_price_comparison");
    expect(withoutKey).not.toContain("get_financials");
    expect(withKey).toEqual(
      expect.arrayContaining(["get_stock_history", "get_price_comparison", "get_financials"]),
    );
  });

  it("does not advertise DCF until its required Yahoo quote path is available", () => {
    const directNames = getHostedOpenCandleToolDefinitions().map((tool) => tool.name);
    const yahooNames = getHostedOpenCandleToolDefinitions({ relayProviders: ["yahoo"] }).map(
      (tool) => tool.name,
    );

    expect(directNames).not.toContain("compute_dcf");
    expect(yahooNames).toContain("compute_dcf");
  });

  it("restricts hosted stock screening to the TradingView markets accepted by the relay", () => {
    const screener = getHostedOpenCandleToolDefinitions({
      relayProviders: ["tradingview"],
    }).find((tool) => tool.name === "screen_stocks");

    expect(screener).toBeDefined();
    expect(Value.Check(screener?.parameters, { market: "america" })).toBe(true);
    expect(Value.Check(screener?.parameters, { market: "global" })).toBe(true);
    expect(Value.Check(screener?.parameters, { market: "germany" })).toBe(false);
  });

  it("registers HTTP-backed tools only when their relay providers are negotiated", () => {
    hasCredential.mockImplementation((provider) =>
      ["alpha_vantage", "brave", "fred"].includes(String(provider)),
    );
    const names = getHostedOpenCandleToolDefinitions({
      relayProviders: ["brave", "exa", "fear_greed", "fred", "tradingview", "yahoo"],
    }).map((tool) => tool.name);

    expect(names).toEqual([
      "search_ticker",
      "get_stock_quote",
      "get_stock_history",
      "get_price_comparison",
      "screen_stocks",
      "get_crypto_price",
      "get_crypto_history",
      "get_company_overview",
      "get_financials",
      "get_earnings",
      "compute_dcf",
      "compare_companies",
      "get_event_probabilities",
      "get_economic_data",
      "get_fear_greed",
      "get_technical_indicators",
      "backtest_strategy",
      "analyze_risk",
      "analyze_correlation",
      "analyze_holdings_overlap",
      "get_option_chain",
      "search_web",
      "get_sentiment_summary",
    ]);
  });

  it("offers company overviews and comparisons without a key only where Yahoo is relayed", () => {
    const names = (relayProviders: string[]) =>
      getHostedOpenCandleToolDefinitions({ relayProviders }).map((tool) => tool.name);

    expect(names(["yahoo"])).toEqual(
      expect.arrayContaining(["get_company_overview", "compare_companies"]),
    );
    expect(names(["yahoo"])).not.toContain("get_earnings");
    expect(names(["tradingview"])).not.toContain("get_company_overview");
    expect(names(["tradingview"])).not.toContain("compare_companies");
  });

  it("narrows hosted web-search overrides to usable browser providers", () => {
    const withoutBraveKey = getHostedOpenCandleToolDefinitions({
      relayProviders: ["brave", "ddg", "exa"],
    }).find((tool) => tool.name === "search_web");
    expect(withoutBraveKey).toBeDefined();
    expect(Value.Check(withoutBraveKey?.parameters, { query: "markets", provider: "exa" })).toBe(
      true,
    );
    expect(Value.Check(withoutBraveKey?.parameters, { query: "markets", provider: "brave" })).toBe(
      false,
    );
    expect(Value.Check(withoutBraveKey?.parameters, { query: "markets", provider: "ddg" })).toBe(
      true,
    );

    hasCredential.mockImplementation((provider) => provider === "brave");
    const withBraveKey = getHostedOpenCandleToolDefinitions({
      relayProviders: ["brave", "ddg", "exa"],
    }).find((tool) => tool.name === "search_web");
    expect(Value.Check(withBraveKey?.parameters, { query: "markets", provider: "brave" })).toBe(
      true,
    );
  });

  it("contacts only the negotiated providers when a hosted search tool runs", async () => {
    const requestedHosts = async (relayProviders: string[], name: string) => {
      cache.clear();
      const hosts = new Set<string>();
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const { host } = new URL(input instanceof Request ? input.url : String(input));
        hosts.add(host);
        const fixture = HOST_FIXTURES[host];
        return fixture === undefined
          ? new Response("not found", { status: 404 })
          : Response.json(fixture);
      }) as typeof fetch;
      const tool = getHostedOpenCandleToolDefinitions({ relayProviders }).find(
        (candidate) => candidate.name === name,
      );
      await tool?.execute("call", { query: "AAPL" }, undefined, undefined, {} as never);
      return [...hosts].sort();
    };

    hasCredential.mockImplementation((provider) => provider === "brave");
    expect(await requestedHosts(["brave", "ddg"], "search_web")).toEqual(["api.search.brave.com"]);
    expect(await requestedHosts(["brave", "ddg"], "get_sentiment_summary")).toEqual([
      "api.search.brave.com",
    ]);
    expect(await requestedHosts(["brave", "yahoo"], "get_sentiment_summary")).toEqual([
      "api.search.brave.com",
      "finance.yahoo.com",
      "query1.finance.yahoo.com",
    ]);

    hasCredential.mockImplementation((provider) => provider === "finnhub");
    expect(await requestedHosts(["exa", "finnhub"], "get_sentiment_summary")).toEqual([
      "finnhub.io",
      "mcp.exa.ai",
    ]);
  });

  it("does not change the native local tool composition", () => {
    const localTools = getOpenCandleToolDefinitions();
    const localNames = localTools.map((tool) => tool.name);
    const localHistory = localTools.find((tool) => tool.name === "get_stock_history");
    const localComparison = localTools.find((tool) => tool.name === "get_price_comparison");
    const localScreener = localTools.find((tool) => tool.name === "screen_stocks");

    expect(localNames).toContain("get_event_probabilities");
    expect(localNames).toContain("get_stock_quote");
    expect(localNames).toContain("get_reddit_sentiment");
    expect(localNames.length).toBeGreaterThan(20);
    expect(Value.Check(localHistory?.parameters, { symbol: "AAPL", interval: "1m" })).toBe(true);
    expect(
      Value.Check(localComparison?.parameters, {
        symbols: ["AAPL", "MSFT"],
        range: "1d",
        interval: "1m",
      }),
    ).toBe(true);
    expect(Value.Check(localScreener?.parameters, { market: "germany" })).toBe(true);
  });
});
