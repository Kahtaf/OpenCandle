import { vi } from "vitest";

const YAHOO_CHART = /\/v8\/finance\/chart\/([^?]+)/;
const TRADINGVIEW_SCAN = /^https:\/\/scanner\.tradingview\.com\/([^/]+)\/scan2/;

export interface MarketFixtures {
  /** Yahoo chart responses keyed by the requested symbol. */
  yahooCharts?: Record<string, unknown>;
  /** TradingView scanner responses keyed by the scanner market path, such as `america` or `global`. */
  tradingViewScans?: Record<string, unknown>;
}

/** Serves Yahoo chart and TradingView scanner fixtures and 404s every other request. Callers restore fetch. */
export function serveMarketFixtures({ yahooCharts = {}, tradingViewScans = {} }: MarketFixtures) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const scanMarket = TRADINGVIEW_SCAN.exec(url)?.[1];
    const chartSymbol = YAHOO_CHART.exec(url)?.[1];
    const body =
      scanMarket !== undefined
        ? tradingViewScans[scanMarket]
        : chartSymbol !== undefined
          ? yahooCharts[decodeURIComponent(chartSymbol)]
          : undefined;
    return body === undefined
      ? new Response("not found", { status: 404 })
      : new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}
