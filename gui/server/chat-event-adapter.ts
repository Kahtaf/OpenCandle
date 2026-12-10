import type { Message, TextContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { EMPTY_ASSISTANT_RESPONSE_MESSAGE } from "../../src/pi/assistant-response-guard.js";
import {
  type ChatEvent,
  type CustomMessageSource,
  customMessageEvent,
  type MessageContent,
  openCallForResult,
  type ToolOutput,
} from "../shared/chat-events.js";
import { normalizeToolOutput } from "../shared/tool-output.js";
import { RUN_STOPPED_CUSTOM_TYPE, userStoppedAssistantEntries } from "./run-stop-marker.js";

export interface SessionEventOptions {
  sessionId: string;
  title?: string;
  updatedAt?: string;
  startSeq?: number;
  markUnresolvedToolCalls?: boolean;
}

export function sessionEntriesToChatEvents(
  entries: SessionEntry[],
  options: SessionEventOptions,
): ChatEvent[] {
  let seq = options.startSeq ?? 1;
  const events: ChatEvent[] = [];
  // Calls still waiting on a result, in call order.
  const openToolCalls: Array<{ toolCallId: string; messageId: string; name: string }> = [];
  const assistantErrorsWithExplicitFailure = supersededAssistantFailureIds(entries);
  const recoveredEmptyReplies = recoveredEmptyReplyIds(entries);
  // Abort-shaped error replies from runs the user stopped (durable marker).
  const userStoppedAssistants = userStoppedAssistantEntries(entries);
  // Set by an opencandle-user-input marker: the user's words before a workflow
  // transform expanded the turn. The next user message renders this instead.
  let pendingOriginalInput: string | null = null;
  let pendingOriginalAttachments: Array<{ kind: string; label: string }> = [];
  let lastEntryWasUserMessage = false;
  let lastUserCompletedEventIndex: number | null = null;
  let lastRetryPrompt: string | null = null;
  // Whether the current user turn already ends in a Stopped or failure notice.
  let turnHasTerminalNotice = false;
  const workflowSteps = workflowStepMetadata(entries);
  const updatedAt = options.updatedAt ?? entries.at(-1)?.timestamp ?? new Date().toISOString();

  events.push({
    type: "session.updated",
    sessionId: options.sessionId,
    title: options.title,
    updatedAt,
    seq: seq++,
  });

  for (const entry of entries) {
    if (isOriginalInputEntry(entry)) {
      const originalInput = originalInputText(entry);
      const originalAttachments = originalInputAttachments(entry);
      if (lastEntryWasUserMessage && lastUserCompletedEventIndex != null) {
        applyOriginalInput(events[lastUserCompletedEventIndex], originalInput, originalAttachments);
      } else {
        pendingOriginalInput = originalInput;
        pendingOriginalAttachments = originalAttachments;
      }
      lastEntryWasUserMessage = false;
      continue;
    }

    if (entry.type === "custom_message") {
      lastEntryWasUserMessage = false;
      const notice = parseCustomMessageEntry(entry);
      if (
        notice.customType === "opencandle-model-run-failed" ||
        notice.customType === "opencandle-run-cancelled"
      ) {
        turnHasTerminalNotice = true;
      }
      events.push({
        ...customMessageEvent(notice, entry.id),
        sessionId: options.sessionId,
        seq: seq++,
      });
      continue;
    }

    // Durable cancelled-turn marker from the extension input hook. Without
    // this mapping `entry.type === "custom"` is dropped and a stopped turn
    // would leave no transcript trace to pair with the terminal run.failed.
    // The early input hook handled the turn before Pi wrote a user message, so
    // replay the original prompt from the marker as a stable user bubble before
    // the stopped notice; otherwise the user's words vanish on reload.
    if (isCustomEntry(entry, "opencandle-run-cancelled")) {
      lastEntryWasUserMessage = false;
      const details = customEntryData(entry);
      // The marker's `text` is the expanded workflow prompt. When the early
      // input hook recorded the user's own words in an `opencandle-user-input`
      // marker, prefer that original text and attachments, then clear them so
      // they cannot leak onto the next user turn.
      const originalText = pendingOriginalInput ?? stringField(details, "text");
      const originalAttachments = pendingOriginalAttachments;
      pendingOriginalInput = null;
      pendingOriginalAttachments = [];
      if (originalText) {
        const cancelledUserId = `cancelled-user-${entry.id}`;
        events.push({
          type: "message.created",
          sessionId: options.sessionId,
          messageId: cancelledUserId,
          role: "user",
          seq: seq++,
        });
        events.push({
          type: "message.completed",
          sessionId: options.sessionId,
          messageId: cancelledUserId,
          content: [{ type: "text", text: originalText }],
          ...(originalAttachments.length > 0 ? { attachments: originalAttachments } : {}),
          seq: seq++,
        });
      }
      events.push({
        type: "custom.message",
        sessionId: options.sessionId,
        messageId: entry.id,
        customType: "opencandle-run-cancelled",
        content: [{ type: "text", text: "Run stopped before it produced an answer." }],
        // Retry re-sends the user's own words, never the expanded prompt.
        details: originalText ? { ...details, prompt: originalText } : details,
        seq: seq++,
      });
      turnHasTerminalNotice = true;
      continue;
    }

    // A recorded user Stop that no aborted reply carries: the Stop landed
    // while a workflow sat idle between steps, after every tool returned.
    // Without a notice the turn would read as finished.
    if (isCustomEntry(entry, RUN_STOPPED_CUSTOM_TYPE)) {
      lastEntryWasUserMessage = false;
      if (!turnHasTerminalNotice) {
        const prompt = stringField(customEntryData(entry), "prompt") || lastRetryPrompt;
        events.push({
          type: "custom.message",
          sessionId: options.sessionId,
          messageId: `stopped-${entry.id}`,
          customType: "opencandle-run-cancelled",
          content: [{ type: "text", text: "Run stopped before it finished." }],
          details: { reason: "stopped", ...(prompt ? { prompt } : {}) },
          seq: seq++,
        });
        turnHasTerminalNotice = true;
      }
      continue;
    }

    if (entry.type !== "message") {
      lastEntryWasUserMessage = false;
      continue;
    }
    const message = entry.message as Message;
    const messageId = entry.id;

    if (message.role === "user") {
      turnHasTerminalNotice = false;
      const workflowStep = workflowSteps.get(messageId);
      if (!workflowStep || workflowStep.preserveUserTurn) {
        const content = userMessageContent(message.content, pendingOriginalInput);
        events.push({
          type: "message.created",
          sessionId: options.sessionId,
          messageId,
          role: "user",
          seq: seq++,
        });
        const completedEvent: ChatEvent = {
          type: "message.completed",
          sessionId: options.sessionId,
          messageId,
          content,
          ...(pendingOriginalAttachments.length > 0
            ? { attachments: pendingOriginalAttachments }
            : {}),
          seq: seq++,
        };
        events.push(completedEvent);
        lastRetryPrompt = messageText(content).trim() || null;
        lastUserCompletedEventIndex = events.length - 1;
        lastEntryWasUserMessage = true;
      } else {
        lastEntryWasUserMessage = false;
      }
      if (workflowStep) {
        events.push({
          type: "custom.message",
          sessionId: options.sessionId,
          messageId: `workflow-step-${messageId}`,
          customType: "opencandle-workflow-step",
          content: userMessageContent(message.content, null),
          details: workflowStep,
          seq: seq++,
        });
      }
      pendingOriginalInput = null;
      pendingOriginalAttachments = [];
      continue;
    }

    if (message.role === "assistant") {
      lastEntryWasUserMessage = false;
      if (recoveredEmptyReplies.has(messageId)) continue;
      const userStopped = userStoppedAssistants.has(messageId);
      const failure = userStopped ? null : assistantFailure(message);
      if (failure) {
        turnHasTerminalNotice = true;
        if (!assistantErrorsWithExplicitFailure.has(messageId)) {
          events.push({
            type: "custom.message",
            sessionId: options.sessionId,
            messageId: `model-error-${messageId}`,
            customType: "opencandle-model-run-failed",
            content: [{ type: "text", text: failure.message }],
            details: {
              source: "persisted-assistant",
              reason: "model_error",
              provider: failure.provider,
              model: failure.model,
              ...(lastRetryPrompt ? { prompt: lastRetryPrompt } : {}),
            },
            seq: seq++,
          });
        }
        continue;
      }
      // Stop mid answer: Pi keeps the partial reply with stopReason "aborted".
      // Keep any partial text, then mark the turn stopped (with Retry) so a
      // reload never shows it as a complete answer. An empty aborted reply
      // renders only the stopped notice.
      // A Stop during a tool call instead ends in an abort-shaped "error"
      // reply; the run's stop marker (userStopped) says the user caused it.
      const stopped = message.stopReason === "aborted" || userStopped;
      const stoppedRetryPrompt = userStoppedAssistants.get(messageId) ?? lastRetryPrompt;
      if (stopped && !assistantHasVisibleContent(message)) {
        events.push(
          stoppedAssistantEvent(options.sessionId, messageId, false, stoppedRetryPrompt, seq++),
        );
        turnHasTerminalNotice = true;
        continue;
      }
      events.push({
        type: "message.created",
        sessionId: options.sessionId,
        messageId,
        role: "assistant",
        seq: seq++,
      });
      const content: MessageContent[] = [];
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part.type === "text") {
          content.push({ type: "text", text: part.text });
          continue;
        }
        if (part.type === "toolCall") {
          openToolCalls.push({ toolCallId: part.id, messageId, name: part.name });
          content.push({ type: "tool", toolCallId: part.id });
          events.push({
            type: "tool.started",
            sessionId: options.sessionId,
            toolCallId: part.id,
            messageId,
            name: part.name,
            input: part.arguments,
            seq: seq++,
          });
        }
        if (part.type === "image") {
          content.push({ type: "image", url: part.url });
        }
      }
      events.push({
        type: "message.completed",
        sessionId: options.sessionId,
        messageId,
        content,
        seq: seq++,
      });
      if (stopped) {
        events.push(
          stoppedAssistantEvent(options.sessionId, messageId, true, stoppedRetryPrompt, seq++),
        );
        turnHasTerminalNotice = true;
      }
      continue;
    }

    if (message.role === "toolResult") {
      lastEntryWasUserMessage = false;
      const tool = message as ToolResultMessage;
      // "" is a real id: Pi's openai-completions adapter gives it to calls a server left unnamed.
      const toolCallId = tool.toolCallId ?? `tool-${entry.id}`;
      const name = tool.toolName || "tool";
      const call = openCallForResult(openToolCalls, toolCallId, name);
      if (call) {
        openToolCalls.splice(openToolCalls.indexOf(call), 1);
      } else {
        events.push({
          type: "tool.started",
          sessionId: options.sessionId,
          toolCallId,
          messageId,
          name,
          input: inputFromDetails(tool.details),
          seq: seq++,
        });
      }
      events.push({
        type: tool.isError ? "tool.failed" : "tool.completed",
        sessionId: options.sessionId,
        toolCallId,
        name,
        ...(tool.isError
          ? { error: { message: messageText(tool.content), details: tool.details } }
          : { output: toolOutput(tool) }),
        seq: seq++,
      } as ChatEvent);
    }
  }

  if (options.markUnresolvedToolCalls !== false) {
    // Fail each call in the order the reducer pairs these results with them.
    for (let open = openToolCalls.at(-1); open; open = openToolCalls.at(-1)) {
      const call = openCallForResult(openToolCalls, open.toolCallId, open.name) ?? open;
      openToolCalls.splice(openToolCalls.indexOf(call), 1);
      events.push({
        type: "tool.failed",
        sessionId: options.sessionId,
        toolCallId: call.toolCallId,
        name: call.name,
        error: {
          message:
            "Tool call did not finish. The run may have been interrupted before OpenCandle received a tool result.",
          details: { toolName: call.name, reason: "missing_tool_result" },
        },
        seq: seq++,
      });
    }
  }

  return events;
}

