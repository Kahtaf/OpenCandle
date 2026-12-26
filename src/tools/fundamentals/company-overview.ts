import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import { withCredentialCheck } from "../../onboarding/tool-helpers.js";
import { getOverview } from "../../providers/alpha-vantage.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { CompanyOverview } from "../../types/fundamentals.js";
import { currencyPrefix, formatLargeMoney, formatUnitMoney } from "../formatting.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
});

export const companyOverviewTool: AgentTool<
  typeof params,
  CompanyOverview | { credentialRequired: unknown } | null
> = {
  name: "get_company_overview",
  label: "Company Overview",
  description:
    "Get company fundamentals: P/E ratio, EPS, market cap, sector, dividend yield, profit margin, beta, and description. Requires Alpha Vantage.",
  parameters: params,
  async execute(_toolCallId, args) {
    return withCredentialCheck("alpha_vantage", async () => {
      const apiKey = getConfig().alphaVantageApiKey;
      if (!apiKey) throw new Error("Alpha Vantage credential is missing.");
      const result = await wrapProvider("alphavantage", () =>
        getOverview(args.symbol.toUpperCase(), apiKey),
      );
      if (result.status === "unavailable") {
        return {
          content: [
            {
              type: "text",
              text: `⚠ Company overview unavailable for ${args.symbol.toUpperCase()} (${result.reason}). Analysis will proceed without fundamentals.`,
            },
          ],
          details: null,
        };
      }
      const ov = result.data;
      const unit = currencyPrefix(ov.currency);
      const text = [
        `**${ov.name}** (${ov.symbol}) — ${ov.exchange}`,
        `Sector: ${ov.sector} | Industry: ${ov.industry}`,
        `Market Cap: ${ov.marketCap === null ? "N/A" : formatLargeMoney(ov.marketCap, ov.currency)} | P/E: ${ov.pe ?? "N/A"} | Fwd P/E: ${ov.forwardPe ?? "N/A"}`,
        `EPS: ${ov.eps === null ? "N/A" : `${unit}${ov.eps}`} | Div Yield: ${ov.dividendYield ? `${(ov.dividendYield * 100).toFixed(2)}%` : "N/A"}`,
        `Beta: ${ov.beta ?? "N/A"} | Profit Margin: ${ov.profitMargin ? `${(ov.profitMargin * 100).toFixed(1)}%` : "N/A"}`,
        `52W: ${ov.week52Low === null || ov.week52High === null ? "N/A" : `${formatUnitMoney(ov.week52Low, ov.currency)} - ${formatUnitMoney(ov.week52High, ov.currency)}`}`,
        ``,
        `${ov.description.slice(0, 300)}${ov.description.length > 300 ? "..." : ""}`,
      ].join("\n");

      const prefix = result.stale
        ? `⚠ Using cached fundamentals from ${result.timestamp} (Alpha Vantage rate limited)\n`
        : "";
      return { content: [{ type: "text", text: prefix + text }], details: ov };
    });
  },
};
