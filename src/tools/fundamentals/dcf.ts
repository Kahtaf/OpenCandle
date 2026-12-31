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
import { dcfCashFlow, growthStatements } from "./fcf-basis.js";
import { estimateFcfGrowth, fadedGrowthPath, type GrowthBasis } from "./fcf-growth.js";

export interface DCFResult {
  intrinsicValue: number;
  enterpriseValue: number;
  terminalValue: number;
  terminalPresentValue: number;
  netDebt: number;
  projectedCashFlows: Array<{
    year: number;
    growthRate: number;
    fcf: number;
    presentValue: number;
  }>;
  assumptions: {
    fcf: number;
    /** Growth in the first projected year. */
    growthRate: number;
    /** Growth in the last projected year; equal to `growthRate` when it is held constant. */
    finalGrowthRate: number;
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
  /** Move growth evenly from `growthRate` to `terminalGrowth` instead of holding it constant. */
  fadeGrowth?: boolean;
  discountRate: number;
  terminalGrowth: number;
  years: number;
  netDebt: number;
  sharesOutstanding: number;
}

export function computeDCF(params: DCFParams): DCFResult {
  const { freeCashFlow, growthRate, discountRate, terminalGrowth, years, netDebt } = params;

  // Gordon Growth requires discount > terminal growth; a non-positive spread
  // divides by zero or flips the terminal value's sign.
  if (discountRate <= terminalGrowth) {
    throw new Error(
      `Gordon Growth constraint violated: terminal growth (${(terminalGrowth * 100).toFixed(1)}%) must be below the discount rate (${(discountRate * 100).toFixed(1)}%).`,
    );
  }

  const {
    projectedCashFlows,
    terminalValue,
    terminalPresentValue,
    enterpriseValue,
    intrinsicValue,
  } = discountCashFlows(params);

  // Sensitivity table: vary growth ±2% and discount ±2%
  const sensitivityTable: DCFResult["sensitivityTable"] = [];
  for (let gDelta = -0.02; gDelta <= 0.02; gDelta += 0.01) {
    for (let dDelta = -0.02; dDelta <= 0.02; dDelta += 0.01) {
      const g = growthRate + gDelta;
      const d = discountRate + dDelta;
      if (d <= terminalGrowth || d <= 0 || g <= -1) continue;
      const { intrinsicValue } = discountCashFlows({ ...params, growthRate: g, discountRate: d });
      sensitivityTable.push({ growthRate: g, discountRate: d, intrinsicValue });
    }
  }

  // Validation warnings (inspired by Anthropic financial plugins + Dexter)
  const warnings: string[] = [];
  const tvPctOfEV = terminalPresentValue / enterpriseValue;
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
    terminalPresentValue,
    netDebt,
    projectedCashFlows,
    assumptions: {
      fcf: freeCashFlow,
      growthRate,
      finalGrowthRate: projectedCashFlows.at(-1)?.growthRate ?? growthRate,
      discountRate,
      terminalGrowth,
      years,
    },
    sensitivityTable,
    warnings,
  };
}