// A custom_message line as read from the session file. A corrupt or
// hand-edited line can hold any content, so keep only its text parts.
function parseCustomMessageEntry(entry: SessionEntry): CustomMessageSource {
  const line = entry as { customType?: unknown; content?: unknown; details?: unknown };
  return {
    customType: typeof line.customType === "string" ? line.customType : "custom",
    content: parseCustomMessageContent(line.content),
    details: line.details,
  };
}

function parseCustomMessageContent(content: unknown): string | TextContent[] {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(
    (part): part is TextContent =>
      typeof part === "object" &&
      part !== null &&
      part.type === "text" &&
      typeof part.text === "string",
  );
}

function supersededAssistantFailureIds(entries: SessionEntry[]): Set<string> {
  const paired = new Set<string>();
  let previousFailureId: string | undefined;
  entries.forEach((entry, index) => {
    if (entry.type !== "message") return;
    if (!assistantFailure(entry.message as Message)) {
      previousFailureId = undefined;
      return;
    }
    // Pi persists each automatic provider retry. Show only its last failure,
    // while preserving separate failures across user turns and tool work.
    if (previousFailureId) paired.add(previousFailureId);
    previousFailureId = entry.id;
    const next = entries[index + 1];
    if (
      next?.type === "custom_message" &&
      (next as { customType?: unknown }).customType === "opencandle-model-run-failed"
    ) {
      paired.add(entry.id);
    }
  });
  return paired;
}

