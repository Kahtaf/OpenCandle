import { Type } from "@sinclair/typebox";
import {
  buildFreshnessStamp,
  type FreshnessStamp,
  formatAsOfLine,
  US_LISTING,
} from "../../infra/freshness.js";
import { localDateTimeParts } from "../../infra/market-calendar.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import { getOptionsChain } from "../../providers/yahoo-finance.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type {
  OptionContract,
  OptionsBidAskState,
  OptionsChain,
  OptionsGreeksModel,
  OptionsQuoteStatus,
} from "../../types/options.js";
import { currencyDigits, formatMoney } from "../formatting.js";

/** Shares per standard equity option contract. */
const STANDARD_MULTIPLIER = 100;

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, TSLA, SPY, MSFT)" }),
  expiration: Type.Optional(
    Type.String({
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Expiration date as YYYY-MM-DD. If omitted, uses the nearest expiration.",
    }),
  ),
  type: Type.Optional(
    Type.Union(
      [Type.Literal("call"), Type.Literal("put"), Type.Literal("CALL"), Type.Literal("PUT")],
      {
        description: "Filter by option type. Omit for both calls and puts.",
      },
    ),
  ),
  position_shares: Type.Optional(
    Type.Number({
      exclusiveMinimum: 0,
      description:
        "Shares of the underlying the user owns, when sizing protective puts against that position. Adds each shown put's total premium and premium as a percent of the owned position for each whole-contract choice.",
    }),
  ),
});

export const optionChainTool: AgentTool<
  typeof params,
  (OptionsChain & { freshness: FreshnessStamp }) | null
> = {
  name: "get_option_chain",
  label: "Options Chain",
  description:
    "Get the full options chain for a stock with strikes, bids, asks, volume, open interest, implied volatility, and computed Greeks (Delta, Gamma, Theta, Vega, Rho via Black-Scholes-Merton with the underlying's dividend yield; European-style, so early exercise is not modelled). No API key required.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const normalizedType = args.type?.toLowerCase();
    const expirationTs = args.expiration ? parseExpiration(args.expiration) : undefined;

    const result = await wrapProvider("yahoo", () => getOptionsChain(symbol, expirationTs));
    if (result.status === "unavailable") {
      return {
        content: [
          { type: "text", text: `⚠ Options chain unavailable for ${symbol} (${result.reason}).` },
        ],
        details: null,
      };
    }
    const chain = result.data;
    const freshness = buildFreshnessStamp({
      asOf: chain.asOf,
      cached: result.cached,
      stale: result.stale,
      cachedAt: result.cached || result.stale ? result.timestamp : undefined,
      // Yahoo option chains are US-listed options on the New York session.
      venue: US_LISTING,
    });

    // Chains cached before the currency field existed carry no currency.
    const currency = chain.currency ?? null;
    const status = chain.quoteStatus;
    const columns = contractColumns(status);
    const lines: string[] = [
      `**${chain.symbol} Options Chain** — Expiry: ${chain.expirationDate}`,
      `Underlying: ${formatMoney(chain.underlyingPrice, currency)}`,
      ...(currency ? [] : [currencyNote(chain.statedCurrencies ?? [])]),
      `Quote status: ${status.marketSession} / ${status.bidAskState}`,
      `Session source: ${formatSessionSource(status)}`,
      ...(status.latestContractTradeAt
        ? [`Latest contract trade: ${formatEasternTime(status.latestContractTradeAt)} ET`]
        : []),
      "Option bid/ask and last prices are quoted per share; multiply by 100 for one standard contract premium.",
      ...(status.warning ? [`⚠ ${status.warning}`] : []),
      greeksNote(chain.greeksModel),
      `Available expirations: ${chain.expirationDates.join(", ")}`,
      "",
    ];

    const showCalls = !normalizedType || normalizedType === "call";
    const showPuts = !normalizedType || normalizedType === "put";

    if (showCalls && chain.calls.length > 0) {
      lines.push(
        `**CALLS** (${chain.calls.length} contracts, volume: ${chain.totalCallVolume.toLocaleString()})`,
      );
      lines.push(columns);
      const topCalls = sortByVolume(chain.calls).slice(0, 10);
      for (const c of topCalls) {
        lines.push(formatContract(c, currency));
      }
      lines.push("");
    }

    if (showPuts && chain.puts.length > 0) {
      lines.push(
        `**PUTS** (${chain.puts.length} contracts, volume: ${chain.totalPutVolume.toLocaleString()})`,
      );
      lines.push(columns);
      const topPuts = sortByVolume(chain.puts).slice(0, 10);
      for (const c of topPuts) {
        lines.push(formatContract(c, currency));
      }
      lines.push("");
      // No stock mark means no percentage of the position to state.
      if (args.position_shares !== undefined && chain.underlyingPrice > 0) {
        const costTable = positionCostTable(topPuts, chain, args.position_shares, currency);
        if (costTable.length > 0) lines.push(...costTable, "");
      }
    }

    if (chain.calls.length === 0 && chain.puts.length === 0) {
      lines.push(
        `No contracts are listed for ${chain.expirationDate}. Choose one of the available expirations above.`,
      );
    }
    lines.push(`Put/Call Ratio: ${chain.putCallRatio?.toFixed(2) ?? "N/A"}`);
    lines.push(formatAsOfLine(freshness));

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      details: { ...chain, currency, freshness },
    };
  },
};

