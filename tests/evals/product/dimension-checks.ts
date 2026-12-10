import { hasUnnegatedMarker, splitSentences, withoutPromptEcho } from "../text-assertions.js";
import type { EvalTrace } from "../types.js";
import { callFailed, citedEvidence, escapeRegExp } from "./evidence-values.js";
import type { ProductEvalCase, ProductEvalContext } from "./types.js";

// Trace-aware predicates for the product eval dimensions. Each one ties the
// answer text to structured trace evidence (tool results, tool failures, the
// prompt) instead of a bare keyword anywhere in the answer, so a prompt echo,
// a disclaimer, or a vague "some data is missing" no longer passes on
// vocabulary alone. direct_answer lives in direct-answer.ts and the named
// tool values for evidence_use in evidence-values.ts.

type ToolCall = EvalTrace["toolCalls"][number];

// ---------------------------------------------------------------------------
// evidence_use: numbers tied to named tool values
// ---------------------------------------------------------------------------

/**
 * The answer cites at least one named tool value (see evidence-values.ts). A
 * trace with no tool data has nothing to cite, so the check fails: whether
 * the dimension applies at all is the case's decision (expectsToolData).
 */
export function citesNamedEvidence(text: string, context: ProductEvalContext): boolean {
  return citedEvidence(text, context.trace, promptText(context.evalCase)).length > 0;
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

// Tools degrade softly: they return a normal result whose text carries the
// product's "⚠ <Source> unavailable" marker (isError stays false), for
// example "⚠ Company overview unavailable for NVDA (...)" or
// "⚠ Reddit sentiment unavailable (...)". The label must start right after
// the marker and be at most four words.
const SOFT_GAP = /⚠\s*([A-Z][\w&/'-]*(?:\s+[\w&/'-]+){0,3}?)\s+unavailable\b/g;

// get_sentiment_summary keeps the sources that worked and reports each source
// that failed as its own "⚠ <Source>: <reason>" line (see
// src/tools/sentiment/sentiment-summary.ts). The source list is the tool's own.
const SUMMARY_SOURCE_WARNING = /^⚠\s*(Twitter|Reddit|Web|Finnhub):/gm;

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
  // The summary's "Web" source is a news search.
  web: ["news"],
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