// An empty stop reply is no failure when its turn still answered, for example
// when Pi compacts after a silent context overflow and the run goes on.
function recoveredEmptyReplyIds(entries: SessionEntry[]): Set<string> {
  const recovered = new Set<string>();
  let unanswered: string[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as Message;
    if (message.role === "user") unanswered = [];
    if (isEmptyStopReply(message)) unanswered.push(entry.id);
    else if (assistantHasVisibleContent(message)) {
      for (const id of unanswered) recovered.add(id);
      unanswered = [];
    }
  }
  return recovered;
}

function isEmptyStopReply(message: Message): boolean {
  return (
    message.role === "assistant" &&
    message.stopReason === "stop" &&
    !assistantHasVisibleContent(message)
  );
}

function assistantHasVisibleContent(message: Message): boolean {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return false;
  return message.content.some(
    (part) =>
      (part.type === "text" && part.text.trim() !== "") ||
      part.type === "toolCall" ||
      part.type === "image",
  );
}

function stoppedAssistantEvent(
  sessionId: string,
  messageId: string,
  partial: boolean,
  retryPrompt: string | null,
  seq: number,
): ChatEvent {
  return {
    type: "custom.message",
    sessionId,
    messageId: `stopped-${messageId}`,
    customType: "opencandle-run-cancelled",
    content: [
      {
        type: "text",
        text: partial
          ? "Run stopped before it finished its answer."
          : "Run stopped before it produced an answer.",
      },
    ],
    details: { reason: "aborted", ...(retryPrompt ? { prompt: retryPrompt } : {}) },
    seq,
  };
}

