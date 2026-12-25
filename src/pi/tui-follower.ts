import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { WriterLock } from "./session-writer-lock.js";

/** The terminal prompt the follower reads from. */
interface FollowerInput {
  question(query: string): Promise<string>;
  close(): void;
}

/**
 * Attach this terminal to a session another window owns: print what the owner
 * records and forward prompts to it.
 */
export async function runFollowerTuiProxy(
  lock: WriterLock,
  sessionManager: SessionManager,
  cwd: string,
): Promise<boolean> {
  if (!lock.coordinatorEndpoint || !lock.coordinatorSecret) return false;
  if (!process.stdin.isTTY) return false;

  await runFollowerLoop(
    createInterface({ input: process.stdin, output: process.stdout }),
    lock,
    sessionManager,
    cwd,
  );
  return true;
}

export async function runFollowerLoop(
  input: FollowerInput,
  lock: WriterLock,
  sessionManager: SessionManager,
  cwd: string,
): Promise<void> {
  const follower = startFollowerTranscriptPrinter(sessionManager, cwd);
  try {
    console.log("Connected to the active OpenCandle session. Type /exit to close.");
    while (true) {
      const prompt = (await input.question("> ")).trim();
      if (!prompt) continue;
      if (prompt === "/exit" || prompt === "/quit") break;
      // The owner streams this run's messages; polling them too would print them twice.
      follower.pause();
      try {
        await forwardTuiPrompt(lock, sessionManager.getSessionId(), prompt, follower);
      } catch {
        console.error(
          "Lost the connection to the active OpenCandle window. Start OpenCandle again to continue this session.",
        );
        process.exitCode = 1;
        break;
      }
      follower.resume();
    }
  } finally {
    follower.stop();
    input.close();
  }
}

interface FollowerTranscriptPrinter {
  stop(): void;
  pause(): void;
  resume(): void;
  /** The owner started streaming a run; `lastEntryId` is the entry before it. */
  runStarted(lastEntryId: string | undefined): void;
  /** The owner finished streaming the run; `lastEntryId` is its final entry. */
  runEnded(lastEntryId: string | undefined): void;
}

function startFollowerTranscriptPrinter(
  sessionManager: SessionManager,
  cwd: string,
): FollowerTranscriptPrinter {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile) {
    return {
      stop: () => {},
      pause: () => {},
      resume: () => {},
      runStarted: () => {},
      runEnded: () => {},
    };
  }
  const seenEntryIds = new Set(
    sessionManager
      .getEntries()
      .map((entry) => entryId(entry))
      .filter((id): id is string => Boolean(id)),
  );
  /** Entries recorded after `afterId`, up to and including `throughId`. */
  const readEntries = (afterId?: string, throughId?: string) => {
    try {
      const entries = SessionManager.open(
        sessionFile,
        sessionManager.getSessionDir(),
        cwd,
      ).getEntries();
      const start = entries.findIndex((entry) => entry.id === afterId) + 1;
      const end = entries.findIndex((entry) => entry.id === throughId) + 1;
      return entries.slice(start, end || undefined);
    } catch {
      // The owner may be rotating the session file; the next poll will catch up.
      return [];
    }
  };
  const printUnseen = (throughId?: string) => {
    for (const entry of readEntries(undefined, throughId)) {
      const id = entryId(entry);
      if (!id || seenEntryIds.has(id)) continue;
      seenEntryIds.add(id);
      const text = followerEntryText(entry);
      if (text) process.stdout.write(`\n${text}\n`);
    }
  };
  let paused = false;
  let entryBeforeRun: string | undefined;
  const interval = setInterval(() => {
    if (!paused) printUnseen();
  }, 1000);
  return {
    stop: () => clearInterval(interval),
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    runStarted: (lastEntryId) => {
      entryBeforeRun = lastEntryId;
      printUnseen(lastEntryId);
    },
    // Only the run's own entries were streamed; later ones are left for the next poll.
    runEnded: (lastEntryId) => {
      for (const entry of readEntries(entryBeforeRun, lastEntryId)) {
        const id = entryId(entry);
        if (id) seenEntryIds.add(id);
      }
    },
  };
}

function entryId(entry: unknown): string | null {
  const record = asRecord(entry);
  return typeof record.id === "string" ? record.id : null;
}

function followerEntryText(entry: unknown): string {
  const record = asRecord(entry);
  if (record.type === "message") {
    const message = asRecord(record.message);
    const role = typeof message.role === "string" ? message.role : "message";
    const text = contentText(message.content);
    return text ? `${role}: ${text}` : "";
  }
  if (record.type === "custom") {
    const text = contentText(record.message ?? record.text ?? record.content);
    return text ? `system: ${text}` : "";
  }
  return "";
}

async function forwardTuiPrompt(
  lock: WriterLock,
  sessionId: string,
  prompt: string,
  follower: FollowerTranscriptPrinter,
): Promise<void> {
  if (!lock.coordinatorEndpoint || !lock.coordinatorSecret) return;
  const response = await fetch(
    new URL("/api/local-coordinator/chat-run", lock.coordinatorEndpoint),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencandle-coordinator-secret": lock.coordinatorSecret,
      },
      body: JSON.stringify({
        prompt,
        sessionId,
        actionId: `tui-proxy-${randomUUID()}`,
      }),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    console.error(body.error || response.statusText);
    return;
  }
  await printSseResponse(response, follower);
}

async function printSseResponse(
  response: Response,
  follower: FollowerTranscriptPrinter,
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  const roles = new Map<string, string>();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n\n");
    while (index !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      printSseBlock(block, follower, roles);
      index = buffer.indexOf("\n\n");
    }
  }
}

/** `roles` holds each message's role by id: a GUI owner names it only when the message starts. */
function printSseBlock(
  block: string,
  follower: FollowerTranscriptPrinter,
  roles: Map<string, string>,
): void {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return;
  const event = JSON.parse(data) as {
    type?: string;
    messageId?: string;
    role?: string;
    text?: string;
    content?: Array<{ type?: string; text?: string }>;
    output?: { content?: unknown };
    error?: { message?: string };
    lastEntryId?: string;
  };
  if (event.type === "run.started") follower.runStarted(event.lastEntryId);
  if (event.type === "run.completed" || event.type === "run.failed") {
    follower.runEnded(event.lastEntryId);
  }
  if (event.type === "message.created" && event.messageId && event.role) {
    roles.set(event.messageId, event.role);
  }
  const text = sseEventText(event);
  if (event.type === "message.completed" && text) {
    const role = event.role ?? roles.get(event.messageId ?? "");
    process.stdout.write(role ? `${role}: ${text}\n` : `${text}\n`);
  } else if (event.type === "tool.completed" || event.type === "tool.failed") {
    const result = contentText(event.output?.content) || event.error?.message;
    if (result) process.stdout.write(`toolResult: ${result}\n`);
  } else if (event.type === "run.failed") {
    process.stderr.write(`${event.error?.message || "Run failed"}\n`);
  }
}

function sseEventText(event: {
  text?: string;
  content?: Array<{ type?: string; text?: string }>;
}): string {
  if (event.text) return event.text;
  return contentText(event.content);
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
