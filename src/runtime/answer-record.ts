import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { horizonMonths } from "../routing/horizon.js";
import type { AnswerKind, AnswerRecord, AnswerRecordEntryData } from "../types/answer-record.js";
import { quoteSymbolKey } from "./quote-freshness.js";

/**
 * Session entry holding what a final answer committed to and the horizon it is
 * framed for. The answer ends with a hidden record
 * (`<!-- opencandle-answer {...} -->`); the record is kept only when the answer
 * backs it, so later checks read structure instead of guessing from wording.
 */
export const ANSWER_RECORD_ENTRY = "opencandle-answer-record";

const RECORD = /<!--\s*opencandle-answer\b([\s\S]*?)-->/g;
const UNTERMINATED_RECORD = /<!--\s*opencandle-answer\b[\s\S]*$/;
const MARKERS = ["<!-- opencandle-answer", "<!--opencandle-answer"];
const KINDS: readonly AnswerKind[] = [
  "recommendation",
  "allocation",
  "view",
  "explanation",
  "none",
];
const COMMITS_TO_SYMBOLS: readonly AnswerKind[] = ["recommendation", "allocation"];
// A listed symbol: capitals, digits and the share-class/index punctuation
// providers use, the same shape the options record accepts.
const SYMBOL = /^\^?[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/;
const RECORD_HORIZON = /^\s*(\d+(?:\.\d+)?)\s*(d|w|mo|y)\s*$/i;
// Tool argument and result keys that name a ticker.
const SYMBOL_KEY = /symbol|ticker/i;
const MAX_SEARCH_DEPTH = 4;
// One rounding of the same horizon ("26w" for six months).
const HORIZON_TOLERANCE = 0.1;

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  eighteen: 18,
};
const NUMBER = `(\\d+(?:\\.\\d+)?|${Object.keys(NUMBER_WORDS).join("|")})`;
const UNIT = "(days?|dte|d|weeks?|wks?|w|months?|mos?|years?|yrs?|y)";
const STATED_DURATION = new RegExp(
  `(?<![\\w.$])${NUMBER}(?:\\s*(?:-|–|to)\\s*${NUMBER})?\\s*-?\\s*${UNIT}(?![a-z])`,
  "gi",
);
// Short units read only after digits: "a d" or "six w" is not a duration.
const WORD_UNITS = /^(?:days?|weeks?|months?|years?)$/i;

export interface ParsedAnswerRecord {
  record?: AnswerRecord;
  errors: string[];
}

/** Remove the hidden record, including a partial one at the end of a streaming reply. */
export function stripAnswerRecord(text: string): string {
  const withoutRecord = text.replace(RECORD, "").replace(UNTERMINATED_RECORD, "");
  const stripped = withoutPartialMarker(withoutRecord);
  return stripped === text ? text : stripped.trimEnd();
}

function withoutPartialMarker(text: string): string {
  for (let length = Math.min(text.length, MARKERS[0].length); length >= 2; length--) {
    const tail = text.slice(-length);
    if (MARKERS.some((marker) => marker.startsWith(tail))) return text.slice(0, -length);
  }
  return text;
}

