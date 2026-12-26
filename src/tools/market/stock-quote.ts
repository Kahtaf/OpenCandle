import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import {
  buildFreshnessStamp,
  type FreshnessStamp,
  formatAsOfLine,
  quoteVenue,
} from "../../infra/freshness.js";
import { getGlobalQuote } from "../../providers/alpha-vantage.js";
import { withFallback } from "../../providers/with-fallback.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import { getFundAssetMix, getQuote } from "../../providers/yahoo-finance.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { AssetMix, StockQuote } from "../../types/market.js";
import { formatLargeMoney, formatUnitMoney } from "../formatting.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT, TSLA)" }),
});

export const stockQuoteTool: AgentTool<
  typeof params,
  (StockQuote & { assetMix?: AssetMix; freshness: FreshnessStamp }) | null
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
    const assetMix = await quoteAssetMix(quote);
    const freshness = buildFreshnessStamp({
      asOf: quote.asOf,
      cached: result.cached,
      stale: result.stale,
      cachedAt: result.cached || result.stale ? result.timestamp : undefined,
      venue: quoteVenue(quote),
    });
    const sign = quote.changePercent >= 0 ? "+" : "";
    const providerName = result.provider === "alphavantage" ? "Alpha Vantage" : "Yahoo Finance";
    const money = (value: number) => formatUnitMoney(value, quote.currency, quote.symbol);

    const dayFigure = (value: number) => (Number.isFinite(value) ? money(value) : "N/A");

    const week52 =
      quote.week52High > 0 && quote.week52Low > 0
        ? `${money(quote.week52Low)} - ${money(quote.week52High)}`
        : "N/A";
    const marketCapStr =
      quote.marketCap > 0
        ? formatLargeMoney(quote.marketCap, quote.currency)
        : `unavailable from ${providerName}`;

    const text = [
      `${quote.symbol}: ${money(quote.price)} (${sign}${quote.changePercent.toFixed(2)}%)`,
      `Open: ${dayFigure(quote.open)} | High: ${dayFigure(quote.high)} | Low: ${dayFigure(quote.low)}`,
      `Volume: ${quote.volume.toLocaleString()} | Market Cap: ${marketCapStr}`,
      `52W Range: ${week52}`,
      ...(quote.currency ? [] : [`Currency: not reported by ${providerName}`]),
      ...(assetMix && quote.instrumentType !== "EQUITY"
        ? [
            `Asset mix: ${formatPercent(assetMix.stocks)} stocks, ${formatPercent(assetMix.bonds)} bonds, ${formatPercent(assetMix.other)} other`,
          ]
        : []),
      formatAsOfLine(freshness),
    ].join("\n");

    return {
      content: [{ type: "text", text }],
      details: { ...quote, ...(assetMix ? { assetMix } : {}), freshness },
    };
  },
};

const FUND_INSTRUMENT_TYPES = new Set(["ETF", "MUTUALFUND"]);

/**
 * The fund composition lookup's own circuit. It is optional, so its failures
 * must never open the `yahoo` circuit that quotes and history depend on.
 */
const FUND_COMPOSITION_PROVIDER = "yahoo-fund-composition";

/** A company share is all stocks; a fund reports what its holdings are. */
async function quoteAssetMix(quote: StockQuote): Promise<AssetMix | undefined> {
  if (quote.instrumentType === "EQUITY") return { stocks: 100, bonds: 0, other: 0 };
  if (!quote.instrumentType || !FUND_INSTRUMENT_TYPES.has(quote.instrumentType)) return undefined;
  const result = await wrapProvider(FUND_COMPOSITION_PROVIDER, () => getFundAssetMix(quote.symbol));
  return result.status === "ok" ? (result.data ?? undefined) : undefined;
}

function formatPercent(value: number): string {
  return `${Number(value.toFixed(1))}%`;
}