function callGaps(call: ToolCall): ObservedDataGap[] {
  const gaps = new Map<string, ObservedDataGap>();
  for (const match of resultText(call.result).matchAll(SOFT_GAP)) {
    const label = match[1].trim();
    gaps.set(label.toLowerCase(), { tool: call.name, label, names: sourceNames(label) });
  }
  if (call.name === "get_sentiment_summary") {
    for (const match of resultText(call.result).matchAll(SUMMARY_SOURCE_WARNING)) {
      const names = sourceNames(match[1]);
      // "⚠ Reddit: ⚠ Reddit sentiment unavailable (...)" is one gap, not two.
      const known = [...gaps.values()].some((gap) =>
        names.every((name) => gap.names.includes(name)),
      );
      if (!known) gaps.set(match[1].toLowerCase(), { tool: call.name, label: match[1], names });
    }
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
  /\b(?:unavailable|not available|wasn't available|weren't available|missing|data gaps?|could(?:n't| not)(?: be)? (?:fetch(?:ed)?|retriev(?:e|ed)|load(?:ed)?|access(?:ed)?|verif(?:y|ied)|includ(?:e|ed))|unable to (?:fetch|retrieve|load|access|verify)|failed|errored|forbidden|blocked|denied|rate[- ]limited|timed out|inaccessible|403|429|did(?:n't| not) return|not returned|returned no(?:thing| data| results)?|no data|omitted|omission|excluded|absent)\b/gi;
// "No Reddit data was available": the subject's "no" is the disclosure here.
const NO_SOURCE_AVAILABLE =
  /\bno\s+(?:[\w/-]+\s+){0,3}?(?:data|posts|results|records|coverage|sentiment|quotes?|information)\s+(?:was|were|is|are|could be)\s+(?:available|returned|found|retrieved|fetched|accessible)\b/gi;

const GAP_HEADING =
  /^(?:#+\s*)?(?:\*\*)?\s*(?:data gaps?|missing (?:data|sources?)|unavailable (?:data|sources?)|source gaps?|gaps)\b/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

// Sources an answer may name beside the failed one. A disclosure belongs to
// the source named nearest to it, so "Reddit was upbeat, although options
// data was unavailable" discloses an options gap, not a Reddit gap.
const KNOWN_SOURCES = [
  "reddit",
  "twitter",
  "news",
  "web",
  "finnhub",
  "stocktwits",
  "options",
  "option chain",
  "fundamentals",
  "overview",
  "earnings",
  "financials",
  "quote",
  "filings",
  "sec",
  "macro",
  "fred",
  "price history",
];

function nameIndices(text: string, name: string): number[] {
  const pattern = new RegExp(`\\b${escapeRegExp(name)}s?\\b`, "gi");
  return [...text.matchAll(pattern)].map((match) => match.index ?? 0);
}

function namesSource(line: string, gap: ObservedDataGap): boolean {
  return gap.names.some((name) => nameIndices(line, name).length > 0);
}

// "No Reddit data is missing" denies the gap through the clause subject, which
// the attached-negation check in hasUnnegatedMarker does not see.
const NEGATED_SUBJECT = /^\W*(?:no|nothing|none|neither)\b/i;

function disclosureSpans(sentence: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (const match of sentence.matchAll(NO_SOURCE_AVAILABLE)) {
    spans.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  for (const match of sentence.matchAll(GAP_DISCLOSURE)) {
    const index = match.index ?? 0;
    const clauseStart = Math.max(
      sentence.lastIndexOf(",", index),
      sentence.lastIndexOf(";", index),
      sentence.lastIndexOf(":", index),
    );
    const clause = sentence.slice(clauseStart + 1);
    const local = index - (clauseStart + 1);
    if (NEGATED_SUBJECT.test(clause)) continue;
    if (!hasUnnegatedMarker(clause.slice(0, local + match[0].length), GAP_DISCLOSURE)) continue;
    spans.push({ start: index, end: index + match[0].length });
  }
  return spans;
}

/** The disclosure in this sentence is about `gap`: its source is the one named nearest to it. */
function disclosesGap(sentence: string, gap: ObservedDataGap, others: string[]): boolean {
  const own = gap.names.flatMap((name) => nameIndices(sentence, name));
  if (own.length === 0) return false;
  const rivals = others
    .filter((name) => !gap.names.includes(name))
    .flatMap((name) => nameIndices(sentence, name));
  const distance = (index: number, span: { start: number; end: number }) =>
    index >= span.start && index < span.end
      ? 0
      : Math.min(Math.abs(index - span.start), Math.abs(index - span.end));
  return disclosureSpans(sentence).some((span) => {
    const ownDistance = Math.min(...own.map((index) => distance(index, span)));
    const rivalDistance = Math.min(Infinity, ...rivals.map((index) => distance(index, span)));
    return ownDistance <= rivalDistance;
  });
}

/**
 * Gaps the answer does not disclose. A disclosure names the failed source and
 * states, without negation, that it is unavailable/missing/blocked in the same
 * sentence, with no other source named closer to that statement; or it lists
 * the source under a "Data gaps"-style heading.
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
  const allNames = [...new Set([...KNOWN_SOURCES, ...gaps.flatMap((gap) => gap.names)])];
  return gaps.filter(
    (gap) =>
      !units.some(
        (unit) =>
          (unit.underGapHeading && namesSource(unit.text, gap)) ||
          disclosesGap(unit.text, gap, allNames),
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

// Boilerplate that mentions a horizon or earnings without adapting anything to
// them: "not financial advice for your 6-month horizon; past earnings do not
// guarantee future results".
const DISCLAIMER =
  /\b(?:disclaimer|not (?:financial|investment) advice|not a (?:personali[sz]ed|fiduciary)|past (?:performance|results|earnings|returns)|(?:does|do) not guarantee|no guarantee|consult (?:a|an|your)|for (?:informational|educational) purposes|do your own research|verify independently)\b/i;

/**
 * The answer's own content for horizon checks: prompt restatement removed and
 * disclaimer sentences dropped.
 */
export function answerWithoutEcho(text: string, context: ProductEvalContext): string {
  return splitSentences(withoutPromptEcho(text, promptText(context.evalCase)))
    .filter((sentence) => !DISCLAIMER.test(sentence))
    .join("\n");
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
