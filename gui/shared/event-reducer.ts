import {
  type ChatEvent,
  type ChatRenderState,
  createChatRenderState,
  type MessageContent,
  openCallForResult,
  type RenderMessage,
  type RenderToolCall,
} from "./chat-events.js";

export function reduceChatEvents(events: ChatEvent[]): ChatRenderState {
  return [...events]
    .sort((a, b) => (a.sessionId === b.sessionId ? a.seq - b.seq : 0))
    .reduce((state, event) => applyChatEvent(state, event), createChatRenderState());
}

/** Folds one event into `state`, in place. */
function applyChatEvent(state: ChatRenderState, event: ChatEvent): ChatRenderState {
  const eventKey = `${event.sessionId}:${event.seq}`;
  if (state.seenSeq.has(eventKey)) return state;

  state.seenSeq.add(eventKey);

  switch (event.type) {
    case "run.started":
      state.runs.set(scopedId(event.sessionId, event.runId), {
        id: event.runId,
        sessionId: event.sessionId,
        status: "running",
      });
      break;

    case "thinking.delta": {
      const thinking = ensureThinking(state, event.sessionId, event.runId);
      thinking.status = "streaming";
      thinking.text += event.text;
      break;
    }

    case "thinking.completed": {
      const thinking = ensureThinking(state, event.sessionId, event.runId);
      thinking.status = "completed";
      if (event.text !== undefined) thinking.text = event.text;
      break;
    }

    case "message.created":
      ensureMessage(state, event.sessionId, event.messageId, event.role);
      break;

    case "message.delta": {
      const message = ensureMessage(state, event.sessionId, event.messageId, "assistant");
      message.status = "streaming";
      message.text += event.text;
      message.content = [{ type: "text", text: message.text }];
      break;
    }

    case "message.completed": {
      const message = ensureMessage(state, event.sessionId, event.messageId, "assistant");
      message.status = "completed";
      message.content = event.content;
      message.text = contentText(event.content);
      message.attachments = event.attachments;
      break;
    }

    case "custom.message": {
      const message = ensureMessage(state, event.sessionId, event.messageId, "assistant");
      message.status = "completed";
      message.content = event.content;
      message.text = contentText(event.content);
      message.customType = event.customType;
      message.details = event.details;
      break;
    }

    case "tool.started": {
      ensureMessage(state, event.sessionId, event.messageId, "assistant");
      const id = toolCardId(state, event.sessionId, event.toolCallId);
      state.tools.set(scopedId(event.sessionId, id), {
        id,
        toolCallId: event.toolCallId,
        sessionId: event.sessionId,
        messageId: event.messageId,
        name: event.name,
        input: event.input,
        status: "running",
        chunks: [],
      });
      break;
    }

    case "tool.delta": {
      const tool = openTool(state, event.sessionId, event.toolCallId, event.name);
      if (tool) tool.chunks.push(event.chunk);
      break;
    }

    case "tool.completed": {
      const tool = openTool(state, event.sessionId, event.toolCallId, event.name);
      if (tool) {
        tool.status = event.output.isError ? "failed" : "completed";
        tool.output = event.output;
      }
      break;
    }

    case "tool.failed": {
      const tool = openTool(state, event.sessionId, event.toolCallId, event.name);
      if (tool) {
        tool.status = "failed";
        tool.error = event.error;
      }
      break;
    }

    case "run.completed": {
      const run = state.runs.get(scopedId(event.sessionId, event.runId));
      if (run) {
        run.status = "completed";
      }
      break;
    }

    case "run.failed": {
      const run = state.runs.get(scopedId(event.sessionId, event.runId));
      if (run) {
        run.status = "failed";
        run.error = event.error;
      }
      break;
    }
  }

  return state;
}

function ensureMessage(
  state: ChatRenderState,
  sessionId: string,
  id: string,
  role: RenderMessage["role"],
): RenderMessage {
  const key = scopedId(sessionId, id);
  const existing = state.messageById.get(key);
  if (existing) return existing;

  const message: RenderMessage = {
    id,
    sessionId,
    role,
    status: "streaming",
    content: [],
    text: "",
  };
  state.messageById.set(key, message);
  state.messages.push(message);
  return message;
}

function ensureThinking(state: ChatRenderState, sessionId: string, runId: string) {
  const key = scopedId(sessionId, runId);
  const existing = state.thinking.get(key);
  if (existing) return existing;
  const thinking = { runId, sessionId, status: "streaming" as const, text: "" };
  state.thinking.set(key, thinking);
  return thinking;
}

function openTool(
  state: ChatRenderState,
  sessionId: string,
  toolCallId: string,
  name: string | undefined,
): RenderToolCall | undefined {
  const open = [...state.tools.values()].filter(
    (tool) => tool.sessionId === sessionId && tool.status === "running",
  );
  return openCallForResult(open, toolCallId, name);
}

// A provider can leave a tool-call id empty or reuse it, so the nth call with
// one id in a chat gets `<id>#<n>`. Counting calls, not event numbers, gives a
// card the same id live and after a reload.
function toolCardId(state: ChatRenderState, sessionId: string, toolCallId: string): string {
  let occurrence = 1;
  for (const tool of state.tools.values()) {
    if (tool.sessionId === sessionId && tool.toolCallId === toolCallId) occurrence += 1;
  }
  let id = occurrence === 1 ? toolCallId : `${toolCallId}#${occurrence}`;
  while (state.tools.has(scopedId(sessionId, id))) id = `${toolCallId}#${++occurrence}`;
  return id;
}

function scopedId(sessionId: string, id: string): string {
  return `${sessionId ?? ""}::${id}`;
}

function contentText(content: MessageContent[]): string {
  return content
    .filter((part): part is Extract<MessageContent, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}
