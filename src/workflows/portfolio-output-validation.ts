import { type PortfolioUniverse, portfolioUniverse } from "../routing/portfolio-universe.js";
import type { StockBondSplit } from "../routing/types.js";
import type { EvidenceRecord, ToolEvidenceOutcome } from "../runtime/evidence.js";
import type { PromptOutputValidation, PromptValidationContext } from "../runtime/prompt-step.js";
import type { RiskStats } from "../runtime/tool-evidence-utils.js";
import type { AssetMix } from "../types/market.js";

export interface PortfolioOutputConstraints {
  positionCount: number;
  maxSinglePositionPct: number;
  stockBondSplit?: StockBondSplit;
}

/** Points either side of a requested stock or bond share that a draft may land within. */
const STOCK_BOND_SPLIT_TOLERANCE_PCT = 5;

export function formatStockBondSplit(split: StockBondSplit): string {
  return `${formatNumber(split.stocks)}% stocks / ${formatNumber(split.bonds)}% bonds`;
}

/** The split as the constraint the steps and the validator hold a draft to. */
export function stockBondSplitConstraint(split: StockBondSplit): string {
  return `a ${formatStockBondSplit(split)} split within ${STOCK_BOND_SPLIT_TOLERANCE_PCT} points`;
}

interface AllocationRow {
  /** The symbol cell as written. */
  symbol: string;
  /** Lowercase identity: every name the run fetched for one asset shares it. */
  holding: string;
  percent: number;
  /** The row's cells under the table's price and share-count columns. */
  priceCells: string[];
  /** Zero-based line of the row in the answer. */
  line: number;
}

/**
 * A row naming an asset the run fetched (per the context's captured tool
 * evidence) counts under any name the tools used for it: ticker, provider id,
 * or provider symbol. Other rows count only when ticker-shaped. A row may show
 * a price or share count only for a holding a price tool returned data for.
 */
export function validatePortfolioOutput(
  rawText: string,
  constraints: PortfolioOutputConstraints,
  context?: PromptValidationContext,
): string[] {
  const evidence = [...(context?.priorEvidence ?? []), ...(context?.currentEvidence ?? [])];
  const assetNames = fetchedAssetNames(evidence);
  const rows = extractAllocationRows(rawText, assetNames);
  const errors: string[] = [];

  if (rows.length !== constraints.positionCount) {
    errors.push(
      `allocation table has ${rows.length} positions; expected exactly ${constraints.positionCount}`,
    );
  }

  const compositeSymbols = rows.filter((row) => row.symbol.includes("/"));
  if (compositeSymbols.length > 0) {
    errors.push(
      `allocation rows must contain one holding each; composite symbols: ${compositeSymbols
        .map((row) => row.symbol)
        .join(", ")}`,
    );
  }

  const symbolsByHolding = new Map<string, string[]>();
  for (const row of rows) {
    symbolsByHolding.set(row.holding, [...(symbolsByHolding.get(row.holding) ?? []), row.symbol]);
  }
  const duplicateSymbols = [...symbolsByHolding.values()]
    .filter((symbols) => symbols.length > 1)
    .map((symbols) => [...new Set(symbols)].join(" and "));
  if (duplicateSymbols.length > 0) {
    errors.push(`duplicate allocation symbols: ${duplicateSymbols.join(", ")}`);
  }

  const overCap = rows.filter((row) => row.percent > constraints.maxSinglePositionPct + 0.001);
  if (overCap.length > 0) {
    errors.push(
      `positions above the ${formatNumber(constraints.maxSinglePositionPct)}% cap: ${overCap
        .map((row) => `${row.symbol} ${formatNumber(row.percent)}%`)
        .join(", ")}`,
    );
  }

  const total = rows.reduce((sum, row) => sum + row.percent, 0);
  if (Math.abs(total - 100) > 0.05) {
    errors.push(`allocation percentages sum to ${formatNumber(total)}%; expected 100%`);
  }

  if (constraints.stockBondSplit) {
    const splitError = stockBondSplitError(
      measureStockBondShares(rows, assetMixes(evidence, assetNames)),
      constraints.stockBondSplit,
    );
    if (splitError) errors.push(splitError);
  }

  const cryptoDisclosure = cryptoRiskDisclosureError(rawText, rows, evidence, assetNames);
  if (cryptoDisclosure) errors.push(cryptoDisclosure);
  errors.push(...unsupportedPortfolioRiskFigures(rawText, rows, evidence, assetNames));

  const priced = pricedHoldings(evidence, assetNames);
  for (const row of rows) {
    if (priced.has(row.holding) || !row.priceCells.some(showsNumber)) continue;
    errors.push(
      `no tool returned a price for ${row.symbol}; show its current price and estimated shares as unavailable instead of a number`,
    );
  }

  return errors;
}

export interface MeasuredAllocationRow {
  symbol: string;
  percent: number;
  /** Absent when no successful tool result reported this holding's asset mix. */
  assetMix?: AssetMix;
}

