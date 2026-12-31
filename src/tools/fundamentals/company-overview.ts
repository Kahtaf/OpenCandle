import { Type } from "@sinclair/typebox";
import type { AgentTool } from "../../types/agent-tool.js";
import type { CompanyOverview } from "../../types/fundamentals.js";
import { formatEps, formatLargeMoney, formatUnitMoney } from "../formatting.js";
import {
  alphaVantageFailure,
  alphaVantageOverview,
  bothFailed,
  isFund,
  type OverviewSource,
  staleWarning,
  yahooOverview,
} from "./overview-source.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
});

export const companyOverviewTool: AgentTool<
  typeof params,
  (CompanyOverview & { dataSource: OverviewSource }) | null
> = {
  name: "get_company_overview",
  label: "Company Overview",
  description:
    "Get what a company does and its fundamentals: sector, P/E ratio, EPS, market cap, dividend yield, profit margin, revenue growth, beta, and 52-week range. Works without an API key.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const alphaVantage = await alphaVantageOverview(symbol);
    if (alphaVantage.status === "ok" && !alphaVantage.stale && hasFundamentals(alphaVantage.data)) {
      return overviewResult(alphaVantage.data, "Alpha Vantage");
    }
    const alphaVantageReason =
      alphaVantage.status === "unavailable"
        ? alphaVantage.reason
        : alphaVantage.stale
          ? "only an expired copy is available"
          : "no fundamentals reported";

    const yahoo = await yahooOverview(symbol);
    if (yahoo.status === "ok") {
      return overviewResult(yahoo.data, "Yahoo Finance", {
        note: alphaVantageFailure(alphaVantageReason),
        staleSince: yahoo.stale ? yahoo.timestamp : undefined,
      });
    }
    if (alphaVantage.status === "ok") {
      return overviewResult(alphaVantage.data, "Alpha Vantage", {
        staleSince: alphaVantage.stale ? alphaVantage.timestamp : undefined,
      });
    }
    return {
      content: [
        {
          type: "text",
          text: `⚠ Company overview unavailable for ${symbol} (${bothFailed(alphaVantageReason, yahoo.reason)}). Analysis will proceed without fundamentals.`,
        },
      ],
      details: null,
    };
  },
};

function hasFundamentals(overview: CompanyOverview): boolean {
  const { pe, forwardPe, eps, profitMargin, revenueGrowth } = overview;
  return [pe, forwardPe, eps, profitMargin, revenueGrowth].some((value) => value !== null);
}

function overviewResult(
  ov: CompanyOverview,
  source: OverviewSource,
  options: { note?: string; staleSince?: string } = {},
) {
  // A company page without them must not pass for fundamentals: `details` is
  // what an analysis counts as evidence.
  const isCompany = ov.instrumentType === undefined || ov.instrumentType === "EQUITY";
  const missing = isCompany && !hasFundamentals(ov);
  const text = [
    ...(options.staleSince ? [staleWarning(source, options.staleSince)] : []),
    ...(missing ? [`⚠ ${source} has no earnings, margin or growth figures for ${ov.symbol}.`] : []),
    `**${ov.name}** (${ov.symbol}) — ${ov.exchange || "exchange N/A"}`,
    ...(isCompany ? [] : [instrumentLine(ov)]),
    `Sector: ${ov.sector || "N/A"} | Industry: ${ov.industry || "N/A"}`,
    `Market Cap: ${ov.marketCap === null ? "N/A" : formatLargeMoney(ov.marketCap, ov.currency)} | P/E: ${ratio(ov.pe)} | Fwd P/E: ${ratio(ov.forwardPe)}`,
    `EPS: ${ov.eps === null ? "N/A" : formatEps(ov.eps, ov.epsCurrency ?? ov.currency)} | Div Yield: ${percent(ov.dividendYield, 2)}`,
    `Beta: ${ratio(ov.beta)} | Profit Margin (trailing 12 months): ${percent(ov.profitMargin, 1)} | Revenue Growth (latest quarter, year over year): ${percent(ov.revenueGrowth, 1)}`,
    `52W: ${ov.week52Low === null || ov.week52High === null ? "N/A" : `${formatUnitMoney(ov.week52Low, ov.currency)} - ${formatUnitMoney(ov.week52High, ov.currency)}`}`,
    ...(ov.withheldNote ? [`⚠ ${ov.withheldNote}`] : []),
    `Source: ${source}${options.note ?? ""}`,
    ...(source === "Yahoo Finance" && isCompany && ov.dividendYield ? [YIELD_NOTE] : []),
    ``,
    `${ov.description.slice(0, 300)}${ov.description.length > 300 ? "..." : ""}`,
  ].join("\n");
  return {
    content: [{ type: "text" as const, text }],
    details: missing ? null : { ...ov, dataSource: source },
  };
}

const YIELD_NOTE =
  "The dividend yield annualizes the latest payout, so a one-off payment inflates it.";

function instrumentLine(ov: CompanyOverview): string {
  return isFund(ov)
    ? `Type: ${ov.instrumentType} (a fund: its P/E is the average of its holdings, and company figures such as EPS and margins do not apply)`
    : `Type: ${ov.instrumentType} (not a company, so company figures do not apply)`;
}

function ratio(value: number | null): string {
  return value === null ? "N/A" : value.toFixed(2);
}

function percent(value: number | null, places: number): string {
  return value === null ? "N/A" : `${(value * 100).toFixed(places)}%`;
}
