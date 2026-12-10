import type { Message, TextContent } from "@earendil-works/pi-ai";
import type { CustomMessageEntry, SessionEntry } from "@earendil-works/pi-coding-agent";

const UNREADABLE_TOOL_RESULT_TEXT = "OpenCandle could not read this saved tool result.";
const UNREADABLE_MESSAGE_TEXT = "OpenCandle could not read this saved message.";

/**
 * Session lines as read from a saved session file. A corrupt or hand-edited
 * line can hold anything, so the projector and the transcript adapter parse
 * entries here once and trust the result. An unreadable message becomes a
 * placeholder instead of an error that fails the whole chat.
 */
export function parseSessionEntries(entries: readonly SessionEntry[]): SessionEntry[] {
  return entries.map(parseSessionEntry);
}

function parseSessionEntry(entry: SessionEntry): SessionEntry {
  if (entry.type === "custom_message") return parseCustomMessageEntry(entry);
  if (entry.type !== "message") return entry;
  const message: unknown = entry.message;
  if (!isRecord(message) || typeof message.role !== "string") return unreadableMessageEntry(entry);
  if (message.role === "user") {
    const content = typeof message.content === "string" ? message.content : parts(message.content);
    return { ...entry, message: { ...message, content } as Message };
  }
  if (message.role === "assistant") {
    return { ...entry, message: { ...message, content: parts(message.content) } as Message };
  }
  if (message.role === "toolResult") {
    const toolResult = Array.isArray(message.content)
      ? { ...message, content: parts(message.content) }
      : {
          ...message,
          content: [{ type: "text", text: UNREADABLE_TOOL_RESULT_TEXT }],
          details: undefined,
          isError: true,
        };
    return { ...entry, message: toolResult as Message };
  }
  return entry;
}

function unreadableMessageEntry(entry: SessionEntry): CustomMessageEntry {
  return {
    type: "custom_message",
    id: entry.id,
    parentId: entry.parentId,
    timestamp: entry.timestamp,
    customType: "Unreadable entry",
    content: UNREADABLE_MESSAGE_TEXT,
    display: true,
  };
}

// Keeps the parts a reader can use: typed objects, with the field a text,
// thinking or tool-call part is read by.
function parts(content: unknown): unknown[] {
  if (!Array.isArray(content)) return [];
  return content.filter((part) => {
    if (!isRecord(part) || typeof part.type !== "string") return false;
    if (part.type === "text") return typeof part.text === "string";
    if (part.type === "thinking") return typeof part.thinking === "string";
    if (part.type === "toolCall")
      return typeof part.id === "string" && typeof part.name === "string";
    return true;
  });
}

// A notice keeps only its text parts.
function parseCustomMessageEntry(entry: CustomMessageEntry): CustomMessageEntry {
  const line = entry as { customType?: unknown; content?: unknown };
  return {
    ...entry,
    customType: typeof line.customType === "string" ? line.customType : "custom",
    content:
      typeof line.content === "string"
        ? line.content
        : (parts(line.content).filter(
            (part) => (part as TextContent).type === "text",
          ) as TextContent[]),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