function assistantFailure(message: Message): {
  message: string;
  provider?: string;
  model?: string;
} | null {
  if (message.role !== "assistant") return null;
  // An empty stop reply comes from sessions written before the empty-response
  // guard or from a silent context overflow the guard leaves to Pi. Show it
  // as the failure the guard records.
  const emptyAnswer = isEmptyStopReply(message);
  if (message.stopReason !== "error" && !emptyAnswer) return null;
  const failure = message as Message & {
    errorMessage?: unknown;
    provider?: unknown;
    model?: unknown;
  };
  const errorMessage = emptyAnswer
    ? EMPTY_ASSISTANT_RESPONSE_MESSAGE
    : typeof failure.errorMessage === "string" && failure.errorMessage.trim()
      ? failure.errorMessage.trim()
      : "The model run failed before it returned a response.";
  return {
    message: errorMessage,
    ...(typeof failure.provider === "string" ? { provider: failure.provider } : {}),
    ...(typeof failure.model === "string" ? { model: failure.model } : {}),
  };
}

interface WorkflowStepDetails {
  label: string;
  stage: string;
  step: number;
  total: number;
  preserveUserTurn: boolean;
}

interface WorkflowStepCandidate {
  messageId: string;
  stage?: string;
  label?: string;
  preserveUserTurn: boolean;
}

function workflowStepMetadata(entries: SessionEntry[]): Map<string, WorkflowStepDetails> {
  const groups: WorkflowStepCandidate[][] = [];
  let activeGroup: WorkflowStepCandidate[] | null = null;
  let pendingOriginalInput = false;

  for (const [index, entry] of entries.entries()) {
    if (isCustomEntry(entry, "opencandle-workflow")) {
      activeGroup = [];
      groups.push(activeGroup);
      continue;
    }
    if (isOriginalInputEntry(entry)) {
      const previousEntry = entries[index - 1];
      const followsUserMessage =
        previousEntry?.type === "message" && (previousEntry.message as Message).role === "user";
      pendingOriginalInput = !followsUserMessage;
      continue;
    }
    if (entry.type === "message" && (entry.message as Message).role === "user") {
      if (activeGroup) {
        const candidate: WorkflowStepCandidate = {
          messageId: entry.id,
          preserveUserTurn: pendingOriginalInput,
        };
        activeGroup.push(candidate);
      }
      pendingOriginalInput = false;
      continue;
    }
    if (isCustomEntry(entry, "opencandle-analyst-step")) {
      const data = customEntryData(entry);
      const stage = stringField(data, "stage") ?? "analysis";
      assignPendingWorkflowSteps(activeGroup, stage, workflowStepLabel(stage, data));
      continue;
    }
    if (isCustomEntry(entry, "opencandle-validation")) {
      assignPendingWorkflowSteps(activeGroup, "validation", "Validation and synthesis");
      activeGroup = null;
      pendingOriginalInput = false;
      continue;
    }
    if (
      isCustomEntry(entry, "opencandle-workflow-complete") ||
      isCustomEntry(entry, "opencandle-workflow-aborted")
    ) {
      activeGroup = null;
      pendingOriginalInput = false;
    }
  }

  const metadata = new Map<string, WorkflowStepDetails>();
  for (const group of groups) {
    group.forEach((candidate, index) => {
      metadata.set(candidate.messageId, {
        label: candidate.label ?? "Workflow step",
        stage: candidate.stage ?? "workflow",
        step: index + 1,
        total: group.length,
        preserveUserTurn: candidate.preserveUserTurn,
      });
    });
  }
  return metadata;
}