/** The draft's allocation rows, read the way the validator reads them, with each holding's mix. */
export function measureAllocationRows(
  rawText: string,
  context?: PromptValidationContext,
): MeasuredAllocationRow[] {
  const evidence = [...(context?.priorEvidence ?? []), ...(context?.currentEvidence ?? [])];
  const assetNames = fetchedAssetNames(evidence);
  const mixes = assetMixes(evidence, assetNames);
  return extractAllocationRows(rawText, assetNames).map((row) => {
    const assetMix = mixes.get(row.holding);
    return { symbol: row.symbol, percent: row.percent, ...(assetMix ? { assetMix } : {}) };
  });
}

interface StockBondShares {
  stocks: number;
  bonds: number;
  /** Percent held in rows with no asset-mix evidence; it could be either class. */
  unclassified: number;
  unclassifiedSymbols: string[];
}

/** The draft's stock and bond shares, measured from each holding's asset mix. */
function measureStockBondShares(
  rows: AllocationRow[],
  mixes: Map<string | undefined, AssetMix>,
): StockBondShares {
  const shares: StockBondShares = { stocks: 0, bonds: 0, unclassified: 0, unclassifiedSymbols: [] };
  for (const row of rows) {
    const mix = mixes.get(row.holding);
    if (!mix) {
      shares.unclassified += row.percent;
      shares.unclassifiedSymbols.push(row.symbol);
      continue;
    }
    shares.stocks += (row.percent * mix.stocks) / 100;
    shares.bonds += (row.percent * mix.bonds) / 100;
  }
  return shares;
}

/** "80% stocks", or "60-80% stocks" when unclassified holdings could add to it. */
function formatShare(low: number, unclassified: number): string {
  return unclassified > 0
    ? `${Math.round(low)}-${Math.round(low + unclassified)}%`
    : `${Math.round(low)}%`;
}

function unclassifiedNote({ unclassified, unclassifiedSymbols }: StockBondShares): string {
  return unclassified > 0 ? ` (no asset-class data for ${unclassifiedSymbols.join(", ")})` : "";
}

/**
 * The draft's stock and bond shares against the requested split. A holding
 * with no asset-mix evidence could be anything, so the draft fails only when
 * no reading of those holdings fits: their points may fill the stock
 * shortfall or the bond shortfall, not both.
 */
function stockBondSplitError(shares: StockBondShares, split: StockBondSplit): string | undefined {
  const { stocks, bonds, unclassified } = shares;
  const tolerance = STOCK_BOND_SPLIT_TOLERANCE_PCT;
  const shortfall =
    Math.max(0, split.stocks - tolerance - stocks) + Math.max(0, split.bonds - tolerance - bonds);
  if (
    stocks <= split.stocks + tolerance + 0.001 &&
    bonds <= split.bonds + tolerance + 0.001 &&
    shortfall <= unclassified + 0.001
  ) {
    return undefined;
  }
  return `stock/bond split is ${formatShare(stocks, unclassified)} stocks / ${formatShare(bonds, unclassified)} bonds${unclassifiedNote(shares)}; requested ${formatStockBondSplit(split)} within ${STOCK_BOND_SPLIT_TOLERANCE_PCT} points`;
}

/** Each fetched holding's asset mix, as a successful tool result reported it. */
function assetMixes(
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): Map<string | undefined, AssetMix> {
  const mixes = new Map<string | undefined, AssetMix>();
  for (const { value } of evidence) {
    if (!isPlainRecord(value) || value.outcome !== "ok" || !value.assetMix) continue;
    for (const name of calledAssetNames(value.args)) {
      mixes.set(assetNames.get(name), value.assetMix as AssetMix);
    }
  }
  return mixes;
}

/**
 * Whether `positionCount` positions capped at `cap` percent can hold
 * the split within tolerance when each position is all stocks or all bonds.
 */
function stockBondSplitFits(split: StockBondSplit, positionCount: number, cap: number): boolean {
  for (let stockPositions = 0; stockPositions <= positionCount; stockPositions += 1) {
    const bondPositions = positionCount - stockPositions;
    const lowest = Math.max(
      split.stocks - STOCK_BOND_SPLIT_TOLERANCE_PCT,
      100 - bondPositions * cap,
    );
    const highest = Math.min(split.stocks + STOCK_BOND_SPLIT_TOLERANCE_PCT, stockPositions * cap);
    if (lowest <= highest) return true;
  }
  return false;
}

/**
 * The final-table check for the synthesize step. A split the repaired table
 * still misses is reported as an unmet request instead of failing the run,
 * once that table meets every other constraint: the request may contradict
 * itself or the positions and cap may not hold the split, and a table with a
 * plain notice serves the user better than no answer. The notice states the
 * shares the table holds, so it corrects an answer that still calls the
 * portfolio the requested split.
 */