/** One set of assumptions, projected and discounted to a per-share value. */
function discountCashFlows(params: DCFParams) {
  const { freeCashFlow, growthRate, discountRate, terminalGrowth, years } = params;

  // Project future cash flows (mid-year convention: discount at year-0.5)
  const growthPath = params.fadeGrowth
    ? fadedGrowthPath(growthRate, terminalGrowth, years)
    : Array<number>(years).fill(growthRate);
  let fcf = freeCashFlow;
  const projectedCashFlows = growthPath.map((growth, index) => {
    const year = index + 1;
    fcf *= 1 + growth;
    return {
      year,
      growthRate: growth,
      fcf,
      presentValue: fcf / (1 + discountRate) ** (year - 0.5),
    };
  });

  // Terminal value (Gordon Growth Model). The formula values its flows one year
  // before the first of them, and that one arrives mid-year at N + 0.5, so the
  // discount is N - 0.5 years. An exit multiple prices a sale at the end of year
  // N and would use N.
  const terminalValue = (fcf * (1 + terminalGrowth)) / (discountRate - terminalGrowth);
  const terminalPresentValue = terminalValue / (1 + discountRate) ** (years - 0.5);

  const sumPVs = projectedCashFlows.reduce((s, cf) => s + cf.presentValue, 0);
  const enterpriseValue = sumPVs + terminalPresentValue;
  const intrinsicValue = (enterpriseValue - params.netDebt) / params.sharesOutstanding;
  return {
    projectedCashFlows,
    terminalValue,
    terminalPresentValue,
    enterpriseValue,
    intrinsicValue,
  };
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
        "Annual FCF growth rate as decimal (e.g. 0.10 for 10%), held constant for every projected year. Pass it only when the user gives a rate or asks to test one. If omitted, growth starts at the compound annual rate over the reported annual statements, held between 2% and 15% (or a flagged 10% default when there is no usable history), and moves evenly to terminal_growth by the last projected year.",
    }),
  ),
  discount_rate: Type.Optional(
    Type.Number({ description: "Discount rate / WACC as decimal (default: 0.10 for 10%)" }),
  ),
  terminal_growth: Type.Optional(
    Type.Number({ description: "Terminal growth rate as decimal (default: 0.03 for 3%)" }),
  ),
  projection_years: Type.Optional(
    Type.Integer({ minimum: 1, description: "Years to project forward (default: 5)" }),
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

    if (quoteResult.status === "unavailable") {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}. Missing: stock quote (${quoteResult.reason}). Both financials and current price are required.`,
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

    financials = [...financials].sort((a, b) => b.fiscalDate.localeCompare(a.fiscalDate));

    // Every statement-derived value stays in the statements' reporting currency.
    const statementCurrency = financials[0]?.currency ?? null;
    const unit = currencyPrefix(statementCurrency);
    const latest = financials[0];
    if (latest?.freeCashFlow == null) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}: free cash flow is unavailable in the latest ${financialsSource} statement${latest ? ` (${latest.fiscalDate})` : ""}. DCF output requires a reported free cash flow, or operating cash flow and capital expenditure.`,
          },
        ],
        details: null,
      };
    }
    const cashFlow = dcfCashFlow(latest);
    const latestFCF = cashFlow.freeCashFlow;
    if (latestFCF <= 0) {
      return {
        content: [
          {
            type: "text",
            text: `${symbol} has negative or zero free cash flow (${unit}${Math.round(latestFCF).toLocaleString()}; ${cashFlow.note}). DCF is not meaningful for companies without positive FCF.`,
          },
        ],
        details: null,
      };
    }

    const history = growthStatements(financials);
    const growth: GrowthBasis =
      args.growth_rate === undefined
        ? estimateFcfGrowth(history.statements)
        : {
            rate: args.growth_rate,
            source: "supplied",
            note: "the growth_rate given in the request, not estimated from history",
            warnings: [],
          };
    const growthRate = growth.rate;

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
    const statementShares = Math.max(financials[0]?.sharesOutstanding ?? 0, 0);
    let marketCap = quote.marketCap > 0 ? quote.marketCap : 0;
    // Yahoo gives a preferred share no market cap, so the unit check below cannot
    // catch the common share count being used to value it.
    if (marketCap <= 0 && YAHOO_PREFERRED_SYMBOL.test(symbol)) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ DCF valuation unavailable for ${symbol}: it looks like a preferred share, which is paid a fixed dividend and has no claim on the equity value a DCF estimates per common share.`,
          },
        ],
        details: null,
      };
    }
    if (statementShares <= 0 && marketCap <= 0) {
      const overviewResult = await optionalAlphaVantage(alphaVantageApiKey, (apiKey) =>
        getOverview(symbol, apiKey),
      );
      if (overviewResult.status === "ok") marketCap = overviewResult.data.marketCap ?? 0;
    }
    const shares = sharesInQuotedUnit(statementShares, marketCap, quote.price);
    if (!shares) {
      return {
        content: [
          {
            type: "text",
            text: `⚠ Cannot compute a per-share DCF for ${symbol}: shares outstanding are unavailable from financial statements and cannot be derived because market capitalization is unavailable from the overview and quote providers. Per-share intrinsic value requires a real share count.`,
          },
        ],
        details: null,
      };
    }
    // Signed on purpose: net cash (negative net debt) adds to equity value.
    // Omit the adjustment if debt/cash fields are missing; assets minus
    // liabilities is book equity, not a net-cash proxy.
    const computedNetDebt = cashFlow.netDebt;
    const netDebt = computedNetDebt ?? 0;

    const result = computeDCF({
      freeCashFlow: latestFCF,
      growthRate,
      fadeGrowth: growth.source !== "supplied",
      discountRate,
      terminalGrowth,
      years,
      netDebt,
      sharesOutstanding: shares.count,
    });
    result.warnings.unshift(...shares.warnings, ...cashFlow.warnings, ...growth.warnings);
    // Only Yahoo's rows show interest booked outside operating cash flow.
    if (cashFlow.addsInterest && financialsSource !== "Yahoo Finance") {
      result.warnings.push(
        `${financialsSource} does not say whether interest was paid out of operating cash flow. US filers must report it there, but some foreign filers do not, and adding it back would then make the value too high.`,
      );
    }
    if (computedNetDebt == null) {
      result.warnings.push(
        "Net debt adjustment omitted because total debt and cash equivalents were unavailable.",
      );
    }

    const growthNote =
      growth.source === "history" && history.beforeInterest
        ? `${growth.note}; both figures are before interest`
        : growth.note;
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
            comparison.status === "no_equity_value"
              ? `⚠ Net debt exceeds the enterprise value under these assumptions, so the DCF leaves no equity value to compare with the price. This is a sign of high leverage or unsuitable assumptions, not a price target.`
              : `⚠ Currency mismatch: the ${financialsSource} ${comparison.reason}${comparison.code.startsWith("unknown_") ? "" : ` (${comparison.code})`}. Intrinsic value is not compared with the current price, so no margin of safety, upside, or over/undervalued verdict follows from these numbers. Do not convert these values with an exchange rate from any other source, including web search or memory, and give no converted intrinsic value, price target, or rating based on this DCF. Tell the user the DCF could not be compared with the price.`,
          ]),
      ``,
      `**Assumptions**`,
      `Financial statements source: ${financialsSource}`,
      `Free Cash Flow: ${unit}${(latestFCF / 1e9).toFixed(2)}B (${cashFlow.note})`,
      ...(computedNetDebt == null
        ? []
        : [
            `Net Debt: ${unit}${(computedNetDebt / 1e9).toFixed(2)}B (total debt minus cash and equivalents${cashFlow.countsInvestments ? " and short-term investments; long-term investments are not counted" : "; short-term investments are not counted as cash"})`,
          ]),
      `Shares: ${formatShares(shares.count)} (${shares.basis === "statement" ? "from the financial statements" : "market capitalization ÷ price"})`,
      `Growth Rate: ${describeGrowth(result.assumptions, growth.source === "supplied")}`,
      `Growth basis: ${growthNote}`,
      `Discount Rate (WACC): ${(discountRate * 100).toFixed(1)}%`,
      `Terminal Growth: ${(terminalGrowth * 100).toFixed(1)}%`,
      `Projection: ${years} years`,
      ``,
      `**Projected Cash Flows**`,
      ...result.projectedCashFlows.map(
        (cf) =>
          `  Year ${cf.year} (growth ${percent(cf.growthRate)}): FCF ${unit}${(cf.fcf / 1e9).toFixed(2)}B → PV ${unit}${(cf.presentValue / 1e9).toFixed(2)}B`,
      ),
      `  Terminal Value: ${unit}${(result.terminalValue / 1e9).toFixed(2)}B → PV ${unit}${(result.terminalPresentValue / 1e9).toFixed(2)}B`,
      `  Enterprise Value: ${unit}${(result.enterpriseValue / 1e9).toFixed(2)}B`,
      ``,
      `**Sensitivity Table** (Intrinsic Value at different ${growth.source === "supplied" ? "Growth/Discount rates; growth is held constant in every row" : "year-1 Growth/Discount rates; growth moves to terminal growth in every row, as above"})`,
      ...formatSensitivityTable(result.sensitivityTable, unit),
      ...(result.warnings.length > 0
        ? ["", "**Warnings**", ...result.warnings.map((warning) => `- ${warning}`)]
        : []),
    ];

    return {
      content: [{ type: "text", text: lines.join("\n") }],
      details: {
        ...result,
        growthBasis: { source: growth.source, note: growthNote },
        fcfBasis: { basis: cashFlow.basis, note: cashFlow.note },
        sharesOutstanding: shares.count,
        sharesBasis: shares.basis,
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

/** Yahoo writes a preferred series as -P plus its letter, such as BAC-PL. */
const YAHOO_PREFERRED_SYMBOL = /-P[A-Z]?$/;

/** Past this ratio the two counts are in different units, not merely from different dates. */
const SHARE_UNIT_MISMATCH = 1.5;

interface ShareCount {
  count: number;
  basis: "statement" | "market_cap";
  warnings: string[];
}

/**
 * The number of shares in the unit the quote prices. Statements can count
 * another unit: ordinary shares for an ADR, or class A shares for BRK-B. Market
 * cap over price is always in the quoted unit, but is a rougher count, so it
 * takes over only when the two are too far apart to be the same unit.
 */
function sharesInQuotedUnit(
  statementShares: number,
  marketCap: number,
  price: number,
): ShareCount | null {
  const quotedShares = marketCap > 0 ? marketCap / price : 0;
  if (statementShares <= 0) {
    return quotedShares > 0 ? { count: quotedShares, basis: "market_cap", warnings: [] } : null;
  }
  if (quotedShares <= 0) {
    return {
      count: statementShares,
      basis: "statement",
      warnings: [
        "The share count comes from the financial statements and could not be checked against a market capitalization. For an ADR or a share class it may be in a different unit from the quoted share, which would make the per-share value wrong.",
      ],
    };
  }
  const ratio = statementShares / quotedShares;
  if (ratio <= SHARE_UNIT_MISMATCH && ratio >= 1 / SHARE_UNIT_MISMATCH) {
    return { count: statementShares, basis: "statement", warnings: [] };
  }
  return {
    count: quotedShares,
    basis: "market_cap",
    warnings: [
      `The financial statements count ${formatShares(statementShares)} shares, but market capitalization and price imply ${formatShares(quotedShares)} quoted shares. The statements probably count another unit (an ADR's ordinary shares or another share class), so the per-share value uses the quoted-share count.`,
    ],
  };
}

