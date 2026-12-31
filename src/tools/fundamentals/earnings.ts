import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import { withCredentialCheck } from "../../onboarding/tool-helpers.js";
import { plainUsTickerCurrency } from "../../portfolio/currency-unit.js";
import { getEarnings } from "../../providers/alpha-vantage.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { EarningsData } from "../../types/fundamentals.js";
import { formatEps } from "../formatting.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
});

export const earningsTool: AgentTool<
  typeof params,
  (EarningsData & { currency: "USD" | null }) | { credentialRequired: unknown } | null
> = {
  name: "get_earnings",
  label: "Earnings History",
  description:
    "Get quarterly earnings: reported EPS, estimated EPS, and surprise percentage for the last 8 fiscal quarters. Reported EPS may exclude one-off items, so it can differ from GAAP EPS; dates are fiscal quarter ends, not report dates. Requires Alpha Vantage.",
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
      // Alpha Vantage earnings state no currency; an exchange-suffixed listing's
      // EPS may be per share in its home currency or per ADR, so it stays bare.
      const currency = plainUsTickerCurrency(args.symbol);
      const earnings = { ...result.data, currency };
      if (earnings.quarterly.length === 0) {
        return {
          content: [{ type: "text", text: `No earnings data found for ${args.symbol}` }],
          details: earnings,
        };
      }

      const header = `${args.symbol.toUpperCase()} — Quarterly Earnings (last ${earnings.quarterly.length} quarters)`;
      const rows = earnings.quarterly.map((q) => {
        const eps = (value: number | null) => (value === null ? "N/A" : formatEps(value, currency));
        const surprise =
          q.surprisePercent === null
            ? "N/A"
            : `${q.surprisePercent >= 0 ? "+" : ""}${q.surprisePercent.toFixed(1)}%`;
        return `Quarter ended ${q.date} | Reported: ${eps(q.reportedEPS)} | Est: ${eps(q.estimatedEPS)} | Surprise: ${surprise}`;
      });
      const notes = [
        "Dates are fiscal quarter ends, not the days results were reported.",
        "Reported EPS is the provider's figure and may exclude one-off items, so it can differ from GAAP EPS.",
      ];
      const currencyLines = currency
        ? []
        : ["EPS currency: not stated by Alpha Vantage, so EPS figures carry no currency label."];

      const text = [header, ...notes, ...currencyLines, ...rows].join("\n");
      return { content: [{ type: "text", text }], details: earnings };
    });
  },
};
