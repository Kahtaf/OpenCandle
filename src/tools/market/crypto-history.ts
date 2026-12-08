import { Type } from "@sinclair/typebox";
import { getCryptoHistory } from "../../providers/coingecko.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { OHLCV } from "../../types/market.js";

const params = Type.Object({
  id: Type.String({
    description: "CoinGecko coin ID (e.g. bitcoin, ethereum, solana)",
  }),
  symbol: Type.Optional(
    Type.String({
      description:
        "Ticker you will show for this coin (e.g. BTC). Labels the result so its prices count for that ticker.",
    }),
  ),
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
  symbol?: string;
  bars: OHLCV[];
  volumeAvailable: false;
  caveats: string[];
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

    const summary = [
      `${id} — ${bars.length} bars (${days} days)`,
      `Period: ${bars[0]?.date} to ${bars[bars.length - 1]?.date}`,
    ];

    const recent = bars.slice(-10);
    const table = recent
      .map(
        (b) =>
          `${b.timestamp ? new Date(b.timestamp * 1000).toISOString() : b.date} | O:${b.open.toFixed(2)} H:${b.high.toFixed(2)} L:${b.low.toFixed(2)} C:${b.close.toFixed(2)}`,
      )
      .join("\n");

    const text = [...summary, ...CAVEATS, "", "Recent bars:", table].join("\n");
    return {
      content: [{ type: "text", text }],
      details:
        bars.length > 0
          ? {
              id,
              ...(args.symbol ? { symbol: args.symbol } : {}),
              bars,
              volumeAvailable: false,
              caveats: CAVEATS,
            }
          : [],
    };
  },
};
