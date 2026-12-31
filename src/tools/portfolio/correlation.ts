import { Type } from "@sinclair/typebox";
import type { AgentTool } from "../../types/agent-tool.js";
import type { OHLCV } from "../../types/market.js";
import { RISK_LOOKBACK_PERIODS, type RiskMetrics } from "../../types/portfolio.js";
import { describeHistorySource, fetchHistoryWithFallback } from "../market/stock-history.js";
import { computeDailyReturns } from "./risk-analysis.js";

export function computeCorrelation(returnsA: number[], returnsB: number[]): number {
  const n = Math.min(returnsA.length, returnsB.length);
  if (n === 0) return 0;

  let sumA = 0,
    sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += returnsA[i];
    sumB += returnsB[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0,
    varA = 0,
    varB = 0;
  for (let i = 0; i < n; i++) {
    const dA = returnsA[i] - meanA;
    const dB = returnsB[i] - meanB;
    cov += dA * dB;
    varA += dA * dA;
    varB += dB * dB;
  }

  if (varA === 0 || varB === 0) return 0;
  return cov / Math.sqrt(varA * varB);
}

type DatedClose = Pick<OHLCV, "date" | "close">;

const isPrice = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

interface ComparableCloses {
  closes: Map<string, DatedClose[]>;
  returnBasis: RiskMetrics["returnBasis"];
  /** Symbols without a dividend-adjusted close on every usable bar. */
  unadjusted: string[];
}

/**
 * One basis for every symbol: dividend-adjusted closes when each bar of each
 * one has them, else raw closes for all. Bars without a usable close are left
 * out before dates are joined, so every return spans the same days in both
 * series of a pair.
 */
function comparableCloses(historiesBySymbol: Map<string, OHLCV[]>): ComparableCloses {
  const usable = new Map(
    [...historiesBySymbol].map(([symbol, bars]) => [
      symbol,
      bars.filter((bar) => isPrice(bar.close)),
    ]),
  );
  const unadjusted = [...usable]
    .filter(([, bars]) => !bars.every((bar) => isPrice(bar.adjustedClose)))
    .map(([symbol]) => symbol);
  const returnBasis = unadjusted.length === 0 ? "total" : "price";
  const closes = new Map(
    [...usable].map(([symbol, bars]) => [
      symbol,
      bars.map(({ date, close, adjustedClose }) => ({
        date,
        close: returnBasis === "total" ? (adjustedClose ?? close) : close,
      })),
    ]),
  );
  return { closes, returnBasis, unadjusted };
}

const DEFAULT_MIN_OVERLAP = 20;
export function alignReturnsByDate(
  historiesBySymbol: Map<string, DatedClose[]>,
  minOverlap: number = DEFAULT_MIN_OVERLAP,
): Map<string, number[]> {
  const priceByDate = new Map<string, Map<string, number>>();
  for (const [symbol, bars] of historiesBySymbol) {
    const dateMap = new Map<string, number>();
    for (const bar of bars) {
      dateMap.set(bar.date, bar.close);
    }
    priceByDate.set(symbol, dateMap);
  }

  const symbols = [...historiesBySymbol.keys()];
  const firstSymbol = symbols[0];
  if (!firstSymbol) {
    throw new Error("No histories available for correlation analysis.");
  }
  const firstDates = priceByDate.get(firstSymbol);
  if (!firstDates) {
    throw new Error(`Missing price history for ${firstSymbol}.`);
  }
  const commonDates = [...firstDates.keys()]
    .filter((date) => symbols.every((s) => priceByDate.get(s)?.has(date)))
    .sort();

  if (commonDates.length < minOverlap) {
    throw new Error(
      `Insufficient date overlap for correlation: ${commonDates.length} common dates (need ${minOverlap}+). Symbols may trade on different exchanges or have sparse history.`,
    );
  }

  const result = new Map<string, number[]>();
  for (const symbol of symbols) {
    const dateMap = priceByDate.get(symbol);
    if (!dateMap) throw new Error(`Missing price history for ${symbol}.`);
    const alignedCloses = commonDates.map((d) => {
      const close = dateMap.get(d);
      if (close === undefined) throw new Error(`Missing close for ${symbol} on ${d}.`);
      return close;
    });
    result.set(symbol, computeDailyReturns(alignedCloses));
  }

  return result;
}

const params = Type.Object({
  symbols: Type.Array(Type.String(), {
    description:
      "Array of 2+ ticker symbols to compute correlation matrix (e.g. ['AAPL','MSFT','GOOGL'])",
    minItems: 2,
  }),
  period: Type.Optional(
    Type.Union(
      RISK_LOOKBACK_PERIODS.map((period) => Type.Literal(period)),
      {
        description:
          "Lookback window for historical returns (not the investment horizon): 6mo, 1y, 2y, or 5y. Default: 1y.",
      },
    ),
  ),
});

export const correlationTool: AgentTool<typeof params> = {
  name: "analyze_correlation",
  label: "Correlation Matrix",
  description:
    "Compute pairwise return correlations between 2+ stocks. If one symbol cannot be fetched, computes over the remaining 2+ symbols and lists dropped symbols. Uses total returns (dividends included) when every symbol has them, otherwise price changes for all, and says which. Identifies highly correlated positions (|r| > 0.7) as concentration risk. Useful for portfolio diversification analysis.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbols = [...new Set(args.symbols.map((s) => s.toUpperCase()))];
    const period = args.period ?? "1y";

    if (symbols.length < 2) {
      throw new Error("Need at least 2 symbols for correlation analysis.");
    }

    const results = await Promise.all(
      symbols.map(async (s) => ({
        symbol: s,
        result: await fetchHistoryWithFallback(s, period, "1d", { splitAdjusted: true }),
      })),
    );

    const dropped = results.flatMap((r) =>
      r.result.status === "unavailable" ? [{ symbol: r.symbol, reason: r.result.reason }] : [],
    );
    const succeeded = results.filter((r) => r.result.status === "ok");
    if (succeeded.length < 2) {
      const droppedText =
        dropped.length > 0
          ? `\n\nSymbols dropped:\n${dropped.map((d) => `  - ${d.symbol}: ${d.reason}`).join("\n")}`
          : "";
      return {
        content: [
          {
            type: "text",
            text: `⚠ Correlation analysis unavailable — need at least 2 symbols with usable history.${droppedText}`,
          },
        ],
        details: null,
      };
    }

    const historiesBySymbol = new Map<string, OHLCV[]>();
    const sources: Record<string, string> = {};
    const sourceLabels: string[] = [];
    const caveats: string[] = [];
    for (const { symbol: sym, result: r } of results) {
      if (r.status !== "ok") continue;
      historiesBySymbol.set(sym, r.data);
      const source = describeHistorySource(r);
      sources[sym] = source.provider;
      sourceLabels.push(`${sym} ${source.label}`);
      caveats.push(...source.caveats.map((caveat) => `${sym}: ${caveat}`));
    }

    const { closes, returnBasis, unadjusted } = comparableCloses(historiesBySymbol);
    if (returnBasis === "price") {
      caveats.push(
        `Price change only: dividends are not included for any symbol, because there were no usable dividend-adjusted closes for ${unadjusted.join(", ")}. The price drop on a payout day counts as a loss, which can raise or lower these figures, most of all for funds that pay out regularly.`,
      );
    }
    const returnsBySymbol = alignReturnsByDate(closes);
    const survivorSymbols = [...historiesBySymbol.keys()];

    const matrix: Record<string, Record<string, number>> = {};
    const warnings: string[] = [];

    for (const a of survivorSymbols) {
      matrix[a] = {};
      for (const b of survivorSymbols) {
        if (a === b) {
          matrix[a][b] = 1.0;
        } else if (matrix[b]?.[a] != null) {
          matrix[a][b] = matrix[b][a];
        } else {
          const returnsA = returnsBySymbol.get(a);
          const returnsB = returnsBySymbol.get(b);
          if (!returnsA || !returnsB) {
            throw new Error(`Missing aligned returns for ${a}/${b}.`);
          }
          const r = computeCorrelation(returnsA, returnsB);
          matrix[a][b] = r;
          if (Math.abs(r) > 0.7) {
            warnings.push(`${a}/${b}: r=${r.toFixed(2)} — high correlation, concentration risk`);
          }
        }
      }
    }

    const header = `**Correlation Matrix** (${period} lookback, daily returns)`;
    const colHeader = `${"".padEnd(8)} ${survivorSymbols.map((s) => s.padStart(8)).join("")}`;
    const rows = survivorSymbols.map((a) => {
      const cells = survivorSymbols.map((b) => matrix[a][b].toFixed(2).padStart(8));
      return `${a.padEnd(8)} ${cells.join("")}`;
    });

    const lines = [
      header,
      `Sources: ${sourceLabels.join(", ")}`,
      `Basis: ${returnBasis === "total" ? "total return, dividends reinvested" : "price change, dividends not included"}`,
      "",
      colHeader,
      ...rows,
    ];
    if (caveats.length > 0) {
      lines.push("", "Caveats:");
      for (const caveat of caveats) lines.push(`  - ${caveat}`);
    }
    if (dropped.length > 0) {
      lines.push("", "Symbols dropped:");
      for (const drop of dropped) lines.push(`  - ${drop.symbol}: ${drop.reason}`);
    }
    if (warnings.length > 0) {
      lines.push("", "**Concentration Warnings:**");
      for (const w of warnings) lines.push(`  - ${w}`);
    } else {
      lines.push(
        "",
        "No pair is above the |r| 0.7 warning level. That alone does not show that the portfolio is diversified: holdings of near-identical assets can still have a low daily correlation, so check what each one holds.",
      );
    }

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      details: { matrix, returnBasis, warnings, dropped, sources, caveats },
    };
  },
};