export function createPortfolioOutputValidation(
  constraints: PortfolioOutputConstraints,
  assetScope: string,
): PromptOutputValidation {
  const { stockBondSplit, ...withoutSplit } = constraints;
  return {
    validate: (rawText, context) => validatePortfolioOutput(rawText, constraints, context),
    repairPrompt: (errors) => buildPortfolioRepairPrompt(errors, constraints, assetScope),
    unmetRequest(context, rawText) {
      // Only a missed split and a missing crypto disclosure become notices;
      // any other error left after the repair fails the run.
      const withoutSplitErrors = validatePortfolioOutput(rawText, withoutSplit, context);
      if (withoutSplitErrors.some((error) => !error.startsWith(CRYPTO_DISCLOSURE_ERROR)))
        return undefined;
      const evidence = [...context.priorEvidence, ...context.currentEvidence];
      const assetNames = fetchedAssetNames(evidence);
      const rows = extractAllocationRows(rawText, assetNames);
      const notices: string[] = [];
      const splitMissed =
        stockBondSplit !== undefined &&
        validatePortfolioOutput(rawText, constraints, context).length > withoutSplitErrors.length;
      if (splitMissed) {
        const { positionCount, maxSinglePositionPct } = constraints;
        const shares = measureStockBondShares(rows, assetMixes(evidence, assetNames));
        // State whether the limits can hold the split, so the notice corrects
        // an answer that wrongly calls the request impossible (or possible).
        const capacity = `${positionCount} positions capped at ${formatNumber(maxSinglePositionPct)}% each`;
        const feasibility = stockBondSplitFits(stockBondSplit, positionCount, maxSinglePositionPct)
          ? `, although ${capacity} can hold it.`
          : `. ${capacity} cannot hold it when each position is all stocks or all bonds.`;
        notices.push(
          `The requested ${formatStockBondSplit(stockBondSplit)} split was not met${feasibility} The allocation table holds about ${formatShare(shares.stocks, shares.unclassified)} stocks and ${formatShare(shares.bonds, shares.unclassified)} bonds${unclassifiedNote(shares)}, whatever the answer above says about the split. Check the stock and bond shares before investing.`,
        );
      }
      const cryptoNotice = cryptoRiskNotice(rawText, rows, evidence, assetNames);
      if (cryptoNotice) notices.push(cryptoNotice);
      return notices.length > 0 ? notices.join(" ") : undefined;
    },
  };
}

export function buildPortfolioRepairPrompt(
  errors: string[],
  constraints: PortfolioOutputConstraints,
  assetScope: string,
): string {
  const split = constraints.stockBondSplit
    ? `, ${stockBondSplitConstraint(constraints.stockBondSplit)}`
    : "";
  const unreachableSplit = constraints.stockBondSplit
    ? " If the positions cannot reach that split, say so and state the stock and bond shares the table does hold instead of describing it as the requested split."
    : "";
  return `Your final portfolio table failed deterministic validation:
${errors.map((error) => `- ${error}`).join("\n")}

Revise the final portfolio draft now. Return a complete replacement allocation table with exactly ${constraints.positionCount} positions from the hard asset scope "${assetScope}", no position above ${formatNumber(constraints.maxSinglePositionPct)}%${split}, and percentages that arithmetically sum to 100%. Recalculate dollar amounts and estimated shares from the corrected percentages.${riskRepairGuidance(errors)} Do not claim validation passed until the displayed table satisfies every check.${unreachableSplit} Do not make new tool calls.`;
}

function riskRepairGuidance(errors: string[]): string {
  const disclosure = errors.some((error) => error.startsWith(CRYPTO_DISCLOSURE_ERROR))
    ? " Add the crypto risk disclosure in one sentence above the allocation table, with the facts the check names."
    : "";
  const figure = errors.some((error) => error.startsWith(PORTFOLIO_RISK_FIGURE_ERROR))
    ? " Remove any portfolio-level volatility or drawdown figure that no risk tool returned; cite the per-holding figures the risk tools returned instead."
    : "";
  return `${disclosure}${figure}`;
}

const CRYPTO_TOOLS = new Set(["get_crypto_price", "get_crypto_history"]);
const CRYPTO_DISCLOSURE_ERROR = "crypto risk disclosure missing above the allocation table";
const PORTFOLIO_RISK_FIGURE_ERROR = "portfolio-level risk figure";
/** How far a stated percent may sit from a tool's figure and still cite it (rounding). */
const FIGURE_TOLERANCE_PCT = 0.6;

/** Each holding's risk figures, as successful risk tool results reported them. */
function riskStatsByHolding(
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): Map<string | undefined, RiskStats> {
  const stats = new Map<string | undefined, RiskStats>();
  for (const { value } of evidence) {
    const recorded = capturedRiskStats(value);
    if (!recorded) continue;
    for (const name of calledAssetNames((value as Record<string, unknown>).args)) {
      const holding = assetNames.get(name) ?? name;
      stats.set(holding, { ...stats.get(holding), ...recorded });
    }
  }
  return stats;
}

/** The risk figures evidence capture stored for a successful risk tool call. */
function capturedRiskStats(value: unknown): RiskStats | undefined {
  return isPlainRecord(value) && value.outcome === "ok" && isPlainRecord(value.riskStats)
    ? (value.riskStats as unknown as RiskStats)
    : undefined;
}

type RiskKind = "volatility" | "drawdown" | "value_at_risk";

