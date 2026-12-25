import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import { isOverSoftThreshold } from "../../infra/lse-byte-budget.js";
import type { FxResult } from "../../portfolio/fx.js";
import { getFinancials, getOverview } from "../../providers/alpha-vantage.js";
import { getLseFinancials } from "../../providers/lse.js";
import { ProviderCredentialError } from "../../providers/provider-credential-error.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import { getQuote, getYahooFinancials } from "../../providers/yahoo-finance.js";
import { createFxResolver } from "../../providers/yahoo-fx.js";
import type { ProviderResult } from "../../runtime/evidence.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { FinancialStatement } from "../../types/fundamentals.js";
import { currencyPrefix, formatMoney } from "../formatting.js";

export interface DCFResult {
  intrinsicValue: number;
  enterpriseValue: number;
  terminalValue: number;
  netDebt: number;
  projectedCashFlows: Array<{ year: number; fcf: number; presentValue: number }>;
  assumptions: {
    fcf: number;
    growthRate: number;
    discountRate: number;
    terminalGrowth: number;
    years: number;
  };
  sensitivityTable: Array<{ growthRate: number; discountRate: number; intrinsicValue: number }>;
  warnings: string[];
}

export interface DCFParams {
  freeCashFlow: number;
  growthRate: number;
  discountRate: number;
  terminalGrowth: number;
  years: number;
  netDebt: number;
  sharesOutstanding: number;
}

export function computeDCF(params: DCFParams): DCFResult {
  const {
    freeCashFlow,
    growthRate,
    discountRate,
    terminalGrowth,
    years,
    netDebt,
    sharesOutstanding,
  } = params;

  // Gordon Growth requires discount > terminal growth; a non-positive spread
  // divides by zero or flips the terminal value's sign.
  if (discountRate <= terminalGrowth) {
    throw new Error(
      `Gordon Growth constraint violated: terminal growth (${(terminalGrowth * 100).toFixed(1)}%) must be below the discount rate (${(discountRate * 100).toFixed(1)}%).`,
    );
  }

  // Project future cash flows (mid-year convention: discount at year-0.5)
  const projectedCashFlows: Array<{ year: number; fcf: number; presentValue: number }> = [];
  for (let y = 1; y <= years; y++) {
    const fcf = freeCashFlow * (1 + growthRate) ** y;
    const pv = fcf / (1 + discountRate) ** (y - 0.5); // mid-year convention
    projectedCashFlows.push({ year: y, fcf, presentValue: pv });
  }

  // Terminal value (Gordon Growth Model), discounted at full year (end of projection)
  const finalFCF = freeCashFlow * (1 + growthRate) ** years;
  const terminalValue = (finalFCF * (1 + terminalGrowth)) / (discountRate - terminalGrowth);
  const pvTerminal = terminalValue / (1 + discountRate) ** years;

  // Enterprise value
  const sumPVs = projectedCashFlows.reduce((s, cf) => s + cf.presentValue, 0);
  const enterpriseValue = sumPVs + pvTerminal;

  // Equity value → per share
  const equityValue = enterpriseValue - netDebt;
  const intrinsicValue = equityValue / sharesOutstanding;

  // Sensitivity table: vary growth ±2% and discount ±2%
  const sensitivityTable: Array<{
    growthRate: number;
    discountRate: number;
    intrinsicValue: number;
  }> = [];
  for (let gDelta = -0.02; gDelta <= 0.02; gDelta += 0.01) {
    for (let dDelta = -0.02; dDelta <= 0.02; dDelta += 0.01) {
      const g = growthRate + gDelta;
      const d = discountRate + dDelta;
      if (d <= terminalGrowth || d <= 0 || g < 0) continue;
      const sensResult = computeDCFSimple(
        freeCashFlow,
        g,
        d,
        terminalGrowth,
        years,
        netDebt,
        sharesOutstanding,
      );
      sensitivityTable.push({ growthRate: g, discountRate: d, intrinsicValue: sensResult });
    }
  }

  // Validation warnings (inspired by Anthropic financial plugins + Dexter)
  const warnings: string[] = [];
  const tvPctOfEV = pvTerminal / enterpriseValue;
  if (tvPctOfEV > 0.85) {
    warnings.push(
      `Terminal value is ${(tvPctOfEV * 100).toFixed(0)}% of enterprise value (typical: 40-80%). The valuation is heavily dependent on terminal assumptions.`,
    );
  }
  const spreadPct = discountRate - terminalGrowth;
  if (spreadPct < 0.02) {
    warnings.push(
      `Terminal growth (${(terminalGrowth * 100).toFixed(1)}%) is very close to discount rate (${(discountRate * 100).toFixed(1)}%). Small changes in assumptions will produce large swings in value.`,
    );
  }
  if (discountRate < 0.05 || discountRate > 0.2) {
    warnings.push(
      `Discount rate of ${(discountRate * 100).toFixed(1)}% is outside typical WACC range (5-20%).`,
    );
  }
  if (growthRate > 0.2) {
    warnings.push(
      `Growth rate of ${(growthRate * 100).toFixed(1)}% exceeds 20%. High growth is difficult to sustain — consider a multi-stage model.`,
    );
  }

  return {
    intrinsicValue,
    enterpriseValue,
    terminalValue,
    netDebt,
    projectedCashFlows,
    assumptions: {
      fcf: freeCashFlow,
      growthRate,
      discountRate,
      terminalGrowth,
      years,
    },
    sensitivityTable,
    warnings,
  };
}