/** Read and normalize the hidden record in a final answer. */
export function parseAnswerRecord(text: string): ParsedAnswerRecord {
  const matches = [...text.matchAll(RECORD)];
  if (matches.length === 0) return { errors: ["the answer has no answer record"] };
  if (matches.length > 1) return { errors: ["the answer has more than one answer record"] };
  let raw: unknown;
  try {
    raw = JSON.parse(matches[0][1].trim());
  } catch {
    return { errors: ["the answer record is not valid JSON"] };
  }
  const data = isRecord(raw) ? raw : {};
  const errors: string[] = [];

  const kind = KINDS.find((candidate) => candidate === data.kind);
  if (!kind) {
    errors.push(
      "the answer record kind must be recommendation, allocation, view, explanation or none",
    );
  }
  const symbols = Array.isArray(data.symbols)
    ? data.symbols.map((symbol) =>
        typeof symbol === "string" ? symbol.trim().replace(/^\$/, "").toUpperCase() : "",
      )
    : undefined;
  if (!symbols?.every((symbol) => SYMBOL.test(symbol))) {
    errors.push("the answer record symbols must be a list of tickers");
  }
  const horizon = recordHorizonMonths(data.horizon);
  if (horizon === undefined) {
    errors.push("the answer record horizon must be a number with d, w, mo or y, or null");
  }
  if (kind && COMMITS_TO_SYMBOLS.includes(kind) && symbols?.length === 0) {
    errors.push("a recommendation or allocation record must name the symbols it commits to");
  }
  if (errors.length > 0 || !kind || !symbols || horizon === undefined) return { errors };
  return { record: { kind, symbols: [...new Set(symbols)], horizonMonths: horizon }, errors: [] };
}

function recordHorizonMonths(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const match = value.match(RECORD_HORIZON);
  if (!match) return undefined;
  const months = toMonths(Number(match[1]), match[2]);
  return months > 0 ? months : undefined;
}

function toMonths(amount: number, unit: string): number {
  const normalized = unit.toLowerCase();
  const months =
    normalized === "dte" || normalized.startsWith("d")
      ? amount / 30
      : normalized.startsWith("w")
        ? (amount * 7) / 30
        : normalized.startsWith("y")
          ? amount * 12
          : amount;
  return Math.round(months * 100) / 100;
}

/** Durations the answer states ("6-month", "next six months", "30 to 45 days"), in months. */
export function statedHorizonMonths(text: string): number[] {
  const months: number[] = [];
  for (const match of text.matchAll(STATED_DURATION)) {
    const unit = match[3];
    for (const amount of [match[1], match[2]]) {
      if (amount === undefined) continue;
      const word = NUMBER_WORDS[amount.toLowerCase()];
      if (word !== undefined && !WORD_UNITS.test(unit)) continue;
      months.push(toMonths(word ?? Number(amount), unit));
    }
  }
  return months;
}

function sameHorizon(a: number, b: number): boolean {
  return Math.abs(a - b) <= HORIZON_TOLERANCE * Math.max(a, b);
}

/**
 * The record entry for one answered run: a free-form turn, or a whole workflow
 * run. `before` is the session branch up to the run's first user message, and
 * `run` is everything after it. The record is kept only when:
 * - every recorded symbol is named in the answer and in tool data the
 *   conversation fetched (a failed call does not count), and
 * - a recorded horizon is the routed horizon or one the answer states.
 */
export function answerRecordEntry(input: {
  before: readonly SessionEntry[];
  run: readonly SessionEntry[];
}): AnswerRecordEntryData {
  const answer = finalAssistantText(input.run);
  if (answer === undefined) return { rejected: ["the run has no assistant answer"] };
  const parsed = parseAnswerRecord(answer);
  if (!parsed.record) return { rejected: parsed.errors };
  const { record } = parsed;
  const visible = stripAnswerRecord(answer);
  const grounded = groundedSymbolKeys([...input.before, ...input.run]);
  const errors: string[] = [];
  for (const symbol of record.symbols) {
    if (!namesSymbol(visible, symbol)) {
      errors.push(`recorded symbol ${symbol} is not named in the answer`);
    } else if (!grounded.has(quoteSymbolKey(symbol))) {
      errors.push(`recorded symbol ${symbol} is not in any tool data this conversation fetched`);
    }
  }
  const horizon = record.horizonMonths;
  if (
    horizon !== null &&
    ![...routedHorizonMonths(input.before), ...statedHorizonMonths(visible)].some((months) =>
      sameHorizon(months, horizon),
    )
  ) {
    errors.push(
      `recorded horizon ${horizon} months is neither the routed horizon nor stated in the answer`,
    );
  }
  return errors.length > 0 ? { rejected: errors } : { record };
}