/** A risk tool's figures of one kind; a return is never a risk figure. */
function riskFigures(stats: RiskStats, kinds: readonly RiskKind[]): number[] {
  const byKind: Record<RiskKind, number | undefined> = {
    volatility: stats.volatilityPct,
    drawdown: stats.maxDrawdownPct,
    value_at_risk: stats.var95Pct,
  };
  return kinds
    .map((kind) => byKind[kind])
    .filter((figure): figure is number => figure !== undefined)
    .map(Math.abs);
}

/** Percent numbers written in `text`, as positive values. */
function statedPercents(text: string): number[] {
  return [...text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)].map((match) => Number(match[1]));
}

function near(a: number, b: number, tolerance = FIGURE_TOLERANCE_PCT): boolean {
  return Math.abs(a - b) <= tolerance;
}

const CRYPTO_TERM = /\b(?:crypto\w*|bitcoin|coins?|tokens?|digital assets?)\b/i;
const DOWNSIDE_TERM =
  /\b(?:drawdowns?|volatil\w*|fell|falls?|fall|declin\w*|drops?|dropped|peak[- ]to[- ]trough|los[es]|loss\w*)\b/i;

/**
 * A table that holds cryptocurrency needs a prominent disclosure: one
 * paragraph above the allocation table naming crypto (or the table's own
 * coins), the crypto share of the portfolio and the coins' downside, citing a
 * drawdown or volatility figure a tool returned for a coin when one did. The check reads the table and the captured evidence,
 * so the error names the exact facts the repair must state.
 */
function cryptoRiskDisclosureError(
  rawText: string,
  rows: AllocationRow[],
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): string | undefined {
  const missing = missingCryptoDisclosure(rawText, rows, evidence, assetNames);
  if (!missing) return undefined;
  const downside =
    missing.facts.length > 0
      ? `its downside from the fetched data (${missing.facts.join("; ")})`
      : "that its drawdown and volatility could not be measured from the fetched data";
  return `${CRYPTO_DISCLOSURE_ERROR}: state in one paragraph before the table that cryptocurrency is ${formatNumber(missing.share)}% of the portfolio and ${downside}`;
}

/**
 * The fixed notice for a crypto disclosure the repaired answer still omits,
 * built from the same facts the check names, so the run can complete with
 * the risk stated.
 */
function cryptoRiskNotice(
  rawText: string,
  rows: AllocationRow[],
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): string | undefined {
  const missing = missingCryptoDisclosure(rawText, rows, evidence, assetNames);
  if (!missing) return undefined;
  const downside =
    missing.facts.length > 0
      ? `In the fetched data, ${missing.facts.join("; ")}.`
      : "Its drawdown and volatility could not be measured from the fetched data.";
  return `Crypto risk: cryptocurrency is ${formatNumber(missing.share)}% of this portfolio. ${downside} The answer above does not state this risk; weigh it before investing.`;
}

/** The crypto share and coin downside facts, when the table holds coins and no paragraph above it discloses them. */
function missingCryptoDisclosure(
  rawText: string,
  rows: AllocationRow[],
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): { share: number; facts: string[] } | undefined {
  const coinHoldings = new Set<string | undefined>();
  for (const { value } of evidence) {
    if (!isPlainRecord(value) || !CRYPTO_TOOLS.has(String(value.tool))) continue;
    // fetchedAssetNames holds every name a crypto tool was called with.
    for (const name of calledAssetNames(value.args)) coinHoldings.add(assetNames.get(name));
  }
  const coinRows = rows.filter((row) => coinHoldings.has(row.holding));
  if (coinRows.length === 0) return undefined;

  const share = Math.round(coinRows.reduce((sum, row) => sum + row.percent, 0) * 100) / 100;
  const stats = riskStatsByHolding(evidence, assetNames);
  const coinStats = coinRows.flatMap((row) => {
    const rowStats = stats.get(row.holding);
    return rowStats ? [{ row, stats: rowStats }] : [];
  });
  const coinFigures = coinStats.flatMap(({ stats: rowStats }) =>
    riskFigures(rowStats, ["volatility", "drawdown"]),
  );
  // The portfolio's own coins, by every name the table and the tools used.
  const coinNames = [...assetNames]
    .filter(([, holding]) => coinRows.some((row) => row.holding === holding))
    .map(([name]) => name)
    .concat(coinRows.map((row) => row.symbol.toLowerCase()));
  const namesCrypto = (text: string) =>
    CRYPTO_TERM.test(text) || coinNames.some((name) => namesWord(text, name));

  const tableStart = Math.min(...rows.map((row) => row.line));
  const disclosed = rawText
    .split("\n")
    .slice(0, tableStart)
    .join("\n")
    .split(/\n\s*\n/)
    .some((paragraph) => {
      if (!namesCrypto(paragraph) || !DOWNSIDE_TERM.test(paragraph)) return false;
      const percents = statedPercents(paragraph);
      if (!percents.some((percent) => near(percent, share, 0.5))) return false;
      return (
        coinFigures.length === 0 ||
        percents.some((percent) => coinFigures.some((figure) => near(percent, figure)))
      );
    });
  if (disclosed) return undefined;
  return {
    share,
    facts: coinStats.map(({ row, stats: rowStats }) => coinRiskFact(row.symbol, rowStats)),
  };
}

