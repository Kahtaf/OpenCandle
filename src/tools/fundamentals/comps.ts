import { Type } from "@sinclair/typebox";
import type { ProviderResult } from "../../runtime/evidence.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { CompanyOverview } from "../../types/fundamentals.js";
import { formatEps } from "../formatting.js";
import {
  alphaVantageFailure,
  alphaVantageOverview,
  bothFailed,
  hasFundamentals,
  isCompany,
  isFund,
  type OverviewSource,
  staleWarning,
  yahooOverview,
} from "./overview-source.js";

export interface CompsMetric {
  metric: string;
  values: Record<string, number | null>;
  /** Null when no value counts, or when the metric does not compare across companies. */
  median: number | null;
  /** The company with the lowest or highest value, for metrics where that says something. */
  lowest?: string;
  highest?: string;
}

export interface CompsResult {
  dataSource: OverviewSource;
  companies: CompanyOverview[];
  metrics: CompsMetric[];
  unavailableSymbols: string[];
  unavailableReasons: Record<string, string>;
}

type MetricDef = {
  name: string;
  extract: (c: CompanyOverview) => number | null;
  /**
   * Which end is worth naming. Beta and dividend yield have none: a low beta is
   * not a merit, and the highest yield is often a fallen price or a payout at risk.
   */
  names?: "lowest" | "highest";
  format: (value: number, company: CompanyOverview) => string;
  /** A price multiple: zero or below means losses, not a cheap valuation, so it is not ranked. */
  multiple?: boolean;
  /** Set for a figure that depends on the share count, which no median or rank can compare. */
  perShare?: boolean;
};

const plain = (value: number) => value.toFixed(2);
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

const METRIC_DEFS: MetricDef[] = [
  { name: "P/E", extract: (c) => c.pe, names: "lowest", format: plain, multiple: true },
  {
    name: "Forward P/E",
    extract: (c) => c.forwardPe,
    names: "lowest",
    format: plain,
    multiple: true,
  },
  {
    name: "EPS",
    extract: (c) => c.eps,
    format: (value, c) => formatEps(value, c.epsCurrency ?? c.currency),
    perShare: true,
  },
  { name: "Profit Margin", extract: (c) => c.profitMargin, names: "highest", format: percent },
  { name: "Revenue Growth", extract: (c) => c.revenueGrowth, names: "highest", format: percent },
  { name: "Dividend Yield", extract: (c) => c.dividendYield, format: percent },
  { name: "Beta", extract: (c) => c.beta, format: plain },
];

function compareMetric(def: MetricDef, companies: CompanyOverview[]): CompsMetric {
  const values = Object.fromEntries(companies.map((c) => [c.symbol, def.extract(c)]));
  const ranked = Object.entries(values)
    .filter(
      (entry): entry is [string, number] => entry[1] !== null && (!def.multiple || entry[1] > 0),
    )
    .sort((a, b) => a[1] - b[1]);
  const median = def.perShare ? null : computeMedian(ranked.map(([, value]) => value));
  const lowest = ranked[0];
  const highest = ranked[ranked.length - 1];
  // One figure, or equal ones, has no winner.
  if (!def.names || !lowest || !highest || lowest[1] === highest[1]) {
    return { metric: def.name, values, median };
  }
  return {
    metric: def.name,
    values,
    median,
    [def.names]: def.names === "lowest" ? lowest[0] : highest[0],
  };
}

