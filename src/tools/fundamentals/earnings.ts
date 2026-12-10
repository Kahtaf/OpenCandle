import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import { withCredentialCheck } from "../../onboarding/tool-helpers.js";
import { getEarnings } from "../../providers/alpha-vantage.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { EarningsData } from "../../types/fundamentals.js";
import { formatMoney } from "../formatting.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
});

/** A plain US ticker, including hyphenated share classes such as BRK-B. */
const PLAIN_US_TICKER = /^[A-Z]{1,5}(?:-[A-Z]{1,2})?$/;

/**
 * Alpha Vantage earnings state no currency. A plain US ticker reports EPS in
 * dollars; a symbol with an exchange suffix may report per share in its home
 * currency or per ADR, so its EPS stays unlabelled.
 */
function earningsCurrency(symbol: string): "USD" | null {
  return PLAIN_US_TICKER.test(symbol) ? "USD" : null;
}

export const earningsTool: AgentTool<
  typeof params,
  (EarningsData & { currency: "USD" | null }) | { credentialRequired: unknown } | null
> = {
  name: "get_earnings",
  label: "Earnings History",
  description:
    "Get quarterly earnings: reported EPS, estimated EPS, and surprise percentage for the last 8 quarters. Requires Alpha Vantage.",
  parameters: params,
  async execute(_toolCallId, args) {
    return withCredentialCheck("alpha_vantage", async () => {
      const apiKey = getConfig().alphaVantageApiKey;
      if (!apiKey) throw new Error("Alpha Vantage credential is missing.");
      const result = await wrapProvider("alphavantage", () =>
        getEarnings(args.symbol.toUpperCase(), apiKey),
      );
      if (result.status === "unavailable") {
        return {
          content: [
            {
              type: "text",
              text: `⚠ Earnings data unavailable for ${args.symbol.toUpperCase()} (${result.reason}). Analysis will proceed without earnings history.`,
            },
          ],
          details: null,
        };
      }
      const currency = earningsCurrency(args.symbol.toUpperCase());
      const earnings = { ...result.data, currency };
      if (earnings.quarterly.length === 0) {
        return {
          content: [{ type: "text", text: `No earnings data found for ${args.symbol}` }],
          details: earnings,
        };
      }

      const header = `${args.symbol.toUpperCase()} — Quarterly Earnings (last ${earnings.quarterly.length} quarters)`;
      const rows = earnings.quarterly.map((q) => {
        const sign = q.surprisePercent >= 0 ? "+" : "";
        return `${q.date} | Reported: ${formatMoney(q.reportedEPS, currency)} | Est: ${formatMoney(q.estimatedEPS, currency)} | Surprise: ${sign}${q.surprisePercent.toFixed(1)}%`;
      });
      const currencyLines = currency
        ? []
        : ["EPS currency: not stated by Alpha Vantage, so EPS figures carry no currency label."];

      const text = [header, ...currencyLines, ...rows].join("\n");
      return { content: [{ type: "text", text }], details: earnings };
    });
  },
};