function coinRiskFact(symbol: string, stats: RiskStats): string {
  const window =
    stats.drawdownPeakDate && stats.drawdownTroughDate
      ? ` from its high on ${stats.drawdownPeakDate} to ${stats.drawdownTroughDate}`
      : " at its worst";
  const parts = [`${symbol} fell ${formatNumber(stats.maxDrawdownPct)}%${window}`];
  if (stats.volatilityPct !== undefined) {
    parts.push(`${symbol} annualized volatility ${formatNumber(stats.volatilityPct)}%`);
  }
  return parts.join(", ");
}

/** Risk terms and the kind of tool figure each one names. */
const RISK_TERMS: ReadonlyArray<[RegExp, RiskKind]> = [
  [/\b(?:volatility|standard deviation|std\.?\s*dev\w*)\b/gi, "volatility"],
  [/\bdrawdowns?\b/gi, "drawdown"],
  [/\bvalue at risk\b/gi, "value_at_risk"],
  [/\bVaR\b/g, "value_at_risk"],
];
const PORTFOLIO_WIDE = /\b(?:portfolio|overall|blended|weighted|combined|aggregate)\b/i;
const THRESHOLD_LEAD =
  /(?:\b(?:exceeds?|exceeding|above|below|beyond|more than|less than|over|under|if|limit|cap|threshold|trigger)\b|[<>])[^%]{0,20}$/i;

/** Words after a percent that make it an allocation: "20% ETH position", "40% of the portfolio", "30% in bonds". */
const ALLOCATION_TAIL =
  /^%\s+(?:(?:in|into|to)\b|(?:of\s+)?(?:(?:the|this|a|an|each)\s+)?(?:[\w.-]+\s+){0,2}?(?:positions?|allocations?|weights?|sleeves?|stakes?|shares?|slots?|holdings?|portfolio)\b)/i;

/**
 * The kind of risk the percent at `index` states: the nearest risk term up to
 * 40 characters before it or 25 after it, or undefined when none is near.
 */
function riskKindAt(line: string, index: number, length: number): RiskKind | undefined {
  let nearest: { distance: number; kind: RiskKind } | undefined;
  for (const [term, kind] of RISK_TERMS) {
    for (const match of line.matchAll(term)) {
      const start = match.index;
      const end = start + match[0].length;
      const distance = end <= index ? index - end : start - (index + length);
      const limit = end <= index ? 40 : 25;
      if (distance < 0 || distance > limit) continue;
      if (!nearest || distance < nearest.distance) nearest = { distance, kind };
    }
  }
  return nearest?.kind;
}

/**
 * Volatility, drawdown or value-at-risk figures that are not a named
 * holding's own. No tool returns a portfolio-level figure, so a risk figure on
 * a line naming no holding, or one stated for the portfolio as a whole, must
 * be the figure of the same kind a risk tool returned for a holding the same
 * line names; otherwise the model made it up. A line naming a holding without
 * a portfolio-wide word is that holding's figure. Allocation table rows,
 * thresholds ("if the drawdown exceeds 15%") and allocation statements ("the
 * 20% ETH position") are not claims about measured risk.
 */
function unsupportedPortfolioRiskFigures(
  rawText: string,
  rows: AllocationRow[],
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): string[] {
  const statsByHolding = riskStatsByHolding(evidence, assetNames);
  const allocations = rows.map((row) => row.percent);
  const rowLines = new Set(rows.map((row) => row.line));
  const names = new Map<string, string>(assetNames);
  for (const row of rows) names.set(row.symbol.toLowerCase(), row.holding);
  const errors: string[] = [];
  rawText.split("\n").forEach((line, lineIndex) => {
    if (rowLines.has(lineIndex)) return;
    const trimmed = line.trim();
    const namedHoldings = new Set(
      [...names].filter(([name]) => namesWord(trimmed, name)).map(([, holding]) => holding),
    );
    if (namedHoldings.size > 0 && !PORTFOLIO_WIDE.test(trimmed)) return;
    for (const match of trimmed.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)) {
      const index = match.index;
      const kind = riskKindAt(trimmed, index, match[0].length);
      if (!kind) continue;
      if (THRESHOLD_LEAD.test(trimmed.slice(Math.max(0, index - 40), index))) continue;
      const figure = Number(match[1]);
      const tail = trimmed.slice(index + match[1].length).trimStart();
      if (ALLOCATION_TAIL.test(tail) && allocations.some((share) => near(share, figure, 0.01)))
        continue;
      const namedFigures = [...namedHoldings].flatMap((holding) => {
        const stats = statsByHolding.get(holding);
        return stats ? riskFigures(stats, [kind]) : [];
      });
      if (namedFigures.some((toolFigure) => near(toolFigure, figure))) continue;
      errors.push(
        `${PORTFOLIO_RISK_FIGURE_ERROR} ${formatNumber(figure)}% matches no ${kind.replace(/_/g, " ")} a risk tool returned for a holding named on that line ("${trimmed}"); remove it, or state the per-holding volatility and drawdown the risk tools returned`,
      );
    }
  });
  return errors;
}

