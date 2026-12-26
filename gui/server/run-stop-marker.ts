import type { Message } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/**
 * Durable record that the user pressed Stop on a GUI run. A Stop that lands
 * while a tool is executing lets the tool finish, and the next model request
 * then fails with an abort-shaped error persisted as `stopReason: "error"`
 * (not `"aborted"`). The marker names exactly those assistant entries so the
 * transcript renders them as Stopped. Genuine provider aborts and timeouts
 * the user did not initiate carry no marker and stay model failures.
 */
export const RUN_STOPPED_CUSTOM_TYPE = "opencandle-run-stopped";

export interface RunStoppedMarkerData {
  actionId: string;
  prompt: string;
  assistantEntryIds: string[];
}

// Abort errors from fetch/AbortController and the pi-ai adapters:
// "This operation was aborted", "Request aborted", "AbortError", ...
const ABORT_SHAPED_ERROR = /\babort(?:ed|error)?\b/i;

export function isAbortShapedAssistantError(message: Message): boolean {
  if (message.role !== "assistant" || message.stopReason !== "error") return false;
  const errorMessage = (message as { errorMessage?: unknown }).errorMessage;
  return typeof errorMessage === "string" && ABORT_SHAPED_ERROR.test(errorMessage);
}

/** Marker data for a stopped run from the entries that run appended. */
export function buildRunStoppedMarker(
  runEntries: readonly SessionEntry[],
  run: { actionId: string; prompt: string },
): RunStoppedMarkerData {
  return {
    actionId: run.actionId,
    prompt: run.prompt,
    assistantEntryIds: runEntries
      .filter(
        (entry) =>
          entry.type === "message" && isAbortShapedAssistantError(entry.message as Message),
      )
      .map((entry) => entry.id),
  };
}

/** Entries that end a turn without an assistant reply. */
const TURN_END_CUSTOM_TYPES: ReadonlySet<string> = new Set([
  RUN_STOPPED_CUSTOM_TYPE,
  "opencandle-run-cancelled",
  "opencandle-model-run-failed",
  "opencandle-model-setup",
]);

/**
 * Whether the last user turn never reached a final reply, a Stop, or a failure
 * notice. With no run in progress, the process running it died.
 */
export function endsInUnfinishedTurn(entries: readonly SessionEntry[]): boolean {
  let unfinished = false;
  // Recorded when an analysis has its synthesis; the step that validates it
  // still follows, or the workflow ends.
  let awaitsValidation = false;
  for (const entry of entries) {
    if (entry.type === "custom" || entry.type === "custom_message") {
      if (TURN_END_CUSTOM_TYPES.has(entry.customType)) unfinished = awaitsValidation = false;
      else if (entry.customType === "opencandle-validation") awaitsValidation = true;
      else if (entry.customType === "opencandle-workflow-complete") awaitsValidation = false;
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message as Message;
    if (message.role === "user") {
      unfinished = true;
      awaitsValidation = false;
    }
    // A reply that calls tools is not the last one. That also leaves a tool
    // the user ran from the GUI after a finished turn out of it.
    else if (message.role === "assistant" && message.stopReason !== "toolUse") unfinished = false;
  }
  return unfinished || awaitsValidation;
}

/**
 * Assistant entry ids a recorded user Stop covers, mapped to the stopped
 * run's original prompt (for Retry). Only abort-shaped errors qualify.
 */
export function userStoppedAssistantEntries(
  entries: readonly SessionEntry[],
): Map<string, string | null> {
  const stoppedIds = new Map<string, string | null>();
  for (const entry of entries) {
    if (entry.type !== "custom") continue;
    const custom = entry as { customType?: unknown; data?: unknown };
    if (custom.customType !== RUN_STOPPED_CUSTOM_TYPE) continue;
    const data = (custom.data ?? {}) as Partial<RunStoppedMarkerData>;
    const prompt = typeof data.prompt === "string" && data.prompt.trim() ? data.prompt : null;
    for (const id of Array.isArray(data.assistantEntryIds) ? data.assistantEntryIds : []) {
      if (typeof id === "string") stoppedIds.set(id, prompt);
    }
  }
  if (stoppedIds.size === 0) return stoppedIds;
  for (const entry of entries) {
    if (!stoppedIds.has(entry.id)) continue;
    if (entry.type !== "message" || !isAbortShapedAssistantError(entry.message as Message)) {
      stoppedIds.delete(entry.id);
    }
  }
  return stoppedIds;
}
