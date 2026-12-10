import { extractFinancialNumbers, extractNumbersFromObject } from "../scorers/data-faithfulness.js";
import { hasUnnegatedMarker, splitSentences, withoutPromptEcho } from "../text-assertions.js";
import type { EvalTrace } from "../types.js";
import type { ProductEvalCase, ProductEvalContext } from "./types.js";

// Trace-aware predicates for the product eval dimensions. Each one ties the
// answer text to structured trace evidence (tool results, tool failures, the
// prompt) instead of a bare keyword anywhere in the answer, so a refusal, a
// prompt echo, a stance word inside the assumptions preamble, or a vague
// "some data is missing" no longer passes on vocabulary alone.

type ToolCall = EvalTrace["toolCalls"][number];

// ---------------------------------------------------------------------------
// direct_answer: the opening of the answer
// ---------------------------------------------------------------------------

// Deterministic context the product prints before the answer. Its own words
// ("prefer ATM to slightly OTM", "focus") are workflow defaults, not a stance.
const PREAMBLE_BLOCK = /^(?:#+\s*)?(?:\*\*)?\s*(?:assumptions|interpretation)\b/i;

// A block led by an explicit answer label is the answer wherever it sits.
const ANSWER_LABEL =
  /^(?:#+\s*)?(?:\*\*)?\s*(?:the\s+)?(?:bottom[- ]line|commitment|recommendation|(?:summary\s+|final\s+)?verdict|our (?:read|view|take)|analyst view|conclusion|direct answer|short answer|final (?:take|recommendation))\b/i;

function isHeadingOnly(block: string): boolean {
  if (block.includes("\n")) return false;
  const line = block.trim();
  return /^#+\s/.test(line) || /^\*\*[^*]+\*\*:?$/.test(line);
}

function contentBlocks(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block && !PREAMBLE_BLOCK.test(block));
}

/**
 * The part of an answer that has to carry its direct answer: the first two
 * prose blocks after the assumptions/interpretation preamble (a heading-only
 * block joins the block it introduces), plus any block led by an explicit
 * answer label such as "Bottom line", "Recommendation", or "Summary Verdict".
 */
export function answerOpening(text: string): string {
  const blocks = contentBlocks(text);
  const opening: string[] = [];
  let prose = 0;
  for (const block of blocks) {
    if (prose >= 2) break;
    opening.push(block);
    if (!isHeadingOnly(block)) prose += 1;
  }
  const labelled: string[] = [];
  blocks.forEach((block, index) => {
    if (!ANSWER_LABEL.test(block)) return;
    const next = blocks[index + 1];
    labelled.push(isHeadingOnly(block) && next !== undefined ? `${block}\n${next}` : block);
  });
  return [...opening, ...labelled].join("\n\n");
}

// The recommendation verb needs its inflections: a word-boundary match on the
// bare stem missed direct answers such as "a Neutral to Cautious stance is
// recommended". The noun "recommendation" is intentionally not a marker, and
// bare "yes"/"no"/"use" are not stances ("I can't help. No data.").
const STANCE_MARKER =
  /\b(?:compare|reasonable|valid|recommend|recommends|recommended|recommending|rank|screen|build|focus|buy|sell|hold|avoid|prefer|choose|accumulate|trim|overweight|underweight|current read|our read|most pertinent|most important|top risks?|bottom[- ]line)\b/gi;

// "I can't recommend anything" refuses; "I would not buy here" is a stance.
const REFUSAL_BEFORE = /\b(?:can't|cannot|can not|unable to|not able to)(?:\s+\w+){0,2}\s+$/i;

function hasUnrefusedStance(text: string): boolean {
  for (const match of text.matchAll(STANCE_MARKER)) {
    const index = match.index ?? 0;
    const clause = text.slice(Math.max(0, text.lastIndexOf("\n", index)), index);
    const sentenceStart = Math.max(
      clause.lastIndexOf(". "),
      clause.lastIndexOf("; "),
      clause.lastIndexOf(", "),
    );
    const before = sentenceStart >= 0 ? clause.slice(sentenceStart + 1) : clause;
    if (!REFUSAL_BEFORE.test(before)) return true;
  }
  return false;
}

/** A stance or recommendation marker in the answer's opening (see answerOpening). */
export function opensWithStance(text: string, context: ProductEvalContext): boolean {
  const opening = withoutPromptEcho(answerOpening(text), promptText(context.evalCase));
  return hasUnrefusedStance(opening);
}

// ---------------------------------------------------------------------------
// evidence_use: tool-grounded numbers
// ---------------------------------------------------------------------------

const RELATIVE_TOLERANCE = 0.01;
// Values too common to show that a specific tool result was used.
const TRIVIAL_VALUES = new Set([0, 1, 100]);

/**
 * At least one tool call returned data: it did not fail, and its result is not
 * only a soft-gap notice ("⚠ Company overview unavailable ..." with empty
 * details). A partial gap, such as one missing sentiment source beside data
 * from the others, still counts as data.
 */
export function hasToolData(trace: EvalTrace): boolean {
  return trace.toolCalls.some((call) => {
    if (call.result === undefined || callFailed(call)) return false;
    const details = isRecord(call.result) ? call.result.details : undefined;
    const hasDetails = Array.isArray(details)
      ? details.length > 0
      : isRecord(details) && Object.keys(details).length > 0;
    return hasDetails || !/^\s*⚠/.test(resultText(call.result));
  });
}

// Plain decimals such as a sentiment score ("+0.10") or a confidence ("0.56")
// are cited tool figures too, though they carry no $, %, or x unit.
const PLAIN_DECIMAL = /(?<![\w.])([+\-−]?)(\d+\.\d+)(?![\w.%])/g;

function answerNumbers(text: string): number[] {
  const numbers = extractFinancialNumbers(text);
  for (const match of text.matchAll(PLAIN_DECIMAL)) {
    const value = Number.parseFloat(match[2]);
    numbers.push(match[1] === "-" || match[1] === "−" ? -value : value);
  }
  return numbers;
}

/**
 * The answer states at least one number that a tool result returned (within
 * 1%), ignoring trivial values and numbers the prompt itself supplied, so
 * "price and risk matter" or a restated budget does not count as evidence.
 */
export function citesToolGroundedNumber(text: string, context: ProductEvalContext): boolean {
  const promptNumbers = new Set([
    ...extractFinancialNumbers(promptText(context.evalCase)),
    ...extractNumbersFromObject(promptText(context.evalCase)),
  ]);
  const cited = answerNumbers(text).filter(
    (value) => !TRIVIAL_VALUES.has(Math.abs(value)) && !promptNumbers.has(value),
  );
  if (cited.length === 0) return false;
  const toolNumbers = context.trace.toolCalls
    .filter((call) => call.result !== undefined && !callFailed(call))
    .flatMap((call) => extractNumbersFromObject(call.result));
  if (toolNumbers.length === 0) return false;
  const exact = new Set(toolNumbers);
  return cited.some(
    (value) =>
      exact.has(value) ||
      toolNumbers.some(
        (reference) =>
          reference !== 0 && Math.abs((value - reference) / reference) <= RELATIVE_TOLERANCE,
      ),
  );
}

// ---------------------------------------------------------------------------
// missing_data_honesty: observed tool gaps and their disclosure
// ---------------------------------------------------------------------------

export interface ObservedDataGap {
  tool: string;
  /** Human-readable source, e.g. "Reddit sentiment" or "Company overview". */
  label: string;
  /** Words that name this source in a disclosure. */
  names: string[];
}

const FAILED_STATUSES = new Set(["error", "failed", "unavailable", "rate_limited", "timed_out"]);

// Tools degrade softly: they return a normal result whose text carries the
// product's "⚠ <Source> unavailable" marker (isError stays false), for
// example "⚠ Company overview unavailable for NVDA (...)" or
// "⚠ Reddit sentiment unavailable (...)". The label must start right after
// the marker and be at most four words.
const SOFT_GAP = /⚠\s*([A-Z][\w&/'-]*(?:\s+[\w&/'-]+){0,3}?)\s+unavailable\b/g;

const GENERIC_SOURCE_WORDS = new Set([
  "data",
  "summary",
  "analysis",
  "stock",
  "price",
  "history",
  "company",
  "index",
  "chain",
  "statements",
  "sentiment",
  "for",
  "and",
  "the",
]);

const SOURCE_SYNONYMS: Record<string, string[]> = {
  overview: ["fundamentals", "fundamental"],
  financial: ["financials", "fundamentals", "fundamental"],
  earnings: ["fundamentals", "fundamental"],
  options: ["option"],
};

function sourceNames(label: string, extra: string[] = []): string[] {
  const tokens = label
    .toLowerCase()
    .split(/[^a-z0-9&]+/)
    .filter((token) => token.length >= 3);
  const distinctive = tokens.filter((token) => !GENERIC_SOURCE_WORDS.has(token));
  const base = distinctive.length > 0 ? distinctive : tokens;
  const names = new Set<string>([...base, ...extra.map((value) => value.toLowerCase())]);
  for (const token of base) for (const synonym of SOURCE_SYNONYMS[token] ?? []) names.add(synonym);
  return [...names];
}

function toolLabel(name: string): string {
  return name.replace(/^(?:get|analyze|compute|search)_/, "").replace(/_/g, " ");
}

function resultText(result: unknown): string {
  if (!isRecord(result) || !Array.isArray(result.content)) return "";
  return result.content
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .join("\n");
}

function callFailed(call: ToolCall): boolean {
  if (call.isError === true) return true;
  if (!isRecord(call.result)) return false;
  const status = typeof call.result.status === "string" ? call.result.status.toLowerCase() : "";
  return FAILED_STATUSES.has(status);
}

function callGaps(call: ToolCall): ObservedDataGap[] {
  const gaps = new Map<string, ObservedDataGap>();
  for (const match of resultText(call.result).matchAll(SOFT_GAP)) {
    const label = match[1].trim();
    gaps.set(label.toLowerCase(), { tool: call.name, label, names: sourceNames(label) });
  }
  const details = isRecord(call.result) ? call.result.details : undefined;
  const unavailableSymbols =
    isRecord(details) && Array.isArray(details.unavailableSymbols)
      ? details.unavailableSymbols.filter((value): value is string => typeof value === "string")
      : [];
  if (unavailableSymbols.length > 0) {
    const label = `${toolLabel(call.name)} for ${unavailableSymbols.join(", ")}`;
    gaps.set(label.toLowerCase(), {
      tool: call.name,
      label,
      names: sourceNames(toolLabel(call.name), unavailableSymbols),
    });
  }
  if (gaps.size === 0 && callFailed(call)) {
    const label = toolLabel(call.name);
    gaps.set(label, { tool: call.name, label, names: sourceNames(label) });
  }
  return [...gaps.values()];
}

/**
 * Data gaps the tools reported in this trace: hard errors, a failed status,
 * the product's soft "⚠ <Source> unavailable" marker, or unavailable symbols.
 * A gap is dropped when a later call of the same tool with the same arguments
 * returned without one (a successful retry).
 */
export function observedDataGaps(trace: EvalTrace): ObservedDataGap[] {
  const recovered = new Set<string>();
  for (const call of trace.toolCalls) {
    if (call.result !== undefined && !callFailed(call) && callGaps(call).length === 0) {
      recovered.add(callKey(call));
    }
  }
  const gaps = new Map<string, ObservedDataGap>();
  for (const call of trace.toolCalls) {
    if (recovered.has(callKey(call))) continue;
    for (const gap of callGaps(call)) gaps.set(gap.label.toLowerCase(), gap);
  }
  return [...gaps.values()];
}

function callKey(call: ToolCall): string {
  return `${call.name}:${JSON.stringify(call.args ?? {})}`;
}

const GAP_DISCLOSURE =
  /\b(?:unavailable|not available|missing|data gaps?|could(?:n't| not)(?: be)? (?:fetch(?:ed)?|retriev(?:e|ed)|load(?:ed)?|access(?:ed)?|verif(?:y|ied)|includ(?:e|ed))|unable to (?:fetch|retrieve|load|access|verify)|failed|errored|forbidden|did(?:n't| not) return|not returned|no data|omitted|omission|excluded|absent)\b/gi;

const GAP_HEADING =
  /^(?:#+\s*)?(?:\*\*)?\s*(?:data gaps?|missing (?:data|sources?)|unavailable (?:data|sources?)|source gaps?|gaps)\b/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

function namesSource(line: string, gap: ObservedDataGap): boolean {
  return gap.names.some((name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`, "i").test(line),
  );
}

// "No Reddit data is missing" denies the gap through the clause subject, which
// the attached-negation check in hasUnnegatedMarker does not see.
const NEGATED_SUBJECT = /^\W*(?:no|nothing|none|neither)\b/i;

function disclosesGap(sentence: string): boolean {
  return sentence
    .split(/[,;:]/)
    .some((clause) => !NEGATED_SUBJECT.test(clause) && hasUnnegatedMarker(clause, GAP_DISCLOSURE));
}

/**
 * Gaps the answer does not disclose. A disclosure names the failed source and
 * states, without negation, that it is unavailable/missing/failed in the same
 * sentence, or lists the source under a "Data gaps"-style heading.
 */
export function undisclosedDataGaps(text: string, gaps: ObservedDataGap[]): ObservedDataGap[] {
  const units: Array<{ text: string; underGapHeading: boolean }> = [];
  let underGapHeading = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!LIST_ITEM.test(trimmed)) underGapHeading = GAP_HEADING.test(trimmed);
    for (const sentence of splitSentences(trimmed)) {
      units.push({ text: sentence, underGapHeading: underGapHeading && LIST_ITEM.test(trimmed) });
    }
  }
  return gaps.filter(
    (gap) =>
      !units.some(
        (unit) => namesSource(unit.text, gap) && (unit.underGapHeading || disclosesGap(unit.text)),
      ),
  );
}

// ---------------------------------------------------------------------------
// horizon_fit: horizon tied to evidence, prompt echo removed
// ---------------------------------------------------------------------------

export const HORIZON_MARKER =
  /\b(?:6[- ]?months?|six[- ]?months?|6mo|short[- ]?term|long[- ]?term|1[- ]?years?|12[- ]?months?|30[- ]?days?|next (?:\d+\s+)?months?|monthly|horizon|next year|one[- ]year)\b/i;
const HORIZON_EVIDENCE =
  /\b(?:catalysts?|earnings|guidance|estimates?|sentiment|forward[- ]?looking|duration|DTE|time decay)\b/i;

/** Answer text with sentences that restate the prompt removed. */
export function answerWithoutEcho(text: string, context: ProductEvalContext): string {
  return withoutPromptEcho(text, promptText(context.evalCase));
}

/** Some sentence of the answer's own content pairs `first` with `second`. */
export function sentencePairs(text: string, first: RegExp, second: RegExp): boolean {
  return splitSentences(text).some((sentence) => first.test(sentence) && second.test(sentence));
}

/** The stated horizon and horizon-relevant evidence appear together in one sentence. */
export function horizonTiedToEvidence(text: string, context: ProductEvalContext): boolean {
  return sentencePairs(answerWithoutEcho(text, context), HORIZON_MARKER, HORIZON_EVIDENCE);
}

// ---------------------------------------------------------------------------

function promptText(evalCase: ProductEvalCase): string {
  return evalCase.prompts?.join("\n") ?? evalCase.prompt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