/** Whether `line` contains `word` with no letter or digit on either side. */
function namesWord(line: string, word: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(word)}(?:$|[^a-z0-9])`, "i").test(line);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type PortfolioEvidenceStep = "fetch_candidates" | "risk_review";

export interface PortfolioEvidenceValidationOptions {
  step: PortfolioEvidenceStep;
  assetScope: string;
}

const PRICING_EVIDENCE_TOOLS = new Set([
  "get_stock_quote",
  "get_stock_history",
  "get_crypto_price",
  "get_crypto_history",
  "get_price_comparison",
]);

type RiskAssetClass = "stock" | "crypto";

interface AssetClassRiskRule {
  /** How errors and disclosures name this class's holdings. */
  positions: string;
  /** Tools whose call, in any step, shows the run holds this class. */
  fetchTools: ReadonlySet<string>;
  /** Tools whose successful risk_review result is this class's risk evidence. */
  riskTools: ReadonlySet<string>;
  /** What a provider outage leaves unchecked for these holdings. */
  unchecked: string;
}

const ASSET_CLASS_RISK: Record<RiskAssetClass, AssetClassRiskRule> = {
  stock: {
    positions: "stock positions",
    fetchTools: new Set([
      "get_stock_quote",
      "get_stock_history",
      "get_company_overview",
      "analyze_risk",
      "analyze_correlation",
    ]),
    riskTools: new Set(["analyze_risk", "analyze_correlation"]),
    unchecked: "volatility, drawdown, and correlation",
  },
  crypto: {
    positions: "cryptocurrency positions",
    fetchTools: new Set(["get_crypto_price", "get_crypto_history"]),
    // analyze_risk annualizes with 252 trading days, which misstates 24/7
    // crypto series, so coin risk must rest on crypto history.
    riskTools: new Set(["get_crypto_history"]),
    unchecked: "volatility and drawdown",
  },
};

/** The asset classes whose holdings risk_review must back with risk evidence. */
const RISK_EVIDENCE_CLASSES: Record<PortfolioUniverse, readonly RiskAssetClass[]> = {
  stocks_only: ["stock"],
  stocks_and_etfs: ["stock"],
  fund_building_blocks: ["stock"],
  open: ["stock"],
  stocks_and_crypto: ["stock", "crypto"],
  etfs_and_crypto: ["stock", "crypto"],
  crypto_only: ["crypto"],
};

const PRICE_EVIDENCE_ERROR =
  "fetch_candidates produced no usable market price evidence from completed tool calls";
const RISK_EVIDENCE_ERROR =
  "risk_review produced no usable risk or correlation evidence from completed tool calls";

/**
 * Build an absent-evidence guard for one portfolio workflow step.
 *
 * The guard reads only the runtime's captured tool evidence — never the model's
 * prose — so a plausible draft written without completed tool calls cannot
 * advance. A failed guard consumes the coordinator's single repair budget with
 * a corrective tool-fetch prompt; if the retry still carries no usable
 * evidence the step fails and the run fails closed. The one exception is a
 * risk-provider outage: when each asset class still lacking risk evidence had
 * its risk tools return unavailable, the step completes with a disclosed
 * evidence gap for those classes instead.
 */
export function createPortfolioEvidenceValidation(
  options: PortfolioEvidenceValidationOptions,
): PromptOutputValidation {
  const repairPrompt = (errors: string[]) => buildPortfolioEvidenceRepairPrompt(errors, options);

  if (options.step === "fetch_candidates") {
    // Without prices there is no draft to disclose a gap on.
    return {
      validate(_rawText: string, context?: PromptValidationContext): string[] {
        // Pricing gathered in any completed step still prices the candidates.
        const evidence = [...(context?.currentEvidence ?? []), ...(context?.priorEvidence ?? [])];
        return toolOutcomes(evidence, PRICING_EVIDENCE_TOOLS).includes("ok")
          ? []
          : [PRICE_EVIDENCE_ERROR];
      },
      repairPrompt,
    };
  }

  const classes = riskEvidenceClasses(options.assetScope);
  return {
    validate(_rawText: string, context?: PromptValidationContext): string[] {
      return riskEvidenceReview(classes, context).shortfalls.map(({ assetClass }) =>
        classes.length > 1
          ? `${RISK_EVIDENCE_ERROR} for the ${ASSET_CLASS_RISK[assetClass].positions}`
          : RISK_EVIDENCE_ERROR,
      );
    },
    repairPrompt,
    evidenceGap(context: PromptValidationContext): string | undefined {
      const { required, shortfalls } = riskEvidenceReview(classes, context);
      if (shortfalls.length === 0 || shortfalls.some(({ outage }) => !outage)) return undefined;
      if (shortfalls.length === required.length) return RISK_EVIDENCE_GAP_DISCLOSURE;
      return shortfalls.map(({ assetClass }) => assetClassRiskGap(assetClass)).join(" ");
    },
  };
}

const RISK_EVIDENCE_GAP_DISCLOSURE =
  "Risk check incomplete: risk metrics were unavailable from the data provider, so volatility, drawdown, and correlation were not checked for this portfolio draft. Treat the allocation as unverified and review each position's risk before investing.";

function assetClassRiskGap(assetClass: RiskAssetClass): string {
  const { positions, unchecked } = ASSET_CLASS_RISK[assetClass];
  return `Risk check incomplete for the ${positions}: their risk data was unavailable from the data provider, so their ${unchecked} were not checked for this portfolio draft. Treat those positions as unverified and review their risk before investing.`;
}

function riskEvidenceClasses(assetScope: string): readonly RiskAssetClass[] {
  const universe = portfolioUniverse(assetScope);
  // An unrecognized scope that mentions crypto may still hold coins.
  if (universe !== "crypto_only" && assetScope.toLowerCase().includes("crypto")) {
    return RISK_EVIDENCE_CLASSES.stocks_and_crypto;
  }
  return RISK_EVIDENCE_CLASSES[universe];
}

interface RiskEvidenceReview {
  /** The classes the run holds, or every class of the scope when it fetched none. */
  required: readonly RiskAssetClass[];
  /** Required classes with no successful risk result in this step. */
  shortfalls: { assetClass: RiskAssetClass; outage: boolean }[];
}

/**
 * Check risk evidence per asset class the run holds. risk_review must run its
 * own risk tools: crypto history doubles as pricing and risk evidence, so a
 * fetch_candidates history call must not count as the coins' risk review.
 */
function riskEvidenceReview(
  classes: readonly RiskAssetClass[],
  context?: PromptValidationContext,
): RiskEvidenceReview {
  const current = context?.currentEvidence ?? [];
  const all = [...(context?.priorEvidence ?? []), ...current];
  const held = classes.filter(
    (assetClass) => toolOutcomes(all, ASSET_CLASS_RISK[assetClass].fetchTools).length > 0,
  );
  const required = held.length > 0 ? held : classes;
  const shortfalls = required.flatMap((assetClass) => {
    const outcomes = toolOutcomes(current, ASSET_CLASS_RISK[assetClass].riskTools);
    return outcomes.includes("ok")
      ? []
      : [{ assetClass, outage: outcomes.includes("unavailable") }];
  });
  return { required, shortfalls };
}

/** Outcomes of the captured calls to `tools`, in capture order. */
function toolOutcomes(
  evidence: EvidenceRecord[],
  tools: ReadonlySet<string>,
): ToolEvidenceOutcome[] {
  const outcomes: ToolEvidenceOutcome[] = [];
  for (const record of evidence) {
    const value = isPlainRecord(record.value) ? record.value : undefined;
    const tool = value?.tool;
    if (typeof tool !== "string" || !tools.has(tool)) continue;
    // Error and unavailable tool results carry no market evidence.
    const outcome = value?.outcome;
    if (outcome === "ok" || outcome === "error" || outcome === "unavailable") {
      outcomes.push(outcome);
    }
  }
  return outcomes;
}

function buildPortfolioEvidenceRepairPrompt(
  errors: string[],
  options: PortfolioEvidenceValidationOptions,
): string {
  const scope = `"${options.assetScope}"`;
  const lines = [
    "Your previous response was not backed by captured market evidence:",
    ...errors.map((error) => `- ${error}`),
    "",
  ];
  if (options.step === "fetch_candidates") {
    lines.push(
      `Call get_stock_quote for the stock or ETF candidates now (use get_crypto_price for cryptocurrency candidates), then return the complete revised candidate selection. Base every price only on a successful tool result; if a price is unavailable, say so. Do not invent or fabricate prices, and keep the hard asset scope ${scope}.`,
    );
  } else if (portfolioUniverse(options.assetScope) === "crypto_only") {
    lines.push(
      `Call get_crypto_history with each cryptocurrency position's canonical CoinGecko id now, then return the complete revised risk review. Do not invent or fabricate volatility, drawdown, or correlation numbers, and keep the hard asset scope ${scope}.`,
    );
  } else {
    lines.push(
      `Call analyze_risk for the portfolio positions and analyze_correlation across the eligible positions now (use get_crypto_history for cryptocurrency positions instead of stock-only risk tools), then return the complete revised risk review. Do not invent or fabricate volatility, drawdown, or correlation numbers, and keep the hard asset scope ${scope}.`,
    );
  }
  return lines.join("\n");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lowercase name → holding for each asset the run's market tools fetched:
 * the tickers and provider ids the tools were called with, plus each provider
 * symbol a result reported for its id, so `bitcoin` and `BTC` are one holding.
 */