function computeDCFSimple(
  fcf: number,
  g: number,
  d: number,
  tg: number,
  years: number,
  debt: number,
  shares: number,
): number {
  let sumPV = 0;
  for (let y = 1; y <= years; y++) {
    sumPV += (fcf * (1 + g) ** y) / (1 + d) ** (y - 0.5); // mid-year convention
  }
  const finalFCF = fcf * (1 + g) ** years;
  const tv = (finalFCF * (1 + tg)) / (d - tg);
  const pvTV = tv / (1 + d) ** years;
  return (sumPV + pvTV - debt) / shares;
}

export function computeNetDebt(f: FinancialStatement): number | null {
  if (f.totalDebt != null && f.cashAndEquivalents != null) {
    return f.totalDebt - f.cashAndEquivalents;
  }
  return null;
}

async function optionalAlphaVantage<T>(
  apiKey: string | undefined,
  fn: (apiKey: string) => Promise<T>,
): Promise<ProviderResult<T>> {
  if (!apiKey) {
    return {
      status: "unavailable",
      reason: "Alpha Vantage API key not configured",
      provider: "alphavantage",
    };
  }
  try {
    return await wrapProvider("alphavantage", () => fn(apiKey));
  } catch (error) {
    if (error instanceof ProviderCredentialError) {
      return {
        status: "unavailable",
        reason: `Alpha Vantage credential ${error.reason}`,
        provider: "alphavantage",
      };
    }
    throw error;
  }
}

/** LSE statements first; Alpha Vantage only when LSE has no fresh statements. */
async function loadStatementFinancials(
  symbol: string,
  lseConfigured: boolean,
  alphaVantageApiKey: string | undefined,
): Promise<{
  lseFinancialsResult: ProviderResult<FinancialStatement[]> | undefined;
  lseIsFresh: boolean;
  alphaVantageFinancialsResult: ProviderResult<FinancialStatement[]> | undefined;
}> {
  let lseFinancialsResult: ProviderResult<FinancialStatement[]> | undefined;
  if (lseConfigured && !isOverSoftThreshold()) {
    try {
      lseFinancialsResult = await wrapProvider("lse", () => getLseFinancials(symbol));
    } catch (error) {
      if (!(error instanceof ProviderCredentialError)) throw error;
      lseFinancialsResult = {
        status: "unavailable",
        reason: `London Strategic Edge credential ${error.reason}`,
        provider: "lse",
      };
    }
  }
  const lseIsFresh =
    lseFinancialsResult?.status === "ok" &&
    lseFinancialsResult.data.length > 0 &&
    !lseFinancialsResult.stale;
  const alphaVantageFinancialsResult = lseIsFresh
    ? undefined
    : await optionalAlphaVantage(alphaVantageApiKey, (apiKey) => getFinancials(symbol, apiKey));
  return { lseFinancialsResult, lseIsFresh, alphaVantageFinancialsResult };
}

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
  growth_rate: Type.Optional(
    Type.Number({
      description:
        "Annual FCF growth rate as decimal (e.g. 0.10 for 10%). If omitted, estimated from historical data.",
    }),
  ),
  discount_rate: Type.Optional(
    Type.Number({ description: "Discount rate / WACC as decimal (default: 0.10 for 10%)" }),
  ),
  terminal_growth: Type.Optional(
    Type.Number({ description: "Terminal growth rate as decimal (default: 0.03 for 3%)" }),
  ),
  projection_years: Type.Optional(
    Type.Number({ description: "Years to project forward (default: 5)" }),
  ),
});

