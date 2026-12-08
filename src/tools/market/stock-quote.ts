import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import { buildFreshnessStamp, type FreshnessStamp, formatAsOfLine } from "../../infra/freshness.js";
import { getGlobalQuote } from "../../providers/alpha-vantage.js";
import { withFallback } from "../../providers/with-fallback.js";
import { getQuote } from "../../providers/yahoo-finance.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { StockQuote } from "../../types/market.js";
import { formatLargeNumber } from "../formatting.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT, TSLA)" }),
});

export const stockQuoteTool: AgentTool<
  typeof params,
  (StockQuote & { freshness: FreshnessStamp }) | null
> = {
  name: "get_stock_quote",
  label: "Stock Quote",
  description:
    "Get real-time stock price, volume, market cap, and 52-week range for a ticker symbol",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const apiKey = getConfig().alphaVantageApiKey;

    const entries = [
      { provider: "yahoo" as const, fn: () => getQuote(symbol) },
      ...(apiKey
        ? [{ provider: "alphavantage" as const, fn: () => getGlobalQuote(symbol, apiKey) }]
        : []),
    ];

    const result = await withFallback(entries);
    if (result.status === "unavailable") {
      return {
        content: [
          { type: "text", text: `⚠ Stock quote unavailable for ${symbol} (${result.reason}).` },
        ],
        details: null,
      };
    }
    const quote = result.data;
    const freshness = buildFreshnessStamp({
      asOf: quote.asOf,
      cached: result.cached,
      stale: result.stale,
      cachedAt: result.cached || result.stale ? result.timestamp : undefined,
    });
    const sign = quote.changePercent >= 0 ? "+" : "";

    const week52 =
      quote.week52High > 0 && quote.week52Low > 0
        ? `$${quote.week52Low.toFixed(2)} - $${quote.week52High.toFixed(2)}`
        : "N/A";
    const providerName = result.provider === "alphavantage" ? "Alpha Vantage" : "Yahoo Finance";
    const marketCapStr =
      quote.marketCap > 0
        ? `$${formatLargeNumber(quote.marketCap)}`
        : `unavailable from ${providerName}`;

    const text = [
      `${quote.symbol}: $${quote.price.toFixed(2)} (${sign}${quote.changePercent.toFixed(2)}%)`,
      `Open: $${quote.open.toFixed(2)} | High: $${quote.high.toFixed(2)} | Low: $${quote.low.toFixed(2)}`,
      `Volume: ${quote.volume.toLocaleString()} | Market Cap: ${marketCapStr}`,
      `52W Range: ${week52}`,
      formatAsOfLine(freshness),
    ].join("\n");

    return { content: [{ type: "text", text }], details: { ...quote, freshness } };
  },
};