function fetchedAssetNames(evidence: EvidenceRecord[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { value } of evidence) {
    if (!isPlainRecord(value) || !PRICING_EVIDENCE_TOOLS.has(String(value.tool))) continue;
    for (const name of calledAssetNames(value.args)) {
      if (!names.has(name)) names.set(name, name);
    }
    const asset = isPlainRecord(value.asset) ? value.asset : {};
    if (typeof asset.id === "string" && typeof asset.symbol === "string") {
      const holding = holdingName(asset.id);
      names.set(holding, holding);
      names.set(holdingName(asset.symbol), holding);
    }
  }
  return names;
}

/** Single-asset tools whose successful result carries that asset's price. */
const PRICE_TOOLS = new Set([
  "get_stock_quote",
  "get_stock_history",
  "get_crypto_price",
  "get_crypto_history",
]);

/** Holdings that at least one price tool call returned usable data for. */
function pricedHoldings(
  evidence: EvidenceRecord[],
  assetNames: Map<string, string>,
): Set<string | undefined> {
  const holdings = new Set<string | undefined>();
  for (const { value } of evidence) {
    if (!isPlainRecord(value) || !PRICE_TOOLS.has(String(value.tool))) continue;
    if (value.outcome !== "ok") continue;
    // fetchedAssetNames already holds every name a price tool was called with.
    for (const name of calledAssetNames(value.args)) holdings.add(assetNames.get(name));
  }
  return holdings;
}

