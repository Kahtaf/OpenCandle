import { Type } from "@sinclair/typebox";
import type { AgentTool } from "../../types/agent-tool.js";
import { RISK_LOOKBACK_PERIODS, type RiskMetrics } from "../../types/portfolio.js";
import { describeHistorySource, fetchHistoryWithFallback } from "../market/stock-history.js";

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT, SPY)" }),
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

export interface RiskAnalysisDetails extends RiskMetrics {
  periodsPerYear: PeriodsPerYear;
  provider: string;
  caveats: string[];
}

export const riskAnalysisTool: AgentTool<typeof params, RiskAnalysisDetails | null> = {
  name: "analyze_risk",
  label: "Risk Analysis",
  description:
    "Compute risk metrics for a stock: annualized return, volatility, Sharpe ratio, max drawdown, and Value at Risk (95%). All computed locally from historical data.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const period = args.period ?? "1y";
    const result = await fetchHistoryWithFallback(symbol, period, "1d", { splitAdjusted: true });
    if (result.status === "unavailable") {
      return {
        content: [
          { type: "text", text: `⚠ Risk analysis unavailable for ${symbol} (${result.reason}).` },
        ],
        details: null,
      };
    }
    const source = describeHistorySource(result);
    const bars = result.data;
    const closes = bars.map((b) => b.close);

    if (closes.length < 30) {
      return {
        content: [
          {
            type: "text",
            text: `Insufficient data for risk analysis (need 30+ days, got ${closes.length})`,
          },
        ],
        details: null,
      };
    }

    const annualization = periodsPerYear(bars.map((b) => b.date));
    let metrics: RiskMetrics;
    try {
      metrics = computeRiskMetrics(symbol, closes, annualization);
    } catch (error) {
      if (error instanceof Error && error.message === "insufficient usable price history") {
        return {
          content: [
            {
              type: "text",
              text: `Insufficient data for risk analysis (no usable price returns after filtering invalid closes)`,
            },
          ],
          details: null,
        };
      }
      throw error;
    }

    const text = [
      `**${symbol} Risk Analysis** (${period} lookback: ${bars[0].date} to ${bars[bars.length - 1].date}, ${closes.length} days)`,
      `Source: ${source.label}`,
      ...source.caveats.map((caveat) => `Caveat: ${caveat}`),
      `Annualized with ${annualization} periods/year (${annualization === 365 ? "bars on every calendar day" : "trading-day calendar"})`,
      ``,
      `Annualized Return: ${(metrics.annualizedReturn * 100).toFixed(2)}%`,
      `Annualized Volatility: ${(metrics.annualizedVolatility * 100).toFixed(2)}%`,
      `Sharpe Ratio: ${metrics.sharpeRatio.toFixed(2)} ${sharpeLabel(metrics.sharpeRatio)}`,
      `Max Drawdown: ${(metrics.maxDrawdown * 100).toFixed(2)}%`,
      `Value at Risk (95%, daily): ${(metrics.var95 * 100).toFixed(2)}%`,
      ``,
      riskSummary(metrics),
    ].join("\n");

    return {
      content: [{ type: "text", text }],
      details: {
        ...metrics,
        periodsPerYear: annualization,
        provider: source.provider,
        caveats: source.caveats,
      },
    };
  },
};

/** Daily bars per year: exchange-traded series have ~252 sessions, 24/7 markets such as crypto have 365. */
export type PeriodsPerYear = 252 | 365;

// Midway between a trading-day calendar (~0.69 bars per calendar day) and a 24/7 one (1.0), so
// holidays or a few missing bars cannot flip the basis.
const EVERY_DAY_MIN_BARS_PER_DAY = 0.85;
const MS_PER_DAY = 86_400_000;

export function periodsPerYear(dates: string[]): PeriodsPerYear {
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (first === undefined || last === undefined) return 252;
  const spanDays = (Date.parse(last) - Date.parse(first)) / MS_PER_DAY;
  if (!(spanDays > 0)) return 252;
  return (dates.length - 1) / spanDays >= EVERY_DAY_MIN_BARS_PER_DAY ? 365 : 252;
}

export function computeRiskMetrics(
  symbol: string,
  closes: number[],
  periodsPerYear: PeriodsPerYear,
): RiskMetrics {
  const dailyReturns = computeDailyReturns(closes);
  if (dailyReturns.length === 0) {
    throw new Error("insufficient usable price history");
  }
  const avgDailyReturn = mean(dailyReturns);
  const dailyVol = stddev(dailyReturns);

  const annualizedReturn = avgDailyReturn * periodsPerYear;
  const annualizedVolatility = dailyVol * Math.sqrt(periodsPerYear);

  // Sharpe ratio (assuming 5% risk-free rate)
  const riskFreeDaily = 0.05 / periodsPerYear;
  const sharpeRatio =
    dailyVol === 0 ? 0 : ((avgDailyReturn - riskFreeDaily) / dailyVol) * Math.sqrt(periodsPerYear);

  const maxDrawdown = computeMaxDrawdown(closes);
  const var95 = computeVaR(dailyReturns, 0.05);

  return {
    symbol,
    annualizedReturn,
    annualizedVolatility,
    sharpeRatio,
    maxDrawdown,
    var95,
  };
}

export function computeDailyReturns(prices: number[]): number[] {
  const returns: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] <= 0) continue;
    returns.push((prices[i] - prices[i - 1]) / prices[i - 1]);
  }
  return returns;
}

export function computeMaxDrawdown(prices: number[]): number {
  let peak = 0;
  let maxDd = 0;
  for (const price of prices) {
    if (price <= 0 && peak <= 0) continue;
    if (price > peak) peak = price;
    if (peak <= 0) continue;
    const dd = (peak - price) / peak;
    if (dd > maxDd) maxDd = dd;
  }
  return maxDd;
}

/** Historical VaR as a loss, so a gain at the percentile is zero loss, not its size. */
export function computeVaR(returns: number[], confidence: number): number {
  if (returns.length === 0) {
    throw new Error("insufficient usable price history");
  }
  const sorted = [...returns].sort((a, b) => a - b);
  const idx = Math.floor(sorted.length * confidence);
  return Math.max(0, -sorted[idx]);
}

function mean(arr: number[]): number {
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stddev(arr: number[]): number {
  const m = mean(arr);
  const variance = arr.reduce((sum, val) => sum + (val - m) ** 2, 0) / arr.length;
  return Math.sqrt(variance);
}

function sharpeLabel(s: number): string {
  if (s >= 2) return "(Excellent)";
  if (s >= 1) return "(Good)";
  if (s >= 0) return "(Below average)";
  return "(Negative — losing money)";
}

function riskSummary(m: RiskMetrics): string {
  const signals: string[] = [];
  if (m.annualizedVolatility > 0.4) signals.push("High volatility stock");
  if (m.maxDrawdown > 0.3) signals.push("Large historical drawdown (>30%)");
  if (m.sharpeRatio < 0) signals.push("Negative risk-adjusted returns");
  if (m.sharpeRatio >= 1.5) signals.push("Strong risk-adjusted performance");
  if (m.var95 > 0.03) signals.push("High daily VaR (>3%)");
  return signals.length > 0 ? `Flags: ${signals.join(" | ")}` : "Risk profile appears moderate";
}
