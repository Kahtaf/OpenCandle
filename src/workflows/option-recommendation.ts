import type { OptionsScreenerSlots } from "../routing/types.js";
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

/**
 * The held-position strategy an options request runs on, and the option type it
 * screens. The one decision both workflow prompts and the answer check read.
 * Without a stated strategy, only a non-bearish request that shows the user
 * holds shares sells covered calls; a catalyst ticker says nothing about
 * holdings.
 */
export function optionPosition(slots: OptionsScreenerSlots): {
  strategy?: OptionRecommendationStrategy;
  contractType: "calls" | "puts";
} {
  const strategy =
    slots.optionStrategy ??
    (slots.direction !== "bearish" && showsHeldShares(slots) ? "covered_call" : undefined);
  const type = strategy ? PRIMARY_TYPE[strategy] : slots.direction === "bullish" ? "call" : "put";
  return { ...(strategy ? { strategy } : {}), contractType: `${type}s` };
}

/**
 * A cost basis always describes held shares. A share count or held symbol
 * counts only beside a catalyst: alone, "calls on 100 shares" stays a plain
 * call screen.
 */
function showsHeldShares(slots: OptionsScreenerSlots): boolean {
  if (slots.costBasis !== undefined) return true;
  const holdsUnderlying = slots.shareQuantity !== undefined || slots.heldSymbol !== undefined;
  return holdsUnderlying && (slots.catalystSymbols?.length ?? 0) > 0;
}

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
End the answer with this table. The Primary row is the one contract you recommend first; add an Alternative row for each other specific contract you suggest, such as a cheaper hedge. Use only contracts from option chains fetched for this request: the underlying symbol, type (put or call), strike and expiry (YYYY-MM-DD) must match a fetched chain exactly.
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
          `Recommended contract ${contractLabel(contract)} is not in any option chain fetched for this request (${fetchedChainList(chains)}); list only contracts from those chains, or write "${NO_CONTRACT}" with the reason`,
      ),
  ];
}

/** The underlying and expiry of each chain fetched for this request, for repair guidance. */
function fetchedChainList(chains: readonly OptionChainSummary[]): string {
  const labels = [...new Set(chains.map((chain) => `${chain.symbol} ${chain.expiration}`))];
  return labels.length > 0
    ? `fetched: ${labels.join(", ")}`
    : "none was fetched; chains from earlier turns do not count";
}

/**
 * Requires an options workflow's fetch step to call the option-chain tool
 * itself. A follow-up turn otherwise tends to answer from a chain an earlier
 * turn fetched, whose quotes may be stale and which the recommended-contract
 * check does not accept. Any attempt passes, so a provider failure still
 * reaches the answer step's unavailable-chain handling.
 */
export function createOptionChainFetchValidation(symbol: string): PromptOutputValidation {
  const error = `This step called no option-chain tool; call get_option_chain for ${symbol} now, because chains fetched in earlier turns may be stale and do not ground this answer`;
  return {
    validate: (_text, context) =>
      context?.currentEvidence.some(
        (record) => (record.value as { tool?: unknown })?.tool === OPTION_CHAIN_TOOL,
      )
        ? []
        : [error],
    repairPrompt: (errors) =>
      `The option-chain fetch step failed validation:\n${errors.map((item) => `- ${item}`).join("\n")}\n\nCall get_option_chain for ${symbol} for the target expiration window now, then summarize what it returned. Do not reuse option chains from earlier turns.`,
  };
}

/**
 * The per-share cost basis an assignment notice may state: the basis the
 * covered-call workflow uses (the router's resolved entity), withheld when the
 * router's own cost_basis slot gives a different or unreadable amount, which
 * means the router could not tell a per-share basis from a position total.
 * Kept in one place so it can read structured per-share/total grounding
 * once the router records it.
 */
export function assignmentNoticeBasis(
  workflowBasis: number | undefined,
  routerSlotBasis: unknown,
): number | undefined {
  if (workflowBasis === undefined || routerSlotBasis === undefined) return workflowBasis;
  const slot =
    typeof routerSlotBasis === "number"
      ? routerSlotBasis
      : typeof routerSlotBasis === "string" &&
          /^\$?\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(routerSlotBasis.trim())
        ? Number(routerSlotBasis.replace(/[$,\s]/g, ""))
        : Number.NaN;
  return Math.abs(slot - workflowBasis) <= STRIKE_TOLERANCE ? workflowBasis : undefined;
}

/**
 * The notice owed when a covered call's recorded primary call on the held
 * symbol strikes below the user's grounded cost basis and assignment would
 * realize a loss: strike plus the premium collected (the bid, or the last
 * price when there is no bid) against the basis, from the latest fetched chain
 * for that contract. Every comparison uses the amounts as displayed, so the
 * notice never states a $0.00 gap or loss. Undefined when no loss is shown,
 * so the answer's wording never decides it.
 */
export function coveredCallAssignmentNotice(
  record: OptionRecommendationRecord,
  costBasis: number,
  chains: readonly OptionChainSummary[],
): string | undefined {
  const call = record.primary;
  if (record.strategy !== "covered_call" || !call || call.type !== "call") return undefined;
  if (quoteSymbolKey(call.underlying) !== quoteSymbolKey(record.ownedSymbol)) return undefined;
  // The latest fetch that quotes this call supersedes earlier ones; a later
  // fetch of the same expiry without the call (a put-only screen) does not.
  const quoteIn = (candidate: OptionChainSummary) =>
    candidate.callQuotes?.find((quote) => Math.abs(quote.strike - call.strike) <= STRIKE_TOLERANCE);
  const sameChain = [...chains]
    .reverse()
    .filter(
      (candidate) =>
        quoteSymbolKey(candidate.symbol) === quoteSymbolKey(call.underlying) &&
        candidate.expiration === call.expiry,
    );
  const chain = sameChain.find((candidate) => quoteIn(candidate)) ?? sameChain[0];
  const currency = chain?.currency ?? null;
  const digits = currencyDigits(currency);
  // Whole minor units of an amount as formatMoney displays it.
  const units = (value: number) => Math.round(Number(value.toFixed(digits)) * 10 ** digits);
  const money = (minorUnits: number) => formatMoney(minorUnits / 10 ** digits, currency);
  const basis = units(costBasis);
  const strike = units(call.strike);
  if (strike >= basis) return undefined;
  const quote = chain && quoteIn(chain);
  const bid = units(quote?.bid ?? 0);
  const last = units(quote?.lastPrice ?? 0);
  const opening = `Assignment below cost basis: the recommended ${contractLabel(call)}`;
  if (bid <= 0 && last <= 0) {
    const gap = money(basis - strike);
    return `${opening} has a strike ${gap} below your ${money(basis)} cost basis. If assigned, you realize a loss per share unless the premium you collect is more than ${gap}.`;
  }
  const premium = bid > 0 ? bid : last;
  const source = bid > 0 ? "bid" : "last price, no bid";
  const sale = strike + premium;
  if (sale >= basis) return undefined;
  return `${opening} has a strike below your ${money(basis)} cost basis. If assigned, you sell at ${money(strike)} plus the ${money(premium)} premium (${source}), ${money(sale)} per share: a realized loss of ${money(basis - sale)} per share against your basis.`;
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
