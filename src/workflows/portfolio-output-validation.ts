import { portfolioUniverse } from "../routing/portfolio-universe.js";
import type { EvidenceRecord, ToolEvidenceOutcome } from "../runtime/evidence.js";
import type { PromptOutputValidation, PromptValidationContext } from "../runtime/prompt-step.js";

export interface PortfolioOutputConstraints {
  positionCount: number;
  maxSinglePositionPct: number;
}

interface AllocationRow {
  /** The symbol cell as written. */
  symbol: string;
  /** Lowercase identity: every name the run fetched for one asset shares it. */
  holding: string;
  percent: number;
  /** The row's cells under the table's price and share-count columns. */
  priceCells: string[];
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

  const priced = pricedHoldings(evidence, assetNames);
  for (const row of rows) {
    if (priced.has(row.holding) || !row.priceCells.some(showsNumber)) continue;
    errors.push(
      `no tool returned a price for ${row.symbol}; show its current price and estimated shares as unavailable instead of a number`,
    );
  }

  return errors;
}

export function buildPortfolioRepairPrompt(
  errors: string[],
  constraints: PortfolioOutputConstraints,
  assetScope: string,
): string {
  return `Your final portfolio table failed deterministic validation:
${errors.map((error) => `- ${error}`).join("\n")}

Revise the final portfolio draft now. Return a complete replacement allocation table with exactly ${constraints.positionCount} positions from the hard asset scope "${assetScope}", no position above ${formatNumber(constraints.maxSinglePositionPct)}%, and percentages that arithmetically sum to 100%. Recalculate dollar amounts and estimated shares from the corrected percentages. Do not claim validation passed until the displayed table satisfies every check. Do not make new tool calls.`;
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

const STOCK_RISK_EVIDENCE_TOOLS = new Set(["analyze_risk", "analyze_correlation"]);
const MIXED_RISK_EVIDENCE_TOOLS = new Set([
  "analyze_risk",
  "analyze_correlation",
  "get_crypto_history",
]);
// analyze_risk annualizes with 252 trading days, which misstates 24/7 crypto
// series, so a crypto-only review must rest on crypto history.
const CRYPTO_RISK_EVIDENCE_TOOLS = new Set(["get_crypto_history"]);

/**
 * Build an absent-evidence guard for one portfolio workflow step.
 *
 * The guard reads only the runtime's captured tool evidence — never the model's
 * prose — so a plausible draft written without completed tool calls cannot
 * advance. A failed guard consumes the coordinator's single repair budget with
 * a corrective tool-fetch prompt; if the retry still carries no usable
 * evidence the step fails and the run fails closed. The one exception is a
 * risk-provider outage: when risk_review attempted risk tools and every result
 * was unavailable, the step completes with a disclosed evidence gap instead.
 */
export function createPortfolioEvidenceValidation(
  options: PortfolioEvidenceValidationOptions,
): PromptOutputValidation {
  const requiredTools =
    options.step === "fetch_candidates"
      ? PRICING_EVIDENCE_TOOLS
      : riskEvidenceTools(options.assetScope);

  return {
    validate(_rawText: string, context?: PromptValidationContext): string[] {
      // Pricing gathered in any completed step still prices the candidates,
      // but risk_review must run its own risk tools: crypto history doubles as
      // pricing and risk evidence, so a fetch_candidates history call must not
      // let the risk step pass without any risk-review tool call.
      const evidence =
        options.step === "fetch_candidates"
          ? [...(context?.currentEvidence ?? []), ...(context?.priorEvidence ?? [])]
          : (context?.currentEvidence ?? []);
      if (toolOutcomes(evidence, requiredTools).includes("ok")) return [];
      return [
        options.step === "fetch_candidates"
          ? "fetch_candidates produced no usable market price evidence from completed tool calls"
          : "risk_review produced no usable risk or correlation evidence from completed tool calls",
      ];
    },
    repairPrompt(errors: string[]): string {
      return buildPortfolioEvidenceRepairPrompt(errors, options);
    },
    evidenceGap(context: PromptValidationContext): string | undefined {
      // Without prices there is no draft to disclose a gap on.
      if (options.step !== "risk_review") return undefined;
      const outcomes = toolOutcomes(context.currentEvidence, requiredTools);
      const providerOutage = outcomes.includes("unavailable") && !outcomes.includes("ok");
      return providerOutage ? RISK_EVIDENCE_GAP_DISCLOSURE : undefined;
    },
  };
}

const RISK_EVIDENCE_GAP_DISCLOSURE =
  "Risk check incomplete: risk metrics were unavailable from the data provider, so volatility, drawdown, and correlation were not checked for this portfolio draft. Treat the allocation as unverified and review each position's risk before investing.";

function riskEvidenceTools(assetScope: string): Set<string> {
  switch (portfolioUniverse(assetScope)) {
    case "crypto_only":
      return CRYPTO_RISK_EVIDENCE_TOOLS;
    case "stocks_and_crypto":
      return MIXED_RISK_EVIDENCE_TOOLS;
    default:
      // An unrecognized scope that mentions crypto may still hold coins.
      return assetScope.toLowerCase().includes("crypto")
        ? MIXED_RISK_EVIDENCE_TOOLS
        : STOCK_RISK_EVIDENCE_TOOLS;
  }
}

/** Outcomes of the captured calls to `tools`, in capture order. */
function toolOutcomes(evidence: EvidenceRecord[], tools: Set<string>): ToolEvidenceOutcome[] {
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
      `Call get_crypto_history with each cryptocurrency position's canonical CoinGecko id, passing the ticker you will show as symbol, now, then return the complete revised risk review. Do not invent or fabricate volatility, drawdown, or correlation numbers, and keep the hard asset scope ${scope}.`,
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

const ASSET_FETCH_TOOLS = new Set([...PRICING_EVIDENCE_TOOLS, ...CRYPTO_RISK_EVIDENCE_TOOLS]);

/**
 * Lowercase name → holding for each asset the run's market tools fetched:
 * the tickers and provider ids the tools were called with, plus each provider
 * symbol a result reported for its id, so `bitcoin` and `BTC` are one holding.
 */
function fetchedAssetNames(evidence: EvidenceRecord[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { value } of evidence) {
    if (!isPlainRecord(value) || !ASSET_FETCH_TOOLS.has(String(value.tool))) continue;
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

function extractAllocationRows(rawText: string, assetNames: Map<string, string>): AllocationRow[] {
  const rows: AllocationRow[] = [];
  let previousCells: string[] = [];
  let priceColumns: number[] = [];
  for (const line of rawText.split("\n")) {
    const cells = tableCells(line);
    if (cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))) {
      // A markdown separator row: the line above it is this table's header.
      priceColumns = previousCells.flatMap((name, index) =>
        PRICE_COLUMN.test(name) ? [index] : [],
      );
    } else if (cells.length === 0) {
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
    });
  }
  return rows;
}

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
