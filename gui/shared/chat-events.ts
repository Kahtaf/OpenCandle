import type { CustomMessageEntry } from "@earendil-works/pi-coding-agent";

export type ChatRole = "user" | "assistant" | "system";

export interface MessageTextContent {
  type: "text";
  text: string;
}

export interface MessageToolContent {
  type: "tool";
  toolCallId: string;
}

export interface MessageImageContent {
  type: "image";
  url?: string;
  data?: string;
  mimeType?: string;
  alt?: string;
}

export type MessageContent = MessageTextContent | MessageToolContent | MessageImageContent;

export interface MessageAttachmentChip {
  kind: string;
  label: string;
}

export interface ToolOutput {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  details?: unknown;
  isError?: boolean;
  source?: string;
}

export interface ToolError {
  message: string;
  code?: string;
  details?: unknown;
}

export interface RunError {
  message: string;
  code?: string;
  details?: unknown;
}

export interface Usage {
  input?: number;
  output?: number;
  totalTokens?: number;
  cost?: unknown;
}

interface ChatEventBase {
  sessionId: string;
  seq: number;
}

interface RunScopedChatEventBase extends ChatEventBase {
  runId: string;
}

interface RunBoundaryChatEventBase extends RunScopedChatEventBase {
  /**
   * The latest entry in the session file when this event was sent. An attached
   * terminal uses it to tell this run's entries from the ones around it.
   */
  lastEntryId?: string;
}

export type ChatEvent =
  | ({ type: "run.started" } & RunBoundaryChatEventBase)
  | ({ type: "thinking.delta"; text: string } & RunScopedChatEventBase)
  | ({ type: "thinking.completed"; text?: string } & RunScopedChatEventBase)
  | ({ type: "message.created"; messageId: string; role: ChatRole; runId?: string } & ChatEventBase)
  | ({ type: "message.delta"; messageId: string; text: string; runId?: string } & ChatEventBase)
  | ({
      type: "message.completed";
      messageId: string;
      content: MessageContent[];
      attachments?: MessageAttachmentChip[];
      runId?: string;
    } & ChatEventBase)
  | ({
      type: "custom.message";
      messageId: string;
      customType: string;
      content: MessageContent[];
      details?: unknown;
    } & ChatEventBase)
  | ({
      type: "tool.started";
      toolCallId: string;
      messageId: string;
      name: string;
      input: unknown;
      runId?: string;
    } & ChatEventBase)
  | ({
      type: "tool.delta";
      toolCallId: string;
      /** The tool's name, which tells apart calls that share an id. */
      name?: string;
      chunk: unknown;
      runId?: string;
    } & ChatEventBase)
  | ({
      type: "tool.completed";
      toolCallId: string;
      name?: string;
      output: ToolOutput;
      runId?: string;
    } & ChatEventBase)
  | ({
      type: "tool.failed";
      toolCallId: string;
      name?: string;
      error: ToolError;
      runId?: string;
    } & ChatEventBase)
  | ({ type: "run.completed"; usage?: Usage } & RunBoundaryChatEventBase)
  | ({ type: "run.failed"; error: RunError } & RunBoundaryChatEventBase)
  | ({ type: "session.updated"; title?: string; updatedAt: string } & ChatEventBase);

export interface RenderMessage {
  id: string;
  sessionId?: string;
  role: ChatRole;
  status: "streaming" | "completed";
  content: MessageContent[];
  text: string;
  attachments?: MessageAttachmentChip[];
  customType?: string;
  details?: unknown;
}

export interface RenderToolCall {
  /**
   * The card's id, unique in its chat. The first call with a provider id keeps
   * it; the nth gets `<id>#<n>`, so the id is the same live and on reload.
   */
  id: string;
  /** The provider's tool-call id, which some providers leave empty or reuse across turns. */
  toolCallId: string;
  sessionId?: string;
  messageId: string;
  name: string;
  input: unknown;
  status: "queued" | "running" | "completed" | "failed";
  chunks: unknown[];
  output?: ToolOutput;
  error?: ToolError;
}

export interface RenderThinking {
  runId: string;
  sessionId?: string;
  status: "streaming" | "completed";
  text: string;
}

export interface ChatRunState {
  id: string;
  sessionId?: string;
  status: "running" | "completed" | "failed";
  usage?: Usage;
  error?: RunError;
}

export interface ChatRenderState {
  lastSeq: number;
  seenSeq: Set<string>;
  lastSeqBySession: Map<string, number>;
  messages: RenderMessage[];
  messageById: Map<string, RenderMessage>;
  tools: Map<string, RenderToolCall>;
  runs: Map<string, ChatRunState>;
  thinking: Map<string, RenderThinking>;
  session?: { id: string; title?: string; updatedAt?: string };
  gaps: Array<{ expected: number; received: number }>;
}

export function createChatRenderState(): ChatRenderState {
  return {
    lastSeq: 0,
    seenSeq: new Set(),
    lastSeqBySession: new Map(),
    messages: [],
    messageById: new Map(),
    tools: new Map(),
    runs: new Map(),
    thinking: new Map(),
    gaps: [],
  };
}

/**
 * The open call a tool result with this id belongs to, from open calls in call
 * order. A provider can leave ids empty or reuse them across turns, so the
 * result goes to the newest reply that still waits on that id and tool name,
 * and within one reply to its first such call, since Pi writes results in call
 * order. A result without a name, or whose name no open call has, pairs by id.
 */
export function openCallForResult<
  T extends { toolCallId: string; messageId: string; name?: string },
>(openCalls: T[], toolCallId: string, name?: string): T | undefined {
  const sameId = openCalls.filter((call) => call.toolCallId === toolCallId);
  const sameName = name === undefined ? [] : sameId.filter((call) => call.name === name);
  const candidates = sameName.length > 0 ? sameName : sameId;
  const newest = candidates.at(-1);
  return candidates.find((call) => call.messageId === newest?.messageId);
}

/** A Pi custom message, as a session entry or as a live `role: "custom"` message. */
export interface CustomMessageSource {
  customType: string;
  content: CustomMessageEntry["content"];
  details?: unknown;
}

/** The one transcript mapping for custom messages, shared by the live and reload paths. */
export function customMessageEvent(
  source: CustomMessageSource,
  messageId: string,
): Omit<Extract<ChatEvent, { type: "custom.message" }>, "seq" | "sessionId"> {
  return {
    type: "custom.message",
    messageId,
    customType: source.customType || "custom",
    content: [{ type: "text", text: customMessageText(source.content) }],
    details: source.details,
  };
}

function customMessageText(content: CustomMessageEntry["content"]): string {
  if (typeof content === "string") return content;
  return content.map((part) => (part.type === "text" ? part.text : "")).join("");
}