function parseExpiration(expiration: string): number {
  const parsed = new Date(`${expiration}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== expiration) {
    throw new Error("expiration must be a valid YYYY-MM-DD date.");
  }
  return Math.floor(parsed.getTime() / 1000);
}

function sortByVolume(contracts: OptionContract[]): OptionContract[] {
  return [...contracts].sort((a, b) => b.volume - a.volume);
}

function contractColumns(status: OptionsQuoteStatus): string {
  const bidAsk =
    status.bidAskState === "live_quotes" || status.bidAskState === "live_zero_bid_ask"
      ? "Bid/Ask (per share)"
      : status.bidAskState === "last_session_quotes"
        ? "Last-session bid/ask (per share, not executable)"
        : "Bid/Ask (per share, not executable)";
  return `Strike | ${bidAsk} | Last (per share) | Last trade (ET) | Vol | OI | IV | Delta | Gamma | Theta | Vega | Rho`;
}

function formatSessionSource(status: OptionsQuoteStatus): string {
  if (status.marketSessionSource === "provider_market_state") {
    return `Yahoo marketState ${status.providerMarketState}`;
  }
  if (status.marketSessionSource === "local_calendar_recheck") {
    return status.providerMarketState
      ? `local US market calendar (cached Yahoo marketState ${status.providerMarketState} was reported before the regular session ended)`
      : "local US market calendar (cached chain was fetched before the regular session ended)";
  }
  return status.providerMarketState
    ? `local US market calendar (unrecognized Yahoo marketState ${status.providerMarketState})`
    : "local US market calendar (Yahoo did not report marketState)";
}

function formatEasternTime(iso: string): string {
  const parts = localDateTimeParts(new Date(iso), "America/New_York");
  return `${parts.date} ${parts.time}`;
}

/** The model and inputs behind the Greeks columns, and what they leave out. */
function greeksNote(model: OptionsGreeksModel): string {
  if (model.expired) {
    return "Greeks: this expiration has expired, so each delta is 1, 0 or -1 by moneyness and the other Greeks are 0.";
  }
  const percent = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;
  const rate = `${percent(model.riskFreeRate)} risk-free rate (${
    model.riskFreeRateAsOf
      ? `13-week US Treasury bill, ${model.riskFreeRateAsOf}`
      : "assumed, because the Treasury bill quote could not be fetched"
  })`;
  const limits =
    "European-style model: early exercise, which US stock and ETF options allow, is not modelled, so delta does not show the risk of early assignment just before an ex-dividend date.";
  if (model.dividendYield === null) {
    return `⚠ Greeks: Yahoo gives no dividend yield for this underlying, so they assume 0%. If it pays dividends, call deltas are too high and put deltas not negative enough, more so at long expirations. Black-Scholes-Merton with a ${rate}. ${limits}`;
  }
  const source =
    model.dividendYield === 0
      ? "Yahoo reports no regular dividend"
      : "Yahoo; can miss special or uneven payouts; spread evenly over the year, so short expirations are less accurate around an ex-dividend date";
  return `Greeks: Black-Scholes-Merton with a ${percent(model.dividendYield)} annual dividend yield (${source}) and a ${rate}. ${limits}`;
}

/** Why an unlabelled chain is bare: Yahoo stated nothing, several units, or one it does not recognise. */
function currencyNote(stated: string[]): string {
  if (stated.length === 0)
    return "Currency: not stated by Yahoo, so prices carry no currency label.";
  const which =
    stated.length > 1
      ? `mixed currencies (${stated.join(", ")})`
      : `an unrecognised unit (${stated[0]})`;
  return `Currency: Yahoo states ${which}, so prices carry no currency label.`;
}

function formatContract(c: OptionContract, currency: string | null): string {
  const itm = c.inTheMoney ? "*" : " ";
  const lastTrade = c.lastTradeDate ? formatEasternTime(c.lastTradeDate) : "n/a";
  const money = (value: number) => formatMoney(value, currency);
  const iv = c.impliedVolatility ? `${(c.impliedVolatility * 100).toFixed(1)}%` : "n/a";
  const greeks = (["delta", "gamma", "theta", "vega", "rho"] as const)
    .map((name) => c.greeks?.[name]?.toFixed(3) ?? "n/a")
    .join(" | ");
  return `${itm}${money(c.strike)} | ${money(c.bid)}/${money(c.ask)} | ${money(c.lastPrice)} | ${lastTrade} | ${c.volume} | ${c.openInterest} | ${iv} | ${greeks}`;
}

/** How a cost row names an ask, in the same terms as the chain's bid/ask header. */
const ASK_SOURCE: Readonly<Record<OptionsBidAskState, string>> = {
  live_quotes: "ask",
  live_zero_bid_ask: "ask",
  last_session_quotes: "last-session ask, not executable",
  closed_market_or_stale_quotes: "ask, not executable",
  mixed_or_unknown: "ask, not executable",
};

/**
 * Protective-put cost of each shown put for each whole-contract choice
 * (floor and ceiling of owned shares / 100, never zero), computed from the
 * displayed per-share premium and stock mark so the stated figures reconcile
 * with the rounded inputs beside them. The premium is the ask, or the last
 * trade price when the provider shows no ask.
 */
function positionCostTable(
  puts: OptionContract[],
  chain: OptionsChain,
  ownedShares: number,
  currency: string | null,
): string[] {
  const digits = currencyDigits(currency);
  const round = (value: number) => Number(value.toFixed(digits));
  const mark = round(chain.underlyingPrice);
  const choices = [
    ...new Set([
      Math.floor(ownedShares / STANDARD_MULTIPLIER),
      Math.ceil(ownedShares / STANDARD_MULTIPLIER),
    ]),
  ].filter((contracts) => contracts > 0);
  const unit = currency ? ` (${currency})` : "";
  const rows = puts.flatMap((put) => {
    const premium = round(put.ask > 0 ? put.ask : put.lastPrice);
    // A put with no premium to pay is not a free hedge; it has no price.
    if (!(premium > 0)) return [];
    const source = put.ask > 0 ? ASK_SOURCE[chain.quoteStatus.bidAskState] : "last price (no ask)";
    return choices.map((contracts) => {
      const total = contracts * STANDARD_MULTIPLIER * premium;
      const percent = (total / (ownedShares * mark)) * 100;
      return `| ${put.strike} put ${chain.expirationDate} | ${contracts} | ${premium.toFixed(digits)} | ${total.toFixed(digits)} | ${mark.toFixed(digits)} | ${percent.toFixed(2)}% | ${source} |`;
    });
  });
  if (rows.length === 0) return [];
  return [
    `**Protective-put cost for ${ownedShares} owned shares**${unit} — standard ${STANDARD_MULTIPLIER}-share contracts; total premium = put contracts × ${STANDARD_MULTIPLIER} × premium per share; premium % = total premium / (${ownedShares} × stock mark).`,
    "| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position | Premium source |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ];
}
