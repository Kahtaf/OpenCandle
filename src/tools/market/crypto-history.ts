import { Type } from "@sinclair/typebox";
import { getCryptoHistory } from "../../providers/coingecko.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { OHLCV } from "../../types/market.js";
import { formatUnitMoney } from "../formatting.js";

const params = Type.Object({
  id: Type.String({
    description: "CoinGecko coin ID (e.g. bitcoin, ethereum, solana)",
  }),
  symbol: Type.String({
    minLength: 1,
    description:
      "Ticker you will show for this coin (e.g. BTC). Labels the result so its prices count for that ticker.",
  }),
  days: Type.Optional(
    Type.Number({
      description: "Number of days of history: 1, 7, 14, 30, 90, 180, 365, max. Default: 180",
    }),
  ),
});

const CAVEATS = [
  "Candle spacing varies with the requested range; bars are not necessarily daily.",
  "Trading volume is unavailable from this OHLC endpoint; zero volume fields are placeholders.",
  "Stock-daily risk metrics are not calculated for these candles.",
];

export interface CryptoHistoryDetails {
  id: string;
  /** The caller's ticker for the coin; CoinGecko's OHLC endpoint returns none. */
  symbol: string;
  bars: OHLCV[];
  /** Largest fall from a candle high to a later candle low; absent with fewer than two candles. */
  maxDrawdown?: CandleDrawdown;
  volumeAvailable: false;
  caveats: string[];
  /** Set when CoinGecko was unreachable and these candles come from an expired cache entry. */
  stale?: true;
  /** When the stale candles were fetched. */
  providerTimestamp?: string;
}

export interface CandleDrawdown {
  /** Positive percent fall from the peak high to the trough low, to two decimals. */
  percent: number;
  peak: { date: string; price: number };
  trough: { date: string; price: number };
}

/**
 * The largest fall from a candle's high to a later candle's low. Highs and
 * lows rather than closes, so wide candles do not hide a fall inside them;
 * a candle's own high and low are not paired, since their order is unknown.
 */
export function candleDrawdown(bars: OHLCV[]): CandleDrawdown | undefined {
  let peak: OHLCV | undefined;
  let worst: CandleDrawdown | undefined;
  for (const bar of bars) {
    if (peak && peak.high > 0 && bar.low < peak.high) {
      const percent = Math.round(((peak.high - bar.low) / peak.high) * 10_000) / 100;
      if (!worst || percent > worst.percent) {
        worst = {
          percent,
          peak: { date: peak.date, price: peak.high },
          trough: { date: bar.date, price: bar.low },
        };
      }
    }
    if (!peak || bar.high > peak.high) peak = bar;
  }
  return worst;
}

export const cryptoHistoryTool: AgentTool<typeof params, CryptoHistoryDetails | OHLCV[]> = {
  name: "get_crypto_history",
  label: "Crypto History",
  description: "Get historical OHLC data for a cryptocurrency",
  parameters: params,
  async execute(_toolCallId, args) {
    const id = args.id.toLowerCase();
    const days = args.days ?? 180;
    const result = await wrapProvider("coingecko", () => getCryptoHistory(id, days));
    if (result.status === "unavailable") {
      return {
        content: [
          { type: "text", text: `⚠ Crypto history unavailable for ${id} (${result.reason}).` },
        ],
        details: [],
      };
    }
    const bars = result.data;
    const caveats = result.stale
      ? [
          `Stale cache from ${result.timestamp}; live CoinGecko history was unavailable.`,
          ...CAVEATS,
        ]
      : CAVEATS;

    const summary = [
      `${id} — ${bars.length} bars (${days} days)`,
      `Period: ${bars[0]?.date} to ${bars[bars.length - 1]?.date}`,
    ];

    const recent = bars.slice(-10);
    const table = recent
      .map(
        (b) =>
          `${b.timestamp ? new Date(b.timestamp * 1000).toISOString() : b.date} | O:${formatUnitMoney(b.open, null)} H:${formatUnitMoney(b.high, null)} L:${formatUnitMoney(b.low, null)} C:${formatUnitMoney(b.close, null)}`,
      )
      .join("\n");

    const drawdown = candleDrawdown(bars);
    if (drawdown) {
      summary.push(
        `Largest peak-to-trough decline in these candles: -${drawdown.percent.toFixed(2)}% (high ${formatUnitMoney(drawdown.peak.price, null)} on ${drawdown.peak.date} to low ${formatUnitMoney(drawdown.trough.price, null)} on ${drawdown.trough.date})`,
      );
    }

    const text = [...summary, ...caveats, "", "Recent bars:", table].join("\n");
    return {
      content: [{ type: "text", text }],
      details:
        bars.length > 0
          ? {
              id,
              symbol: args.symbol,
              bars,
              ...(drawdown ? { maxDrawdown: drawdown } : {}),
              volumeAvailable: false,
              caveats,
              ...(result.stale ? { stale: true, providerTimestamp: result.timestamp } : {}),
            }
          : [],
    };
  },
};