export const dcfTool: AgentTool<typeof params> = {
  name: "compute_dcf",
  label: "DCF Valuation",
  description:
    "Compute a Discounted Cash Flow (DCF) intrinsic value estimate for a stock. Uses free cash flow, growth projections, and a discount rate to estimate what the stock is worth. Returns intrinsic value per share, margin of safety vs current price, and a sensitivity table.",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const config = getConfig();
    const alphaVantageApiKey = config.alphaVantageApiKey;
    // The quote loads alongside the statements. Promise.all observes both, so
    // when Stop fails one while the other is still pending, the rejection is
    // never left unhandled (an unhandled rejection exits the process).
    const [quoteResult, { lseFinancialsResult, lseIsFresh, alphaVantageFinancialsResult }] =
      await Promise.all([
        wrapProvider("yahoo", () => getQuote(symbol)),
        loadStatementFinancials(symbol, !!config.lseApiKey, alphaVantageApiKey),
      ]);

    const missing: string[] = [];
    if (quoteResult.status === "unavailable") missing.push(`stock quote (${quoteResult.reason})`);

    if (quoteResult.status === "unavailable") {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}. Missing: ${missing.join(", ")}. Both financials and current price are required.`,
          },
        ],
        details: null,
      };
    }

    const quote = quoteResult.data;
    if (quote.price <= 0) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}. Missing: current stock price. DCF output requires a real current quote price.`,
          },
        ],
        details: null,
      };
    }

    let financialsSource = lseIsFresh ? "London Strategic Edge" : "Alpha Vantage";
    let financials: FinancialStatement[];
    if (lseIsFresh && lseFinancialsResult?.status === "ok") {
      financials = lseFinancialsResult.data;
    } else if (
      alphaVantageFinancialsResult?.status === "ok" &&
      !alphaVantageFinancialsResult.stale
    ) {
      financials = alphaVantageFinancialsResult.data;
    } else {
      const alphaVantageReason =
        alphaVantageFinancialsResult?.status === "ok"
          ? `stale cached financial statements${
              alphaVantageFinancialsResult.timestamp
                ? ` from ${alphaVantageFinancialsResult.timestamp}`
                : ""
            }`
          : (alphaVantageFinancialsResult?.reason ?? "Alpha Vantage unavailable");
      const yahooFinancialsResult = await wrapProvider("yahoo", () => getYahooFinancials(symbol));
      if (yahooFinancialsResult.status === "unavailable") {
        return {
          content: [
            {
              type: "text",
              text: `⚠ DCF valuation unavailable for ${symbol}. Missing: financial statements (Alpha Vantage: ${alphaVantageReason}; Yahoo Finance: ${yahooFinancialsResult.reason}). Both financials and current price are required.`,
            },
          ],
          details: null,
        };
      }
      if (yahooFinancialsResult.stale) {
        const cachedAt = yahooFinancialsResult.timestamp
          ? ` from ${yahooFinancialsResult.timestamp}`
          : "";
        return {
          content: [
            {
              type: "text",
              text: `⚠ DCF valuation unavailable for ${symbol}. Yahoo Finance returned stale cached financial statements${cachedAt} after Alpha Vantage could not provide fresh financial statements (${alphaVantageReason}). DCF output requires fresh financial statements and a current price.`,
            },
          ],
          details: null,
        };
      }
      financials = yahooFinancialsResult.data;
      financialsSource = "Yahoo Finance";
    }

    // Every statement-derived value stays in the statements' reporting currency.
    const statementCurrency = financials[0]?.currency ?? null;
    const unit = currencyPrefix(statementCurrency);
    const latestFCF = financials[0]?.freeCashFlow ?? null;
    if (latestFCF === null) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}: free cash flow is unavailable in the latest ${financialsSource} statement${financials[0] ? ` (${financials[0].fiscalDate})` : ""}. DCF output requires a reported free cash flow, or operating cash flow and capital expenditure.`,
          },
        ],
        details: null,
      };
    }
    if (latestFCF <= 0) {
      return {
        content: [
          {
            type: "text",
            text: `${symbol} has negative or zero free cash flow (${unit}${latestFCF.toLocaleString()}). DCF is not meaningful for companies without positive FCF.`,
          },
        ],
        details: null,
      };
    }

    // Estimate growth from historical FCF if not provided
    let growthRate = args.growth_rate ?? 0.1;
    if (!args.growth_rate && financials.length >= 2) {
      const olderFCF = financials[1]?.freeCashFlow;
      if (olderFCF && olderFCF > 0) {
        growthRate = Math.max(0.02, Math.min(0.25, (latestFCF - olderFCF) / olderFCF));
      }
    }

    const discountRate = args.discount_rate ?? 0.1;
    const terminalGrowth = args.terminal_growth ?? 0.03;
    if (discountRate <= terminalGrowth) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ Invalid DCF assumptions for ${symbol}: terminal growth (${(terminalGrowth * 100).toFixed(1)}%) must be below the discount rate (${(discountRate * 100).toFixed(1)}%) for the Gordon Growth terminal value to be meaningful. Lower terminal_growth or raise discount_rate.`,
          },
        ],
        details: null,
      };
    }

    const years = args.projection_years ?? 5;
    // Prefer an actual reported share count, then derive from market cap
    // only when needed. Never substitute a placeholder share count.
    const statementSharesOutstanding = financials[0]?.sharesOutstanding;
    let marketCap = quote.marketCap > 0 ? quote.marketCap : 0;
    let sharesOutstanding =
      statementSharesOutstanding && statementSharesOutstanding > 0 ? statementSharesOutstanding : 0;
    if (sharesOutstanding <= 0 && marketCap <= 0) {
      const overviewResult = await optionalAlphaVantage(alphaVantageApiKey, (apiKey) =>
        getOverview(symbol, apiKey),
      );
      if (overviewResult.status === "ok" && overviewResult.data.marketCap > 0) {
        marketCap = overviewResult.data.marketCap;
      }
    }
    if (sharesOutstanding <= 0 && quote.price > 0 && marketCap > 0) {
      sharesOutstanding = marketCap / quote.price;
    }
    if (sharesOutstanding <= 0) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ Cannot compute a per-share DCF for ${symbol}: shares outstanding are unavailable from financial statements and cannot be derived because ${quote.price <= 0 ? "the current quote price is unavailable" : "market capitalization is unavailable from the overview and quote providers"}. Per-share intrinsic value requires a real share count.`,
          },
        ],
        details: null,
      };
    }
    // Signed on purpose: net cash (negative net debt) adds to equity value.
    // Omit the adjustment if debt/cash fields are missing; assets minus
    // liabilities is book equity, not a net-cash proxy.
    const computedNetDebt = financials[0] ? computeNetDebt(financials[0]) : null;
    const netDebt = computedNetDebt ?? 0;

    const result = computeDCF({
      freeCashFlow: latestFCF,
      growthRate,
      discountRate,
      terminalGrowth,
      years,
      netDebt,
      sharesOutstanding,
    });
    if (computedNetDebt == null) {
      result.warnings.push(
        "Net debt adjustment omitted because total debt and cash equivalents were unavailable.",
      );
    }

    const priceCurrency = quote.currency ?? null;
    const comparison = await priceComparison(
      result.intrinsicValue,
      statementCurrency,
      quote.price,
      priceCurrency,
    );

    const lines = [
      `**${symbol} DCF Valuation**`,
      ``,
      `Current Price: ${formatMoney(quote.price, priceCurrency)}`,
      `Intrinsic Value: ${formatMoney(result.intrinsicValue, statementCurrency)}${
        comparison.status === "ok" && comparison.fx
          ? ` (${formatMoney(comparison.value, comparison.fx.target)} at ${describeFx(comparison.fx)})`
          : ""
      }`,
      ...(comparison.status === "ok"
        ? [
            `Margin of Safety: ${(comparison.marginOfSafety * 100).toFixed(1)}%`,
            `Upside/Downside: ${comparison.upside >= 0 ? "+" : ""}${(comparison.upside * 100).toFixed(1)}%`,
          ]
        : [
            `Margin of Safety: not computed`,
            `Upside/Downside: not computed`,
            `⚠ Currency mismatch: the ${financialsSource} ${comparison.reason}${comparison.code.startsWith("unknown_") ? "" : ` (${comparison.code})`}. Intrinsic value is not compared with the current price, so no margin of safety, upside, or over/undervalued verdict follows from these numbers. Do not convert these values with an exchange rate from any other source, including web search or memory, and give no converted intrinsic value, price target, or rating based on this DCF. Tell the user the DCF could not be compared with the price.`,
          ]),
      ``,
      `**Assumptions**`,
      `Financial statements source: ${financialsSource}`,
      `Free Cash Flow: ${unit}${(latestFCF / 1e9).toFixed(2)}B`,
      `Growth Rate: ${(growthRate * 100).toFixed(1)}%`,
      `Discount Rate (WACC): ${(discountRate * 100).toFixed(1)}%`,
      `Terminal Growth: ${(terminalGrowth * 100).toFixed(1)}%`,
      `Projection: ${years} years`,
      ``,
      `**Projected Cash Flows**`,
      ...result.projectedCashFlows.map(
        (cf) =>
          `  Year ${cf.year}: FCF ${unit}${(cf.fcf / 1e9).toFixed(2)}B → PV ${unit}${(cf.presentValue / 1e9).toFixed(2)}B`,
      ),
      `  Terminal Value: ${unit}${(result.terminalValue / 1e9).toFixed(2)}B`,
      `  Enterprise Value: ${unit}${(result.enterpriseValue / 1e9).toFixed(2)}B`,
      ``,
      `**Sensitivity Table** (Intrinsic Value at different Growth/Discount rates)`,
      ...formatSensitivityTable(result.sensitivityTable, unit),
      ...(result.warnings.length > 0
        ? ["", "**Warnings**", ...result.warnings.map((warning) => `- ${warning}`)]
        : []),
    ];

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      details: {
        ...result,
        currency: statementCurrency,
        currentPrice: quote.price,
        priceCurrency,
        ...(comparison.status === "ok"
          ? {
              intrinsicValueInPriceCurrency: comparison.value,
              fx: comparison.fx,
              marginOfSafety: comparison.marginOfSafety,
              upside: comparison.upside,
            }
          : { intrinsicValueInPriceCurrency: null, fx: null, marginOfSafety: null, upside: null }),
        currencyRefusal:
          comparison.status === "refused"
            ? {
                symbol,
                statementCurrency,
                priceCurrency,
                reason: `${financialsSource} ${comparison.reason}`,
                code: comparison.code,
              }
            : null,
      },
    };
  },
};

type OkFx = Extract<FxResult, { status: "ok" }>;
type PriceComparison =
  | { status: "ok"; value: number; fx: OkFx | null; marginOfSafety: number; upside: number }
  | { status: "refused"; reason: string; code: string };

/** Compares intrinsic value with the price in the quote's currency, converting only at a fetched FX rate. */
async function priceComparison(
  intrinsicValue: number,
  statementCurrency: string | null,
  price: number,
  priceCurrency: string | null,
): Promise<PriceComparison> {
  const compare = (value: number, fx: OkFx | null): PriceComparison => ({
    status: "ok",
    value,
    fx,
    marginOfSafety: (value - price) / value,
    upside: (value - price) / price,
  });
  if (!statementCurrency) {
    return {
      status: "refused",
      reason: "statements do not state a reporting currency",
      code: "unknown_statement_currency",
    };
  }
  if (!priceCurrency) {
    return {
      status: "refused",
      reason: `statements report in ${statementCurrency} and the quote states no currency`,
      code: "unknown_price_currency",
    };
  }
  if (statementCurrency === priceCurrency) {
    return compare(intrinsicValue, null);
  }
  const fx = await createFxResolver(Date.now())(statementCurrency, priceCurrency);
  if (fx.status !== "ok") {
    return {
      status: "refused",
      reason: `statements report in ${statementCurrency} and the quote is in ${priceCurrency}, and no current ${statementCurrency}→${priceCurrency} exchange rate was available`,
      code: fx.reason,
    };
  }
  return compare(intrinsicValue * fx.rate, fx);
}

function describeFx(fx: OkFx): string {
  const symbols = fx.legs.map((leg) => leg.requestedSymbol).join(" and ");
  const when =
    fx.observedAt === null
      ? ""
      : `, ${fx.lastSession ? "last close" : "observed"} ${new Date(fx.observedAt).toISOString()}`;
  return `1 ${fx.source} = ${fx.rate.toFixed(4)} ${fx.target} from Yahoo Finance ${symbols}${when}`;
}

function formatSensitivityTable(
  table: Array<{ growthRate: number; discountRate: number; intrinsicValue: number }>,
  unit: string,
): string[] {
  if (table.length === 0) return ["  (insufficient data for sensitivity table)"];

  const discountRates = [...new Set(table.map((e) => e.discountRate))].sort((a, b) => a - b);
  const growthRates = [...new Set(table.map((e) => e.growthRate))].sort((a, b) => a - b);

  const header = `  ${"Growth↓/WACC→".padEnd(14)} ${discountRates.map((d) => `${(d * 100).toFixed(0)}%`.padStart(8)).join("")}`;
  const rows = growthRates.map((g) => {
    const cells = discountRates.map((d) => {
      const entry = table.find((e) => e.growthRate === g && e.discountRate === d);
      return entry ? `${unit}${entry.intrinsicValue.toFixed(0)}`.padStart(8) : "N/A".padStart(8);
    });
    return `  ${`${(g * 100).toFixed(0)}%`.padEnd(14)} ${cells.join("")}`;
  });

  return [header, ...rows];
}
