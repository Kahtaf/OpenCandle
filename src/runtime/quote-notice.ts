import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { classifyMarketStatusAt, localDateTimeParts } from "../infra/market-calendar.js";
import type { EvidenceRecord } from "./evidence.js";
import { captureToolEvidence } from "./prompt-step.js";
import { buildNonLiveQuoteNotice, extractQuoteStatusSummary } from "./quote-freshness.js";

/** Custom message type of the non-live option quote notice (also its visible label). */
export const OPTION_QUOTE_NOTICE_TYPE = "Option quote notice";

/**
 * The non-live quote notice owed for the latest user turn, or undefined when
 * none is owed. Derived only from option-chain tool results, never from the
 * model's wording:
 *
 * - Chains the turn fetched are judged as fetched.
 * - For each symbol the turn is routed to but fetched no chain for, the latest
 *   earlier chain for that symbol is carried forward, revalidated against the
 *   current session: a chain that was live when fetched is not live once the
 *   regular session has ended. A follow-up that refetches one symbol and
 *   reuses another's earlier chain is judged by both.
 * - Nothing is owed once a notice already follows the latest user message, so
 *   retries, repeated settle boundaries, and reloads never duplicate it.
 */
export function quoteNoticeForTurn(
  entries: readonly SessionEntry[],
  now: Date = new Date(),
): string | undefined {
  const start = latestUserMessageIndex(entries) + 1;
  const turn = entries.slice(start);
  if (turn.some(isQuoteNotice)) return undefined;
  const current = captureToolEvidence([...turn]).filter(hasQuoteStatus);
  const fetched = fetchedChainSymbols(turn);
  const missing = new Set(
    [...routedSymbols(entries, start - 1)].filter((symbol) => !fetched.has(symbol)),
  );
  const carried = earlierChainEvidence(entries.slice(0, start), missing);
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
 * Symbols the router resolved for the latest turn: its route-context entry,
 * written just before the latest user message. A turn whose routing wrote no
 * route context (for example a router failure) has none, so an earlier turn's
 * context is never reused.
 */
function routedSymbols(entries: readonly SessionEntry[], userIndex: number): Set<string> {
  for (let i = userIndex - 1; i >= 0; i--) {
    const entry = entries[i] as { type: string; customType?: unknown; data?: unknown };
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
    return new Set(
      symbols.filter((s): s is string => typeof s === "string").map((s) => s.toUpperCase()),
    );
  }
  return new Set();
}

/** Upper-cased symbol of a tool result, or undefined for any other entry. */
function toolResultSymbol(entry: SessionEntry): string | undefined {
  if (entry.type !== "message" || entry.message.role !== "toolResult") return undefined;
  const symbol = asRecord((entry.message as { details?: unknown }).details).symbol;
  return typeof symbol === "string" ? symbol.toUpperCase() : undefined;
}

function isToolResult(entry: SessionEntry): boolean {
  return entry.type === "message" && entry.message.role === "toolResult";
}

/** Symbols whose option chain, with a quote status, was fetched in `turn`. */
function fetchedChainSymbols(turn: readonly SessionEntry[]): Set<string> {
  const symbols = new Set<string>();
  for (const entry of turn) {
    const symbol = toolResultSymbol(entry);
    if (symbol === undefined || entry.type !== "message") continue;
    const message = entry.message as { details?: unknown; content?: unknown };
    if (extractQuoteStatusSummary(message.details ?? message.content) !== undefined) {
      symbols.add(symbol);
    }
  }
  return symbols;
}

/**
 * For each of `symbols`, the chain evidence from the most recent earlier turn
 * that fetched an option chain for that symbol. Symbols may resolve to
 * different turns.
 */
function earlierChainEvidence(
  earlier: readonly SessionEntry[],
  symbols: ReadonlySet<string>,
): EvidenceRecord[] {
  const remaining = new Set(symbols);
  const evidence: EvidenceRecord[] = [];
  for (let end = earlier.length; end > 0 && remaining.size > 0; ) {
    const start = latestUserMessageIndex(earlier.slice(0, end)) + 1;
    const turn = earlier.slice(start, end);
    for (const symbol of [...remaining]) {
      const found = captureToolEvidence(
        turn.filter((entry) => !isToolResult(entry) || toolResultSymbol(entry) === symbol),
      ).filter(hasQuoteStatus);
      if (found.length === 0) continue;
      evidence.push(...found);
      remaining.delete(symbol);
    }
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
