import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { redactSecretText } from "../infra/secret-redaction.js";
import { listAllProviders } from "../onboarding/providers.js";
import { classifyToolOutcome } from "./evidence.js";
import { EVIDENCE_GAP_NOTICE_TYPE } from "./evidence-gap-notice.js";

/**
 * One provider call's outcome inside a tool call. Only outages are failures:
 * a symbol the provider rejected or a missing local setup records nothing.
 */
export interface ProviderOutcome {
  provider: string;
  status: "ok" | "rate_limited" | "unavailable";
  reason?: string;
}

/** Custom entry type of a tool call's provider outcomes, when a provider failed. */
export const PROVIDER_OUTCOMES_TYPE = "opencandle-provider-outcomes";

/** Persisted provider outcomes of one tool call. */
export interface ProviderOutcomeEntry {
  toolCallId: string;
  toolName: string;
  /** Whether the tool call still returned data (a fallback provider or cache served it). */
  served: boolean;
  outcomes: ProviderOutcome[];
  /** Outcomes dropped to bound the entry's size. */
  omitted?: number;
}

const MAX_OUTCOMES = 16;
const MAX_REASON_LENGTH = 160;

/**
 * Provider outcomes of the tool call currently executing. Tools call
 * providers through `wrapProvider`, which records each outcome here, so the
 * tool adapter knows which provider failed without parsing tool prose.
 */
const outcomeStorage = new AsyncLocalStorage<ProviderOutcome[]>();

/** Run `fn` collecting the provider outcomes it records into `log`. */
export function runWithProviderOutcomeLog<T>(log: ProviderOutcome[], fn: () => T): T {
  return outcomeStorage.run(log, fn);
}

/** Record a provider outcome for the current tool call, if one is being logged. */
export function recordProviderOutcome(outcome: ProviderOutcome): void {
  outcomeStorage
    .getStore()
    ?.push(
      outcome.reason === undefined ? outcome : { ...outcome, reason: boundReason(outcome.reason) },
    );
}

/**
 * The entry to persist for a finished tool call, or undefined when no provider
 * failed. `result` is the tool's result, or undefined when the tool threw. A
 * call is served when its result still carries usable structured details,
 * which is how a fallback provider, cache, or stale-cache serve looks.
 */
export function providerOutcomeEntry(
  toolCallId: string,
  toolName: string,
  outcomes: readonly ProviderOutcome[],
  result: unknown,
): ProviderOutcomeEntry | undefined {
  if (!outcomes.some((outcome) => outcome.status !== "ok")) return undefined;
  const kept = outcomes
    .slice(0, MAX_OUTCOMES)
    .map((outcome) =>
      outcome.reason === undefined ? outcome : { ...outcome, reason: boundReason(outcome.reason) },
    );
  return {
    toolCallId,
    toolName,
    served: result !== undefined && classifyToolOutcome(result, false, toolName) === "ok",
    outcomes: kept,
    ...(outcomes.length > kept.length ? { omitted: outcomes.length - kept.length } : {}),
  };
}

/**
 * The fixed evidence-gap notice owed for the latest user turn, or undefined.
 * Built only from this turn's provider outcome entries: one sentence per
 * provider that left a tool call with no data. Nothing is owed once an
 * evidence-gap notice (this one or a workflow's) follows the latest user
 * message, so retries, repeated settle boundaries, and reloads never
 * duplicate it.
 */
export function providerGapNoticeForTurn(entries: readonly SessionEntry[]): string | undefined {
  const turn = entries.slice(latestUserMessageIndex(entries) + 1);
  if (turn.some(isEvidenceGapNotice)) return undefined;

  const byProvider = new Map<string, { calls: number; statuses: Set<string> }>();
  for (const entry of turn) {
    if (entry.type !== "custom" || entry.customType !== PROVIDER_OUTCOMES_TYPE) continue;
    const data = asRecord(entry.data);
    if (data.served !== false || !Array.isArray(data.outcomes)) continue;
    const failed = new Map<string, Set<string>>();
    for (const outcome of data.outcomes.map(asRecord)) {
      if (typeof outcome.provider !== "string") continue;
      if (outcome.status !== "rate_limited" && outcome.status !== "unavailable") continue;
      const statuses = failed.get(outcome.provider) ?? new Set<string>();
      statuses.add(outcome.status);
      failed.set(outcome.provider, statuses);
    }
    for (const [provider, statuses] of failed) {
      const item = byProvider.get(provider) ?? { calls: 0, statuses: new Set<string>() };
      item.calls += 1;
      for (const status of statuses) item.statuses.add(status);
      byProvider.set(provider, item);
    }
  }
  if (byProvider.size === 0) return undefined;

  const sentences = [...byProvider]
    .map(([provider, item]) => ({ name: providerDisplayName(provider), ...item }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, calls, statuses }) => {
      const reason = [
        ...(statuses.has("rate_limited") ? ["rate limited"] : []),
        ...(statuses.has("unavailable") ? ["unavailable"] : []),
      ].join(" or ");
      const requests = calls === 1 ? "1 request" : `${calls} requests`;
      const those = calls === 1 ? "that request" : "those requests";
      return `${name} returned no data for ${requests} this turn (${reason}), so no figure for ${those} came from ${name}.`;
    });
  return `Evidence gap: ${sentences.join(" ")}`;
}

function boundReason(reason: string): string {
  const redacted = redactSecretText(reason);
  return redacted.length > MAX_REASON_LENGTH
    ? `${redacted.slice(0, MAX_REASON_LENGTH - 3)}...`
    : redacted;
}

function providerDisplayName(provider: string): string {
  return (
    listAllProviders().find((descriptor) => descriptor.id === provider)?.displayName ?? provider
  );
}

function latestUserMessageIndex(entries: readonly SessionEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") return i;
  }
  return -1;
}

function isEvidenceGapNotice(entry: SessionEntry): boolean {
  return (
    entry.type === "custom_message" &&
    (entry as { customType?: unknown }).customType === EVIDENCE_GAP_NOTICE_TYPE
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
