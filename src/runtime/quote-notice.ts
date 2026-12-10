import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { classifyMarketStatusAt, localDateTimeParts } from "../infra/market-calendar.js";
import type { EvidenceRecord } from "./evidence.js";
import { captureToolEvidence } from "./prompt-step.js";
import {
  buildNonLiveQuoteNotice,
  extractQuoteStatusSummary,
  quoteSymbolKey,
} from "./quote-freshness.js";

/** Custom message type of the non-live option quote notice (also its visible label). */
export const OPTION_QUOTE_NOTICE_TYPE = "Option quote notice";

/**
 * The non-live quote notice owed for the latest user turn, or undefined when
 * none is owed. Nothing is owed once a notice already follows the latest user
 * message, so retries, repeated settle boundaries, and reloads never duplicate
 * it. Otherwise the turn is judged by {@link quoteNoticeForRun}.
 */
export function quoteNoticeForTurn(
  entries: readonly SessionEntry[],
  now: Date = new Date(),
): string | undefined {
  const userIndex = latestUserMessageIndex(entries);
  const turn = entries.slice(userIndex + 1);
  if (turn.some(isQuoteNotice)) return undefined;
  const before = userIndex < 0 ? [] : entries.slice(0, userIndex);
  return quoteNoticeForRun(before, captureToolEvidence([...turn]), now);
}

/**
 * The non-live quote notice owed for a run (a free-form turn or a whole
 * workflow run), or undefined. Derived only from option-chain tool results,
 * never from the model's wording:
 *
 * - Chains the run fetched (`fetched`) are judged as fetched.
 * - For each symbol the run is routed to but fetched no chain for, the latest
 *   earlier chain for that symbol is carried forward, revalidated against the
 *   current session: a chain that was live when fetched is not live once the
 *   regular session has ended. A run that refetches one symbol and reuses
 *   another's earlier chain is judged by both.
 *
 * `before` is the session branch up to the run's first user message; its
 * route context (the last entry group before that message) names the run's
 * symbols.
 */
export function quoteNoticeForRun(
  before: readonly SessionEntry[],
  fetched: readonly EvidenceRecord[],
  now: Date = new Date(),
): string | undefined {
  const current = fetched.filter(hasQuoteStatus);
  const fetchedKeys = new Set(current.flatMap(chainSymbolKey));
  const missing = new Set(
    [...routedSymbols(before)].map(quoteSymbolKey).filter((key) => !fetchedKeys.has(key)),
  );
  const carried = earlierChainEvidence(before, missing);
  const evidence = [...current, ...revalidateForSession(carried, currentOptionsSession(now), now)];
  return evidence.length > 0 ? buildNonLiveQuoteNotice(evidence) : undefined;
}

export function isQuoteNotice(entry: SessionEntry): boolean {
  return (
    entry.type === "custom_message" &&
    (entry as { customType?: unknown }).customType === OPTION_QUOTE_NOTICE_TYPE
  );
}

function latestUserMessageIndex(entries: readonly SessionEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") return i;
  }
  return -1;
}

function hasQuoteStatus(record: EvidenceRecord): boolean {
  return extractQuoteStatusSummary(record.value) !== undefined;
}

/**
 * Symbols the router resolved for the run: the route-context entry at the end
 * of `before`, with no user or assistant message after it. A run whose routing
 * wrote no route context (for example a router failure) has none, so an
 * earlier turn's context is never reused.
 */
function routedSymbols(before: readonly SessionEntry[]): Set<string> {
  for (let i = before.length - 1; i >= 0; i--) {
    const entry = before[i] as { type: string; customType?: unknown; data?: unknown };
    // Pi records the turn's system prompt between the route context and the
    // user message; any other message belongs to an earlier turn.
    if (entry.type === "message") {
      const role = (entry as { message?: { role?: unknown } }).message?.role;
      if (role !== "system") break;
      continue;
    }
    if (entry.type !== "custom" || entry.customType !== "opencandle-route-context") continue;
    const entities = asRecord(asRecord(entry.data).entities);
    const symbols = Array.isArray(entities.symbols) ? entities.symbols : [];
    return new Set(symbols.filter((s): s is string => typeof s === "string"));
  }
  return new Set();
}

/** Comparison keys of the chain symbol a captured evidence record reports, if any. */
function chainSymbolKey(record: EvidenceRecord): string[] {
  const symbol = extractQuoteStatusSummary(record.value)?.symbol;
  return symbol ? [quoteSymbolKey(symbol)] : [];
}

/**
 * For each symbol key in `keys`, the chain evidence from the most recent
 * earlier turn that fetched an option chain for that symbol. Symbols may
 * resolve to different turns.
 */
function earlierChainEvidence(
  earlier: readonly SessionEntry[],
  keys: ReadonlySet<string>,
): EvidenceRecord[] {
  const remaining = new Set(keys);
  const evidence: EvidenceRecord[] = [];
  for (let end = earlier.length; end > 0 && remaining.size > 0; ) {
    const start = latestUserMessageIndex(earlier.slice(0, end)) + 1;
    const chains = captureToolEvidence(earlier.slice(start, end)).filter(hasQuoteStatus);
    const found = new Set<string>();
    for (const record of chains) {
      const [key] = chainSymbolKey(record);
      if (key === undefined || !remaining.has(key)) continue;
      evidence.push(record);
      found.add(key);
    }
    for (const key of found) remaining.delete(key);
    end = start - 1;
  }
  return evidence;
}

type OptionsSession = "pre_market" | "regular" | "after_hours" | "closed";

function currentOptionsSession(now: Date): OptionsSession {
  switch (classifyMarketStatusAt(now)) {
    case "pre_market":
      return "pre_market";
    case "open":
      return "regular";
    case "after_close":
    case "closed_after_hours":
      return "after_hours";
    default:
      return "closed";
  }
}

/**
 * Restate carried chain evidence as of the current session: quotes that were
 * live when fetched are carried over from the last regular session once that
 * session has ended, or once the chain was fetched on an earlier ET day.
 */
function revalidateForSession(
  records: readonly EvidenceRecord[],
  session: OptionsSession,
  now: Date,
): EvidenceRecord[] {
  const today = etDate(now);
  return records.map((record) => {
    const value = asRecord(record.value);
    const status = asRecord(value.quoteStatus);
    const fetchedAt = asRecord(value.freshness).fetchedAt;
    const fetched = typeof fetchedAt === "string" ? new Date(fetchedAt) : undefined;
    // Unknown fetch time is treated as expired rather than live.
    const sameSession =
      session === "regular" &&
      fetched !== undefined &&
      !Number.isNaN(fetched.getTime()) &&
      etDate(fetched) === today;
    let bidAskState = status.bidAskState;
    if (!sameSession && bidAskState === "live_quotes") bidAskState = "last_session_quotes";
    if (!sameSession && bidAskState === "live_zero_bid_ask") {
      bidAskState = "closed_market_or_stale_quotes";
    }
    return {
      ...record,
      value: { ...value, quoteStatus: { ...status, marketSession: session, bidAskState } },
    };
  });
}

function etDate(date: Date): string {
  return localDateTimeParts(date, "America/New_York").date;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
