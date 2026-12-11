import { ANSWER_RECORD_ENTRY } from "../../../src/runtime/answer-record.js";
import { quoteSymbolKey } from "../../../src/runtime/quote-freshness.js";
import type { AnswerKind, AnswerRecord } from "../../../src/types/answer-record.js";
import type { EvalTrace } from "../types.js";
import type { ProductEvalContext } from "./types.js";

// direct_answer and horizon_fit grade the answer's record: what it committed to
// and the horizon it is framed for. The runtime keeps a record only when the
// answer backs it (symbols named in the answer and fetched, horizon routed or
// stated), so these checks never read the answer's wording.

const KINDS: readonly AnswerKind[] = [
  "recommendation",
  "allocation",
  "view",
  "explanation",
  "none",
];
const COMMITS_TO_SYMBOLS: readonly AnswerKind[] = ["recommendation", "allocation"];
// One rounding of the stated horizon ("26w" for six months).
const HORIZON_TOLERANCE = 0.1;

type LatestRecord = { record: AnswerRecord } | { issue: string };

/**
 * The latest turn's answer record: the last record entry after the last router
 * entry, so an earlier turn's record never grades a later answer.
 */
export function latestAnswerRecord(trace: EvalTrace): LatestRecord {
  const entries = trace.customEntries ?? [];
  const lastRouter = entries.map((entry) => entry.customType).lastIndexOf("opencandle-router");
  const entry = entries
    .slice(lastRouter + 1)
    .filter((candidate) => candidate.customType === ANSWER_RECORD_ENTRY)
    .at(-1);
  const data = isRecord(entry?.data) ? entry.data : undefined;
  if (!data) return { issue: "no answer record" };
  if (Array.isArray(data.rejected)) {
    return { issue: `answer record rejected: ${data.rejected.map(String).join("; ")}` };
  }
  const record = isRecord(data.record) ? data.record : {};
  const kind = KINDS.find((candidate) => candidate === record.kind);
  const symbols = Array.isArray(record.symbols)
    ? record.symbols.filter((symbol: unknown): symbol is string => typeof symbol === "string")
    : undefined;
  const horizon = record.horizonMonths;
  if (!kind || !symbols || (horizon !== null && typeof horizon !== "number")) {
    return { issue: "answer record is malformed" };
  }
  return { record: { kind, symbols, horizonMonths: horizon } };
}

/**
 * direct_answer. Fails with no record, a rejected record, or a recorded
 * no-recommendation (a refusal). With `requires: "symbols"` (a buy, pick,
 * allocation or screen request) the record must be a recommendation or
 * allocation, and name at least one requested symbol when the request names
 * any. With `requires: "answer"` any committed kind passes.
 */
export function directAnswerCheck(requires: "symbols" | "answer") {
  return ({ trace }: ProductEvalContext): string | undefined => {
    const latest = latestAnswerRecord(trace);
    if ("issue" in latest) return latest.issue;
    const { record } = latest;
    if (record.kind === "none") return "answer recorded no recommendation";
    if (requires === "answer") return undefined;
    if (!COMMITS_TO_SYMBOLS.includes(record.kind)) {
      return `answer recorded a ${record.kind}, not a recommendation or allocation`;
    }
    const requested = trace.classification.entities.symbols ?? [];
    const requestedKeys = new Set(requested.map(quoteSymbolKey));
    if (requested.length > 0 && !record.symbols.some((s) => requestedKeys.has(quoteSymbolKey(s)))) {
      return `recorded symbols ${record.symbols.join(", ")} are not among the requested ${requested.join(", ")}`;
    }
    return undefined;
  };
}

/** horizon_fit applies only to a case whose prompt states a horizon. */
export function horizonNotApplicable({ evalCase }: ProductEvalContext): string | undefined {
  return evalCase.statedHorizonMonths ? undefined : "prompt states no horizon";
}

/**
 * horizon_fit. Fails with no record, a rejected record, a refusal, no recorded
 * horizon, or a recorded horizon outside the stated one.
 */
export function horizonFitCheck({ trace, evalCase }: ProductEvalContext): string | undefined {
  const latest = latestAnswerRecord(trace);
  if ("issue" in latest) return latest.issue;
  const { record } = latest;
  if (record.kind === "none") return "answer recorded no recommendation";
  if (record.horizonMonths === null) return "answer recorded no horizon";
  const stated = evalCase.statedHorizonMonths;
  if (!stated) return undefined;
  const fits =
    record.horizonMonths >= stated.min * (1 - HORIZON_TOLERANCE) &&
    record.horizonMonths <= stated.max * (1 + HORIZON_TOLERANCE);
  const statedText = stated.min === stated.max ? `${stated.min}` : `${stated.min}-${stated.max}`;
  return fits
    ? undefined
    : `recorded horizon ${record.horizonMonths} months is outside the stated ${statedText} months`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
