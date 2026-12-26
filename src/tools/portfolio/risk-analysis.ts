import { Type } from "@sinclair/typebox";
import type { AgentTool } from "../../types/agent-tool.js";
import type { OHLCV } from "../../types/market.js";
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

    const coarse = coarsePriceSteps(closes);
    if (coarse) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ Risk analysis unavailable for ${symbol}: its price history is rounded to ${coarse.distinct} distinct closes over ${closes.length} days (steps of about ${Math.round(coarse.step * 100)}% of the price), too coarse for return, volatility, drawdown or VaR figures.`,
          },
        ],
        details: null,
      };
    }

    const annualization = periodsPerYear(bars.map((b) => b.date));
    let metrics: RiskMetrics;
    try {
      metrics = computeRiskMetrics(symbol, bars, annualization);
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

    const totalReturn = metrics.returnBasis === "total";
    const caveats = totalReturn
      ? source.caveats
      : [
          ...source.caveats,
          `Price change only: dividends are not included, because ${source.label} gave no usable dividend-adjusted closes for ${symbol}. A holding that pays income returned more than shown.`,
        ];
    const windowDays = daysBetween(bars[0].date, bars[bars.length - 1].date);
    const compounding =
      windowDays < FULL_YEAR_MIN_DAYS
        ? `compound; projected from ${Math.round(windowDays)} days, not a full year`
        : "compound";

    const text = [
      `**${symbol} Risk Analysis** (${period} lookback: ${bars[0].date} to ${bars[bars.length - 1].date}, ${closes.length} days)`,
      `Source: ${source.label}`,
      ...caveats.map((caveat) => `Caveat: ${caveat}`),
      `Annualized with ${annualization} periods/year (${annualization === 365 ? "bars on every calendar day" : "trading-day calendar"})`,
      `Basis for all figures: ${totalReturn ? "total return, dividends reinvested" : "price change, dividends not included"}`,
      ``,
      `Return Over Window: ${(metrics.periodReturn * 100).toFixed(2)}%`,
      `Annualized Return: ${(metrics.annualizedReturn * 100).toFixed(2)}% (${compounding})`,
      `Annualized Volatility: ${(metrics.annualizedVolatility * 100).toFixed(2)}%`,
      `Sharpe Ratio: ${metrics.sharpeRatio.toFixed(2)} ${sharpeLabel(metrics)}`,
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
        caveats,
      },
    };
  },
};

/** Rounding steps above this share of the price swamp the daily moves being measured. */
const MAX_PRICE_STEP = 0.05;

/**
 * Closes the source rounded so coarsely that most daily returns are rounding,
 * as Yahoo does for a coin worth millionths of a dollar. A flat series has no
 * steps and passes.
 */
function coarsePriceSteps(closes: number[]): { distinct: number; step: number } | null {
  const levels = [...new Set(closes)].sort((a, b) => a - b);
  if (levels.length < 2) return null;
  const middle = (sorted: number[]) => sorted[Math.floor(sorted.length / 2)];
  const steps = levels.slice(1).map((level, i) => level - levels[i]);
  const step = middle(steps.sort((a, b) => a - b)) / middle([...closes].sort((a, b) => a - b));
  return step > MAX_PRICE_STEP ? { distinct: levels.length, step } : null;
}

/** Daily bars per year: exchange-traded series have ~252 sessions, 24/7 markets such as crypto have 365. */
export type PeriodsPerYear = 252 | 365;

// Midway between a trading-day calendar (~0.69 bars per calendar day) and a 24/7 one (1.0), so
// holidays or a few missing bars cannot flip the basis.
const EVERY_DAY_MIN_BARS_PER_DAY = 0.85;
const MS_PER_DAY = 86_400_000;
/** A one-year lookback starts and ends on sessions, so it can run some days short. */
const FULL_YEAR_MIN_DAYS = 350;
const DAYS_PER_YEAR = 365.25;

function daysBetween(first: string, last: string): number {
  return (Date.parse(last) - Date.parse(first)) / MS_PER_DAY;
}

export function periodsPerYear(dates: string[]): PeriodsPerYear {
  const first = dates[0];
  const last = dates[dates.length - 1];
  const spanDays = daysBetween(first, last);
  if (!(spanDays > 0)) return 252;
  return (dates.length - 1) / spanDays >= EVERY_DAY_MIN_BARS_PER_DAY ? 365 : 252;
}

/** Assumed yearly risk-free rate for the Sharpe ratio. */
const RISK_FREE_RATE = 0.05;
const BELOW_RISK_FREE = `below the assumed ${RISK_FREE_RATE * 100}% risk-free rate`;

type RiskBar = Pick<OHLCV, "date" | "close" | "adjustedClose">;

/**
 * Every figure comes from one series: the dividend-adjusted closes when each
 * bar has one, else the closes. A payout then never counts as a loss in one
 * figure and as income in another, and one series never mixes the two.
 */
export function computeRiskMetrics(
  symbol: string,
  bars: RiskBar[],
  periodsPerYear: PeriodsPerYear,
): RiskMetrics {
  const adjusted = bars.flatMap(({ adjustedClose }) =>
    adjustedClose !== undefined && adjustedClose > 0 ? [adjustedClose] : [],
  );
  const returnBasis = adjusted.length === bars.length ? "total" : "price";
  const closes = returnBasis === "total" ? adjusted : bars.map((bar) => bar.close);
  const dailyReturns = computeDailyReturns(closes);
  if (dailyReturns.length === 0) {
    throw new Error("insufficient usable price history");
  }
  const start = closes.findIndex((close) => close > 0);
  const growth = closes[closes.length - 1] / closes[start];
  const years = daysBetween(bars[start].date, bars[bars.length - 1].date) / DAYS_PER_YEAR;
  const avgDailyReturn = mean(dailyReturns);
  const dailyVol = stddev(dailyReturns);

  const annualizedReturn = growth ** (1 / years) - 1;
  const annualizedVolatility = dailyVol * Math.sqrt(periodsPerYear);

  // Sharpe ratio, by convention on the average daily return, not the compound one.
  const riskFreeDaily = RISK_FREE_RATE / periodsPerYear;
  const sharpeRatio =
    dailyVol === 0 ? 0 : ((avgDailyReturn - riskFreeDaily) / dailyVol) * Math.sqrt(periodsPerYear);

  const maxDrawdown = computeMaxDrawdown(closes);
  const var95 = computeVaR(dailyReturns, 0.05);

  return {
    symbol,
    returnBasis,
    periodReturn: growth - 1,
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

function sharpeLabel({ sharpeRatio: s, returnBasis }: RiskMetrics): string {
  if (s >= 2) return "(Excellent)";
  if (s >= 1) return "(Good)";
  if (s >= 0) return "(Below average)";
  return returnBasis === "total"
    ? `(Return ${BELOW_RISK_FREE})`
    : `(Price change alone, without dividends, is ${BELOW_RISK_FREE})`;
}

function riskSummary(m: RiskMetrics): string {
  const signals: string[] = [];
  if (m.annualizedVolatility > 0.4) signals.push("High volatility stock");
  if (m.maxDrawdown > 0.3) signals.push("Large historical drawdown (>30%)");
  if (m.sharpeRatio < 0 && m.returnBasis === "total") signals.push(`Return ${BELOW_RISK_FREE}`);
  if (m.sharpeRatio >= 1.5) signals.push("Strong risk-adjusted performance");
  if (m.var95 > 0.03) signals.push("High daily VaR (>3%)");
  return signals.length > 0 ? `Flags: ${signals.join(" | ")}` : "Risk profile appears moderate";
}
