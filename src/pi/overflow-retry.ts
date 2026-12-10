import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { isEmptyAssistantStop } from "./assistant-response-guard.js";

/**
 * Ask the model once more after Pi compacts a silent context overflow.
 *
 * A provider can accept a prompt larger than the model's window and end with
 * an empty `stop` reply. Pi compacts the session (`session_compact` with
 * `reason: "overflow"`, `willRetry: false`) but does not retry a completed
 * reply, so the user's question goes unanswered. At the settle boundary this
 * hides the empty reply from the model context and requests one more model
 * request. Pi decides what an overflow is; this only reacts to its event.
 * One retry per run: if the retry overflows again or comes back empty, the
 * run settles and the user sees the empty-reply failure with its Retry. The
 * GUI shows that as a card; a terminal user gets one notice line instead of
 * an unexplained empty reply.
 */
export const OVERFLOW_RETRY_FAILED_NOTICE =
  "The reply was empty after the chat overflowed the model's context, even after one retry. Send your question again, or start a new session with /new.";

export function registerOverflowRetry(pi: ExtensionAPI): void {
  let compactedAfterOverflow = false;
  let retried = false;
  let notified = false;

  pi.on("session_compact", async (event) => {
    if (event.reason === "overflow" && !event.willRetry) compactedAfterOverflow = true;
  });

  pi.on("agent_before_settle", async (event, ctx) => {
    const compacted = compactedAfterOverflow;
    compactedAfterOverflow = false;
    if ((!compacted && !retried) || event.outcome !== "completed") return;
    const reply = latestAssistantEntry(ctx.sessionManager.getBranch());
    if (!reply || !isEmptyAssistantStop(reply.message)) return;
    if (retried) {
      if (ctx.hasUI && !notified) ctx.ui.notify(OVERFLOW_RETRY_FAILED_NOTICE, "warning");
      notified = true;
      return;
    }
    retried = true;
    const inContext = event.context.contextEntries.some(
      (entry) => entry.sourceEntry.id === reply.id && entry.messages.length > 0,
    );
    return {
      entries: inContext
        ? [...event.entries, { type: "context_edit", targetId: reply.id, replacement: null }]
        : event.entries,
      continue: true,
    };
  });

  pi.on("agent_settled", async () => {
    compactedAfterOverflow = false;
    retried = false;
    notified = false;
  });
}

function latestAssistantEntry(
  branch: SessionEntry[],
): { id: string; message: AssistantMessage } | undefined {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry.type !== "message") continue;
    if (entry.message.role === "assistant") return { id: entry.id, message: entry.message };
  }
  return undefined;
}
