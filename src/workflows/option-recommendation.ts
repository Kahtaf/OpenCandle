import type { EvidenceRecord } from "../runtime/evidence.js";
import type {
  PromptOutputNotice,
  PromptOutputRecord,
  PromptOutputValidation,
  PromptValidationContext,
} from "../runtime/prompt-step.js";
import { quoteSymbolKey } from "../runtime/quote-freshness.js";
import type { OptionChainSummary } from "../runtime/tool-evidence-utils.js";
import { currencyDigits, formatMoney } from "../tools/formatting.js";
import { type MarkdownTable, markdownTables } from "./protective-put-output-validation.js";

/** Session entry holding the contract an options answer recommends. */
export const OPTION_RECOMMENDATION_ENTRY = "opencandle-option-recommendation";

/** Custom message type of the covered-call assignment notice (also its visible label). */
export const ASSIGNMENT_NOTICE_TYPE = "Assignment notice";

const OPTION_CHAIN_TOOL = "get_option_chain";
const RECORD_COLUMNS = "| Role | Underlying | Type | Strike | Expiry |";
const RECORD_HEADERS = ["role", "underlying", "type", "strike", "expiry"];
const NO_CONTRACT = "No contract recommended:";
const NO_CONTRACT_LINE = /^[\s*_>-]*No contract recommended:[*_]*\s*(.*)$/im;
// A listed symbol: capitals, digits and the share-class/index punctuation
// providers use. Words such as "your shares" are not an underlying.
const SYMBOL = /^\^?[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STRIKE = /^\$?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
// One display rounding of a listed strike.
const STRIKE_TOLERANCE = 0.005;
// A column that prices or places a specific contract (a ranked table's strike,
// a cost table's premium per share).
const CONTRACT_COLUMN = /\b(?:strike|premium)\b/;
// The option type each held-position strategy's primary contract must be.
const PRIMARY_TYPE: Readonly<Record<OptionRecommendationStrategy, "put" | "call">> = {
  protective_put: "put",
  covered_call: "call",
};

export type OptionRecommendationStrategy = "protective_put" | "covered_call";

export interface RecommendedOptionContract {
  role: "primary" | "alternative";
  underlying: string;
  type: "put" | "call";
  strike: number;
  expiry: string;
}

/** The structured record of an options answer's recommendation. */
export interface OptionRecommendationRecord {
  strategy: OptionRecommendationStrategy;
  /** The symbol the user holds, from the workflow's resolved slots. */
  ownedSymbol: string;
  /** The one contract recommended first, or null when none is recommended. */
  primary: RecommendedOptionContract | null;
  /** Specific alternative contracts, such as a cheaper index hedge. */
  alternatives: RecommendedOptionContract[];
  /** Why no specific contract is recommended; present only when primary is null. */
  noContractReason?: string;
}

export interface ParsedOptionRecommendation {
  contracts: RecommendedOptionContract[];
  noContractReason?: string;
  errors: string[];
}

export function buildOptionRecommendationContract(): string {
  return `Recommended contract record:
End the answer with this table. The Primary row is the one contract you recommend first; add an Alternative row for each other specific contract you suggest, such as a cheaper hedge. Use only contracts from option chains fetched in this conversation: the underlying symbol, type (put or call), strike and expiry (YYYY-MM-DD) must match a fetched chain exactly.
${RECORD_COLUMNS}
| --- | --- | --- | --- | --- |
| Primary | <underlying symbol> | <put or call> | <strike> | <YYYY-MM-DD> |
If you recommend no specific fetched contract, leave out the table and write "${NO_CONTRACT}" followed by the reason.`;
}

function contractLabel(contract: RecommendedOptionContract): string {
  return `${contract.underlying} ${contract.expiry} ${contract.strike} ${contract.type}`;
}

/** Read the recommended-contract record table, or the no-contract statement, from an answer. */
export function parseOptionRecommendation(text: string): ParsedOptionRecommendation {
  const allTables = markdownTables(text.split("\n"));
  const isRecordTable = (table: MarkdownTable) =>
    RECORD_HEADERS.every((header) => table.headers.includes(header));
  const tables = allTables.filter(isRecordTable);
  const noContract = text.match(NO_CONTRACT_LINE);
  const missing = `Add the recommended contract table (${RECORD_COLUMNS}) with one Primary row, or write "${NO_CONTRACT}" followed by the reason`;
  if (tables.length === 0) {
    if (!noContract) return { contracts: [], errors: [missing] };
    // Prose is not parsed for contracts, so "no contract" is trusted only
    // when no other table in the answer prices or places a contract.
    return allTables.some((table) => !isRecordTable(table) && hasContractRows(table))
      ? {
          contracts: [],
          errors: [
            `The answer lists specific contracts but says "${NO_CONTRACT}"; either record the contract you recommend in the table (${RECORD_COLUMNS}) or remove the contract rows`,
          ],
        }
      : { contracts: [], noContractReason: noContract[1].trim(), errors: [] };
  }
  const errors: string[] = [];
  if (tables.length > 1) errors.push("Show the recommended contract table exactly once");
  if (noContract)
    errors.push(`Use either the recommended contract table or "${NO_CONTRACT}", not both`);
  const [table] = tables;
  const contracts: RecommendedOptionContract[] = [];
  for (const { cells } of table.rows) {
    const cell = (header: string) => cells[table.headers.indexOf(header)]?.trim() ?? "";
    const role = cell("role").toLowerCase();
    const underlying = cell("underlying").replace(/^\$/, "").toUpperCase();
    const type = cell("type").toLowerCase();
    const strikeText = cell("strike");
    const expiry = cell("expiry");
    if (role !== "primary" && role !== "alternative") {
      errors.push("Each recommended contract row's Role must be Primary or Alternative");
      continue;
    }
    if (!SYMBOL.test(underlying)) {
      errors.push("Each recommended contract row's Underlying must be the ticker symbol");
      continue;
    }
    if (type !== "put" && type !== "call") {
      errors.push("Each recommended contract row's Type must be put or call");
      continue;
    }
    if (!STRIKE.test(strikeText)) {
      errors.push("Each recommended contract row's Strike must be a number");
      continue;
    }
    if (!ISO_DATE.test(expiry)) {
      errors.push("Each recommended contract row's Expiry must be a YYYY-MM-DD date");
      continue;
    }
    contracts.push({
      role,
      underlying,
      type,
      strike: Number(strikeText.replace(/[$,\s]/g, "")),
      expiry,
    });
  }
  if (table.rows.length === 0) errors.push("The recommended contract table cannot be empty");
  else if (errors.length === 0 && contracts.filter((c) => c.role === "primary").length !== 1)
    errors.push("The recommended contract table needs exactly one Primary row");
  return { contracts, errors: [...new Set(errors)] };
}

/** True when a table has a strike or premium column with a number in some row. */
function hasContractRows(table: MarkdownTable): boolean {
  const columns = table.headers.flatMap((header, index) =>
    CONTRACT_COLUMN.test(header) ? [index] : [],
  );
  return table.rows.some(({ cells }) => columns.some((index) => /\d/.test(cells[index] ?? "")));
}

/** Option chains successfully fetched in the captured evidence. */
export function fetchedOptionChains(records: readonly EvidenceRecord[]): OptionChainSummary[] {
  return records.flatMap((record) => {
    const value = record.value as { tool?: unknown; outcome?: unknown; optionChain?: unknown };
    return value?.tool === OPTION_CHAIN_TOOL && value.outcome === "ok" && value.optionChain
      ? [value.optionChain as OptionChainSummary]
      : [];
  });
}

/** True when a fetched chain lists this underlying, expiry, type and strike. */
export function isFetchedContract(
  contract: Pick<RecommendedOptionContract, "underlying" | "type" | "strike" | "expiry">,
  chains: readonly OptionChainSummary[],
): boolean {
  return chains.some(
    (chain) =>
      quoteSymbolKey(chain.symbol) === quoteSymbolKey(contract.underlying) &&
      chain.expiration === contract.expiry &&
      (contract.type === "put" ? chain.puts : chain.calls).some(
        (strike) => Math.abs(strike - contract.strike) <= STRIKE_TOLERANCE,
      ),
  );
}

function chainsIn(context: PromptValidationContext | undefined): OptionChainSummary[] {
  return context ? fetchedOptionChains([...context.priorEvidence, ...context.currentEvidence]) : [];
}

function validateRecommendation(
  text: string,
  strategy: OptionRecommendationStrategy,
  context?: PromptValidationContext,
): string[] {
  const parsed = parseOptionRecommendation(text);
  if (parsed.errors.length > 0) return parsed.errors;
  const chains = chainsIn(context);
  const primaryType = PRIMARY_TYPE[strategy];
  const wrongType = parsed.contracts.some(
    (contract) => contract.role === "primary" && contract.type !== primaryType,
  );
  return [
    ...(wrongType
      ? [
          `This is a ${strategy.replace("_", " ")} answer, so the Primary contract must be a ${primaryType}`,
        ]
      : []),
    ...parsed.contracts
      .filter((contract) => !isFetchedContract(contract, chains))
      .map(
        (contract) =>
          `Recommended contract ${contractLabel(contract)} is not in any option chain fetched in this conversation; list only fetched contracts, or write "${NO_CONTRACT}" with the reason`,
      ),
  ];
}

/**
 * The notice owed when a covered call's recorded primary call on the held
 * symbol strikes below the user's grounded cost basis and assignment would
 * realize a loss: strike plus the premium collected (the bid, or the last
 * price when there is no bid) against the basis, from the fetched chain.
 * Undefined when no loss is shown, so the answer's wording never decides it.
 */
export function coveredCallAssignmentNotice(
  record: OptionRecommendationRecord,
  costBasis: number,
  chains: readonly OptionChainSummary[],
): string | undefined {
  const call = record.primary;
  if (record.strategy !== "covered_call" || !call || call.type !== "call") return undefined;
  if (quoteSymbolKey(call.underlying) !== quoteSymbolKey(record.ownedSymbol)) return undefined;
  if (!(call.strike < costBasis)) return undefined;
  const chain = chains.find(
    (candidate) =>
      quoteSymbolKey(candidate.symbol) === quoteSymbolKey(call.underlying) &&
      candidate.expiration === call.expiry,
  );
  const currency = chain?.currency ?? null;
  const money = (value: number) => formatMoney(value, currency);
  const cents = (value: number) => Math.round(value * 10 ** currencyDigits(currency));
  const quote = chain?.callQuotes?.find(
    (candidate) => Math.abs(candidate.strike - call.strike) <= STRIKE_TOLERANCE,
  );
  const opening = `Assignment below cost basis: the recommended ${contractLabel(call)}`;
  const premium =
    quote && quote.bid > 0 ? quote.bid : quote && quote.lastPrice > 0 ? quote.lastPrice : undefined;
  if (premium === undefined) {
    const gap = costBasis - call.strike;
    return `${opening} has a strike ${money(gap)} below your ${money(costBasis)} cost basis. If assigned, you realize a loss per share unless the premium you collect is more than ${money(gap)}.`;
  }
  const source = quote && quote.bid > 0 ? "bid" : "last price, no bid";
  const sale = call.strike + premium;
  if (cents(costBasis) - cents(sale) <= 0) return undefined;
  return `${opening} has a strike below your ${money(costBasis)} cost basis. If assigned, you sell at ${money(call.strike)} plus the ${money(premium)} premium (${source}), ${money(sale)} per share: a realized loss of ${money(costBasis - sale)} per share against your basis.`;
}

/**
 * Requires the options answer to end with a machine-readable record of the
 * contract it recommends, grounded in the option chains the tools fetched,
 * and records it once valid. The record states what the answer recommends; it
 * does not judge whether the underlying is the held one.
 */
export function createOptionRecommendationValidation(options: {
  strategy: OptionRecommendationStrategy;
  ownedSymbol: string;
  /** The router's grounded cost basis per share, when the user stated one. */
  costBasis?: number;
}): PromptOutputValidation {
  const recordOf = (
    text: string,
    context: PromptValidationContext,
  ): OptionRecommendationRecord | undefined => {
    // Never record an answer this check would reject, whatever the caller.
    if (validateRecommendation(text, options.strategy, context).length > 0) return undefined;
    const parsed = parseOptionRecommendation(text);
    const primary = parsed.contracts.find((contract) => contract.role === "primary") ?? null;
    return {
      strategy: options.strategy,
      ownedSymbol: options.ownedSymbol.toUpperCase(),
      primary,
      alternatives: parsed.contracts.filter((contract) => contract.role === "alternative"),
      ...(primary ? {} : { noContractReason: parsed.noContractReason ?? "" }),
    };
  };
  return {
    validate: (text, context) => validateRecommendation(text, options.strategy, context),
    repairPrompt: (errors) =>
      `The options answer's recommended contract record failed validation:\n${errors.map((error) => `- ${error}`).join("\n")}\n\nReturn a complete corrected answer using the existing evidence. Keep the analysis, tables and risks, and fix only what the errors name. Do not make new tool calls or invent contracts.\n${buildOptionRecommendationContract()}`,
    record: (text, context): PromptOutputRecord | undefined => {
      const data = recordOf(text, context);
      return data ? { customType: OPTION_RECOMMENDATION_ENTRY, data: { ...data } } : undefined;
    },
    notice: (text, context): PromptOutputNotice | undefined => {
      if (options.costBasis === undefined) return undefined;
      const data = recordOf(text, context);
      const notice =
        data && coveredCallAssignmentNotice(data, options.costBasis, chainsIn(context));
      return notice ? { customType: ASSIGNMENT_NOTICE_TYPE, text: notice } : undefined;
    },
  };
}
