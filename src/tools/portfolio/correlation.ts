import { Type } from "@sinclair/typebox";
import type { AgentTool } from "../../types/agent-tool.js";
import type { OHLCV } from "../../types/market.js";
import { RISK_LOOKBACK_PERIODS } from "../../types/portfolio.js";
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

const DEFAULT_MIN_OVERLAP = 20;
export function alignReturnsByDate(
  historiesBySymbol: Map<string, OHLCV[]>,
  minOverlap: number = DEFAULT_MIN_OVERLAP,
): Map<string, number[]> {
  // Build date → close price maps for each symbol
  const priceByDate = new Map<string, Map<string, number>>();
  for (const [symbol, bars] of historiesBySymbol) {
    const dateMap = new Map<string, number>();
    for (const bar of bars) {
      dateMap.set(bar.date, bar.close);
    }
    priceByDate.set(symbol, dateMap);
  }

  // Find common dates across all symbols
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

  // Extract aligned close prices, then compute returns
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
    "Compute pairwise return correlations between 2+ stocks. If one symbol cannot be fetched, computes over the remaining 2+ symbols and lists dropped symbols. Identifies highly correlated positions (|r| > 0.7) as concentration risk. Useful for portfolio diversification analysis.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbols = [...new Set(args.symbols.map((s) => s.toUpperCase()))];
    const period = args.period ?? "1y";

    if (symbols.length < 2) {
      throw new Error("Need at least 2 symbols for correlation analysis.");
    }

    // Fetch history for all symbols in parallel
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

    const returnsBySymbol = alignReturnsByDate(historiesBySymbol);
    const survivorSymbols = [...historiesBySymbol.keys()];

    // Build correlation matrix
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

    // Format output
    const header = `**Correlation Matrix** (${period} lookback, daily returns)`;
    const colHeader = `${"".padEnd(8)} ${survivorSymbols.map((s) => s.padStart(8)).join("")}`;
    const rows = survivorSymbols.map((a) => {
      const cells = survivorSymbols.map((b) => matrix[a][b].toFixed(2).padStart(8));
      return `${a.padEnd(8)} ${cells.join("")}`;
    });

    const lines = [header, `Sources: ${sourceLabels.join(", ")}`, "", colHeader, ...rows];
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
      lines.push("", "No high-correlation pairs detected. Portfolio appears diversified.");
    }

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      details: { matrix, warnings, dropped, sources, caveats },
    };
  },
};