/** The `id` and `symbol` a captured call's serialized arguments name. */
function calledAssetNames(args: unknown): string[] {
  try {
    const { id, symbol } = JSON.parse(String(args));
    return [id, symbol]
      .filter((name): name is string => typeof name === "string" && name.length > 0)
      .map(holdingName);
  } catch {
    // Capture truncates long arguments, which then no longer parse.
    return [];
  }
}

/**
 * The answer's allocation rows: a holding followed by a percent. Once a table
 * heads that percent as an allocation, a table heading it as anything else
 * (volatility, drawdown) holds none.
 */
function extractAllocationRows(rawText: string, assetNames: Map<string, string>): AllocationRow[] {
  const rows: Array<AllocationRow & { percentHeader: string | undefined }> = [];
  let previousCells: string[] = [];
  let percentHeader: string | undefined;
  let priceColumns: number[] = [];
  for (const [lineIndex, line] of rawText.split("\n").entries()) {
    const cells = tableCells(line);
    if (cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))) {
      // A markdown separator row: the line above it is this table's header.
      percentHeader = previousCells[1];
      priceColumns = previousCells.flatMap((name, index) =>
        PRICE_COLUMN.test(name) ? [index] : [],
      );
    } else if (cells.length === 0) {
      percentHeader = undefined;
      priceColumns = [];
    }
    previousCells = cells;
    if (cells.length < 2) continue;
    const symbol = cleanSymbolCell(cells[0], assetNames);
    const percentMatch = cleanMarkdown(cells[1]).match(/^(\d{1,3}(?:\.\d+)?)\s*%$/);
    if (!symbol || !percentMatch) continue;
    const holding = assetNames.get(holdingName(symbol)) ?? holdingName(symbol);
    rows.push({
      symbol,
      holding,
      percent: Number(percentMatch[1]),
      priceCells: priceColumns.map((index) => cells[index] ?? ""),
      line: lineIndex,
      percentHeader,
    });
  }
  const headsAllocation = ({ percentHeader }: { percentHeader: string | undefined }) =>
    percentHeader !== undefined && ALLOCATION_COLUMN.test(percentHeader);
  if (!rows.some(headsAllocation)) return rows;
  return rows.filter((row) => row.percentHeader === undefined || headsAllocation(row));
}

/** Header names of a column stating each holding's share of the portfolio. */
const ALLOCATION_COLUMN = /alloc|weight|%\s*of\s*portfolio|portfolio\s*%|^\W*target\W*$/i;

/** Header names of the columns whose values come from an asset's price. */
const PRICE_COLUMN = /price|shares|units|quantity|qty/i;

/** A table line's cells, empty ones kept so each stays under its header. */
function tableCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return [];
  return trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * Whether a cell states a number outside its parenthesized notes. A cell that
 * opens by saying the value is unavailable states none, whatever reason follows.
 */
function showsNumber(cell: string): boolean {
  const text = cleanMarkdown(cell);
  if (/^(?:unavailable|not available|n\/a)\b/i.test(text)) return false;
  return /\d/.test(text.replace(/\([^)]*\)/g, ""));
}

/**
 * One spelling per asset name: lowercase, share classes dashed (`BRK.B` is
 * `brk-b`), and a USD pair named by its base (`BTC-USD` is `btc`).
 */
function holdingName(name: string): string {
  return name.toLowerCase().replace(/\./g, "-").replace(/-usd$/, "");
}

function cleanSymbolCell(value: string, assetNames: Map<string, string>): string | undefined {
  const cleaned = cleanMarkdown(value);
  if (/^(?:symbol|ticker|total)$/i.test(cleaned)) return undefined;
  if (assetNames.has(holdingName(cleaned))) return cleaned;
  if (!/^[A-Z][A-Z0-9.-]{0,9}(?:\s*\/\s*[A-Z][A-Z0-9.-]{0,9})?$/.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

function cleanMarkdown(value: string): string {
  return value.replace(/[*_`]/g, "").trim();
}

function formatNumber(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}
