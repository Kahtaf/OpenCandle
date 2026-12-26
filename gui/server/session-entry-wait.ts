import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface PollOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface WaitForSessionTurnSettlementOptions extends PollOptions {
  idleGraceMs?: number;
}

export interface SessionRunStatus {
  isStreaming: boolean;
  pendingMessageCount: number;
  /** A workflow runner that may still send this session another prompt. */
  workflowActive?: boolean;
  /**
   * Monotonic activity signal (e.g. a session-event counter). A single long
   * model generation keeps isStreaming/pendingMessageCount frozen for its
   * whole duration; this token is what distinguishes it from a hung run.
   */
  progressToken?: number;
}

export interface UnresolvedToolCall {
  id: string;
  name: string;
}

export async function waitForNewEntryId(
  getIds: () => string[],
  previousIds: Set<string>,
  options: PollOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const intervalMs = options.intervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;

  while (!getIds().some((id) => !previousIds.has(id)) && Date.now() < deadline) {
    await delay(intervalMs);
  }
  if (!getIds().some((id) => !previousIds.has(id))) {
    throw new Error("Timed out waiting for a new session entry");
  }
}

export async function waitForSessionTurnSettlement(
  getStatus: () => SessionRunStatus,
  options: WaitForSessionTurnSettlementOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 25;
  const idleGraceMs = options.idleGraceMs ?? 250;
  // timeoutMs bounds STALL, not total runtime: a live workflow run (e.g.
  // /analyze) stays active for minutes while its status keeps changing, and
  // capping total runtime failed those runs mid-workflow with
  // "Timed out waiting for the session turn to settle". A hung session stops
  // changing status entirely, which is what the deadline must catch.
  let lastProgressAt = Date.now();
  let lastSignature: string | undefined;
  let idleSince: number | undefined;

  while (true) {
    const status = getStatus();
    const signature = `${status.isStreaming}:${status.pendingMessageCount}:${status.progressToken ?? 0}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      lastProgressAt = Date.now();
    }
    const active =
      status.isStreaming || status.pendingMessageCount > 0 || status.workflowActive === true;

    if (active) {
      idleSince = undefined;
      if (Date.now() - lastProgressAt >= timeoutMs) {
        throw new Error("Timed out waiting for the session turn to settle");
      }
      await delay(intervalMs);
      continue;
    }

    idleSince ??= Date.now();
    if (Date.now() - idleSince >= idleGraceMs) {
      return;
    }

    await delay(intervalMs);
  }
}

/**
 * Await an already-created `wait` promise, but reject if the observed
 * progress token stops advancing for `timeoutMs`. This mirrors
 * waitForSessionTurnSettlement's stall semantics (bounds stall, not total
 * runtime) for callers that must not hold a writer lock forever behind a
 * hung session, while still letting a healthy long workflow that keeps
 * emitting session events finish.
 */
export async function waitWithStallGuard(
  wait: Promise<void>,
  getProgressToken: () => number,
  options: PollOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 250;
  let finished = false;
  const tracked = wait.finally(() => {
    finished = true;
  });
  let lastToken = getProgressToken();
  let lastProgressAt = Date.now();

  const stallWatch = (async () => {
    while (!finished) {
      await delay(intervalMs);
      if (finished) return;
      const token = getProgressToken();
      if (token !== lastToken) {
        lastToken = token;
        lastProgressAt = Date.now();
        continue;
      }
      if (Date.now() - lastProgressAt >= timeoutMs) {
        throw new Error("Timed out waiting for the session to settle");
      }
    }
  })();

  await Promise.race([tracked, stallWatch]);
}

export function findUnresolvedToolCalls(entries: SessionEntry[]): UnresolvedToolCall[] {
  const latestAssistantIndex = latestAssistantToolUseIndex(entries);
  if (latestAssistantIndex === -1) return [];

  const assistant = asMessage(entries[latestAssistantIndex]);
  // Pi never executes the tool calls of a reply that ended in an abort or
  // error (e.g. Stop while the model streamed a tool call), so no result will
  // ever arrive for them.
  if (assistant?.stopReason === "aborted" || assistant?.stopReason === "error") return [];
  const calls = toolCallsFromContent(assistant?.content);
  if (calls.length === 0) return [];

  // A provider can leave ids empty ("") or repeat them, so each result
  // settles one call with its id, in call order.
  const unresolved = [...calls];
  for (const entry of entries.slice(latestAssistantIndex + 1)) {
    const message = asMessage(entry);
    if (message?.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const index = unresolved.findIndex((call) => call.id === message.toolCallId);
    if (index !== -1) unresolved.splice(index, 1);
  }
  return unresolved;
}

export async function waitForResolvedToolCalls(
  getEntries: () => SessionEntry[],
  options: PollOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const intervalMs = options.intervalMs ?? 25;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (findUnresolvedToolCalls(getEntries()).length === 0) return;
    await delay(intervalMs);
  }

  const unresolved = findUnresolvedToolCalls(getEntries());
  if (unresolved.length > 0) {
    throw new Error(
      `Timed out waiting for tool results: ${unresolved.map((call) => call.name).join(", ")}`,
    );
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function latestAssistantToolUseIndex(entries: SessionEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index--) {
    const message = asMessage(entries[index]);
    if (message?.role === "assistant") {
      if (toolCallsFromContent(message.content).length > 0) return index;
      if (message.stopReason === "stop") return -1;
    }
    if (message?.role === "user") return -1;
  }
  return -1;
}

function asMessage(entry: SessionEntry | undefined): Record<string, unknown> | undefined {
  if (entry?.type !== "message") return undefined;
  const message = (entry as { message?: unknown }).message;
  return typeof message === "object" && message !== null && !Array.isArray(message)
    ? (message as Record<string, unknown>)
    : undefined;
}

function toolCallsFromContent(content: unknown): UnresolvedToolCall[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((part): UnresolvedToolCall[] => {
    if (typeof part !== "object" || part === null || Array.isArray(part)) return [];
    const record = part as Record<string, unknown>;
    if (record.type !== "toolCall") return [];
    // "" is a real id: Pi's openai-completions adapter gives it to calls a server left unnamed.
    if (typeof record.id !== "string") return [];
    const name = typeof record.name === "string" ? record.name : "tool";
    return [{ id: record.id, name }];
  });
}