/**
 * The record entry for the free-form turn after the latest user message, or
 * undefined when there is no user message or the turn already has an entry.
 */
export function answerRecordEntryForTurn(
  branch: readonly SessionEntry[],
): AnswerRecordEntryData | undefined {
  const userIndex = latestUserMessageIndex(branch);
  if (userIndex < 0) return undefined;
  const run = branch.slice(userIndex + 1);
  if (run.some((entry) => entry.type === "custom" && entry.customType === ANSWER_RECORD_ENTRY)) {
    return undefined;
  }
  return answerRecordEntry({ before: branch.slice(0, userIndex), run });
}

function latestUserMessageIndex(entries: readonly SessionEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") return i;
  }
  return -1;
}

/** Text of the run's last assistant message that has any. */
function finalAssistantText(run: readonly SessionEntry[]): string | undefined {
  for (let i = run.length - 1; i >= 0; i--) {
    const entry = run[i];
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const content = entry.message.content as unknown;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter((part) => isRecord(part) && part.type === "text")
              .map((part) => String((part as { text?: unknown }).text ?? ""))
              .join("\n")
          : "";
    if (text.trim()) return text;
  }
  return undefined;
}

function namesSymbol(text: string, symbol: string): boolean {
  const spellings = new Set([symbol, symbol.replace(/\./g, "-"), symbol.replace(/-/g, ".")]);
  return [...spellings].some((spelling) =>
    new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(spelling)}(?![A-Za-z0-9])`).test(text),
  );
}

/**
 * Symbol keys of tool calls that returned data: the call's arguments and its
 * result details, wherever a key names a symbol or ticker.
 */
function groundedSymbolKeys(entries: readonly SessionEntry[]): Set<string> {
  const callArgs = new Map<string, unknown>();
  const keys = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as unknown as Record<string, unknown>;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string") {
          callArgs.set(part.id, part.arguments ?? part.args);
        }
      }
    }
    if (message.role !== "toolResult" || message.isError === true) continue;
    const args =
      typeof message.toolCallId === "string" ? callArgs.get(message.toolCallId) : undefined;
    for (const value of [args, message.details]) collectSymbolKeys(value, keys, false, 0);
  }
  return keys;
}

function collectSymbolKeys(value: unknown, keys: Set<string>, named: boolean, depth: number): void {
  if (depth > MAX_SEARCH_DEPTH) return;
  if (typeof value === "string") {
    if (named) keys.add(quoteSymbolKey(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSymbolKeys(item, keys, named, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    collectSymbolKeys(item, keys, SYMBOL_KEY.test(key), depth + 1);
  }
}

/**
 * Horizons routed for the run: the route context's horizon and the workflow's
 * resolved horizon (a saved or default one), from the entry group at the end
 * of `before`. An earlier turn's route context is never reused.
 */
function routedHorizonMonths(before: readonly SessionEntry[]): number[] {
  const horizons: number[] = [];
  for (let i = before.length - 1; i >= 0; i--) {
    const entry = before[i];
    // Pi records the turn's system prompt between the route context and the
    // user message; any other message belongs to an earlier turn.
    if (entry.type === "message") {
      if (entry.message.role !== ("system" as string)) break;
      continue;
    }
    if (entry.type !== "custom") continue;
    const data = isRecord(entry.data) ? entry.data : {};
    const values =
      entry.customType === "opencandle-route-context"
        ? [field(data.entities, "timeHorizon"), field(field(data.slots, "time_horizon"), "value")]
        : entry.customType === "opencandle-workflow"
          ? [field(data.resolved, "timeHorizon")]
          : [];
    for (const value of values) {
      const months = typeof value === "string" ? horizonMonths(value) : undefined;
      if (months !== undefined) horizons.push(months);
    }
  }
  return horizons;
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