function assignPendingWorkflowSteps(
  group: WorkflowStepCandidate[] | null,
  stage: string,
  label: string,
): void {
  if (!group) return;
  for (let index = group.length - 1; index >= 0; index -= 1) {
    const candidate = group[index];
    if (candidate.stage) continue;
    candidate.stage = stage;
    candidate.label = label;
    return;
  }
}

function workflowStepLabel(stage: string, data: Record<string, unknown>): string {
  const role = stringField(data, "role");
  if (stage.startsWith("analyst_")) {
    return `${sentenceCase(role ?? stage.slice("analyst_".length))} analyst`;
  }
  if (stage === "debate_bull") return "Bull researcher";
  if (stage === "debate_bear") return "Bear researcher";
  if (stage === "debate_rebuttal") return "Debate rebuttal";
  return sentenceCase(stage.replaceAll("_", " "));
}

function sentenceCase(value: string): string {
  const normalized = value.trim().toLowerCase();
  return normalized ? `${normalized[0].toUpperCase()}${normalized.slice(1)}` : "Workflow step";
}

function isCustomEntry(entry: SessionEntry, customType: string): boolean {
  return entry.type === "custom" && (entry as { customType?: unknown }).customType === customType;
}

function customEntryData(entry: SessionEntry): Record<string, unknown> {
  const data = (entry as { data?: unknown }).data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

function stringField(data: Record<string, unknown>, field: string): string | undefined {
  const value = data[field];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function applyOriginalInput(
  event: ChatEvent | undefined,
  originalInput: string | null,
  attachments: Array<{ kind: string; label: string }>,
): void {
  if (event?.type !== "message.completed") return;
  if (originalInput) {
    event.content = userMessageContent(event.content, originalInput);
  }
  if (attachments.length > 0) {
    event.attachments = attachments;
  }
}

export function isOriginalInputEntry(entry: SessionEntry): boolean {
  return (
    entry.type === "custom" &&
    (entry as { customType?: unknown }).customType === "opencandle-user-input"
  );
}

export function originalInputText(entry: SessionEntry): string | null {
  const data = (entry as { data?: { original?: unknown } }).data;
  return typeof data?.original === "string" && data.original.trim().length > 0
    ? data.original
    : null;
}

export function originalInputAttachments(
  entry: SessionEntry,
): Array<{ kind: string; label: string }> {
  const data = (entry as { data?: { attachments?: unknown } }).data;
  if (!Array.isArray(data?.attachments)) return [];
  return data.attachments
    .map((attachment) => {
      if (typeof attachment !== "object" || attachment === null) return null;
      const kind = String((attachment as { kind?: unknown }).kind ?? "").trim();
      const label = String((attachment as { label?: unknown }).label ?? "").trim();
      return kind && label ? { kind, label } : null;
    })
    .filter((attachment): attachment is { kind: string; label: string } => attachment != null);
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
}

function userMessageContent(content: unknown, originalText: string | null): MessageContent[] {
  const parts: MessageContent[] = [{ type: "text", text: originalText ?? messageText(content) }];
  if (!Array.isArray(content)) return parts;
  for (const part of content) {
    if (part?.type !== "image") continue;
    if (typeof part.url === "string") {
      parts.push({ type: "image", url: part.url, alt: imageAlt(part) });
      continue;
    }
    if (typeof part.data === "string" && typeof part.mimeType === "string") {
      parts.push({
        type: "image",
        url: `data:${part.mimeType};base64,${part.data}`,
        data: part.data,
        mimeType: part.mimeType,
        alt: imageAlt(part),
      });
    }
  }
  return parts;
}

function imageAlt(part: unknown): string | undefined {
  return typeof part === "object" &&
    part !== null &&
    "alt" in part &&
    typeof (part as { alt?: unknown }).alt === "string"
    ? (part as { alt: string }).alt
    : undefined;
}

function toolOutput(message: ToolResultMessage): ToolOutput {
  return normalizeToolOutput({
    content: message.content,
    details: message.details,
    isError: message.isError,
  });
}

function inputFromDetails(details: unknown): unknown {
  if (typeof details !== "object" || details === null) return undefined;
  if ("args" in details) return (details as { args?: unknown }).args;
  return undefined;
}