function computeMedian(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

interface SourcedCompanies {
  source: OverviewSource;
  companies: CompanyOverview[];
  reasons: Map<string, string>;
  staleSince?: string;
}

/**
 * Every company's figures from one source. The two define forward estimates,
 * dividend yield and beta differently, so a table mixing them would show
 * differences between sources as differences between companies. Alpha Vantage is
 * used when it covers every company, or when Yahoo covers no more of them.
 */
async function fetchCompanies(
  symbols: string[],
): Promise<{ chosen: SourcedCompanies; other?: SourcedCompanies }> {
  const alphaVantage: SourcedCompanies = collect("Alpha Vantage");
  // Stop at the first gap: the key's daily quota is small and Yahoo may cover everything.
  let next = 0;
  while (next < symbols.length && alphaVantage.reasons.size === 0 && !alphaVantage.staleSince) {
    add(alphaVantage, symbols[next], await alphaVantageOverview(symbols[next]));
    next += 1;
  }
  if (alphaVantage.companies.length === symbols.length && !alphaVantage.staleSince) {
    return { chosen: alphaVantage };
  }

  const yahoo = collect("Yahoo Finance");
  const results = await Promise.all(symbols.map(yahooOverview));
  for (const [index, result] of results.entries()) add(yahoo, symbols[index], result);
  if (yahoo.companies.length === symbols.length) return { chosen: yahoo, other: alphaVantage };

  for (const symbol of symbols.slice(next)) {
    add(alphaVantage, symbol, await alphaVantageOverview(symbol));
  }
  const lead = alphaVantage.companies.length - yahoo.companies.length;
  return lead > 0 || (lead === 0 && !alphaVantage.staleSince)
    ? { chosen: alphaVantage, other: yahoo }
    : { chosen: yahoo, other: alphaVantage };
}

function collect(source: OverviewSource): SourcedCompanies {
  return { source, companies: [], reasons: new Map() };
}

function add(into: SourcedCompanies, symbol: string, result: ProviderResult<CompanyOverview>) {
  if (result.status === "unavailable") {
    into.reasons.set(symbol, result.reason);
  } else if (
    isCompany(result.data)
      ? !hasFundamentals(result.data)
      : METRIC_DEFS.every((def) => def.extract(result.data) === null)
  ) {
    into.reasons.set(symbol, "no company figures reported");
  } else {
    into.companies.push(result.data);
    if (result.stale) into.staleSince ??= result.timestamp;
  }
}

const params = Type.Object({
  symbols: Type.Array(Type.String(), {
    description: "Array of 2-6 ticker symbols to compare (e.g. ['AAPL','MSFT','GOOGL'])",
    minItems: 2,
    maxItems: 6,
  }),
});

export const compsTool: AgentTool<typeof params, CompsResult | null> = {
  name: "compare_companies",
  label: "Comparable Company Analysis",
  description:
    "Compare 2-6 companies side-by-side on key valuation and financial metrics: P/E, Forward P/E, EPS, Profit Margin, Revenue Growth, Dividend Yield, Beta. Names the lowest P/E and the highest margin and growth; EPS is not comparable between companies. Works without an API key.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbols = [...new Set(args.symbols.map((s) => s.toUpperCase()))];
    const { chosen, other } = await fetchCompanies(symbols);
    const { source, companies } = chosen;
    const unavailableSymbols = [...chosen.reasons.keys()];
    const unavailableReasons = Object.fromEntries(
      unavailableSymbols.map((symbol) => [symbol, missingReason(symbol, chosen, other)]),
    );
    const unavailableLines = unavailableSymbols.map(
      (symbol) => `  - ${symbol} (${unavailableReasons[symbol]})`,
    );

    if (companies.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: [
              `⚠ Company fundamentals unavailable for all symbols: ${symbols.join(", ")}.`,
              ...unavailableLines,
            ].join("\n"),
          },
        ],
        details: null,
      };
    }

    const metrics = METRIC_DEFS.map((def) => compareMetric(def, companies));
    const rows = METRIC_DEFS.map((def, index) => {
      const { median, lowest, highest } = metrics[index];
      const cells = companies.map((c) => {
        const value = def.extract(c);
        return value === null ? "N/A" : def.format(value, c);
      });
      return [
        `  ${def.name.padEnd(16)} ${cells.map(column).join("")}`,
        // No company's currency applies to a median, and per-share metrics have none.
        ...(def.perShare
          ? []
          : [`Med: ${median === null ? "N/A" : def.format(median, companies[0])}`]),
        ...(lowest ? [`Lowest: ${lowest}`] : []),
        ...(highest ? [`Highest: ${highest}`] : []),
      ].join("  ");
    });
    const funds = companies.filter(isFund).map((c) => c.symbol);
    const alphaVantageReason = source === "Yahoo Finance" ? firstReason(other) : undefined;

    const text = [
      `**Comparable Company Analysis**: ${companies.map((c) => c.symbol).join(" vs ")}`,
      ...(chosen.staleSince ? [staleWarning(source, chosen.staleSince)] : []),
      "",
      `  ${"Metric".padEnd(16)} ${companies.map((c) => column(c.symbol)).join("")}`,
      ...rows,
      "",
      `Source: ${source} for every company${alphaVantageReason ? alphaVantageFailure(alphaVantageReason) : ""}`,
      "Profit margin covers the trailing 12 months; revenue growth is the latest quarter against a year earlier. EPS depends on the share count, so it does not rank companies.",
      ...(source === "Yahoo Finance"
        ? ["Dividend yield annualizes the latest payout, so a one-off payment inflates it."]
        : []),
      ...companies.flatMap((c) => (c.withheldNote ? [`⚠ ${c.symbol}: ${c.withheldNote}`] : [])),
      ...funds.map((symbol) => `${symbol} is a fund: its P/E is the average of its holdings.`),
      ...(unavailableLines.length > 0
        ? ["", `Unavailable fundamentals: ${unavailableSymbols.join(", ")}`, ...unavailableLines]
        : []),
    ].join("\n");

    return {
      content: [{ type: "text", text }],
      details: { dataSource: source, companies, metrics, unavailableSymbols, unavailableReasons },
    };
  },
};

function column(text: string): string {
  return ` ${text.padStart(12)}`;
}

function firstReason(sourced: SourcedCompanies | undefined): string {
  return sourced?.reasons.values().next().value ?? "only an expired copy is available";
}

function missingReason(
  symbol: string,
  chosen: SourcedCompanies,
  other: SourcedCompanies | undefined,
): string {
  const reasonFrom = (source: OverviewSource) =>
    (chosen.source === source ? chosen : other)?.reasons.get(symbol) ??
    "has figures, left out to keep the table to one source";
  return bothFailed(reasonFrom("Alpha Vantage"), reasonFrom("Yahoo Finance"));
}