function formatShares(count: number): string {
  return count >= 1e9 ? `${(count / 1e9).toFixed(2)}B` : `${(count / 1e6).toFixed(2)}M`;
}

type OkFx = Extract<FxResult, { status: "ok" }>;
type PriceComparison =
  | { status: "ok"; value: number; fx: OkFx | null; marginOfSafety: number; upside: number }
  | { status: "no_equity_value" }
  | { status: "refused"; reason: string; code: string };

/** Compares intrinsic value with the price in the quote's currency, converting only at a fetched FX rate. */
async function priceComparison(
  intrinsicValue: number,
  statementCurrency: string | null,
  price: number,
  priceCurrency: string | null,
): Promise<PriceComparison> {
  const compare = (value: number, fx: OkFx | null): PriceComparison =>
    value <= 0
      ? { status: "no_equity_value" }
      : {
          status: "ok",
          value,
          fx,
          marginOfSafety: (value - price) / value,
          upside: (value - price) / price,
        };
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

/** The growth path in words, so a year-1 rate is never read as the rate for every year. */
function describeGrowth(assumptions: DCFResult["assumptions"], constant: boolean): string {
  const { growthRate, terminalGrowth, years } = assumptions;
  const then = `then ${percent(terminalGrowth)} terminal growth`;
  if (constant)
    return `${percent(growthRate)} in every projected year (constant, not faded), ${then}`;
  if (years === 1) return `${percent(growthRate)} in the single projected year, ${then}`;
  const direction = growthRate > terminalGrowth ? "falling" : "rising";
  return `from ${percent(growthRate)} in year 1, ${direction} evenly to the ${percent(terminalGrowth)} terminal growth rate in year ${years}`;
}

function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function describeFx(fx: OkFx): string {
  const symbols = fx.legs.map((leg) => leg.requestedSymbol).join(" and ");
  const when =
    fx.observedAt === null
      ? ""
      : `, ${fx.lastSession ? "last close" : "observed"} ${new Date(fx.observedAt).toISOString()}`;
  return `1 ${fx.source} = ${fx.rate.toFixed(4)} ${fx.target} from Yahoo Finance ${symbols}${when}`;
}

function formatSensitivityTable(table: DCFResult["sensitivityTable"], unit: string): string[] {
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

  const values = table.map((entry) => entry.intrinsicValue);
  const [low, high] = [Math.min(...values), Math.max(...values)].map(
    (value) => `${unit}${value.toFixed(0)}`,
  );
  return [header, ...rows, `  Range across the table: ${low} to ${high}`];
}
