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
        const streamed = await forwardTuiPrompt(lock, sessionManager.getSessionId(), prompt);
        if (streamed) follower.markSeen();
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

function startFollowerTranscriptPrinter(
  sessionManager: SessionManager,
  cwd: string,
): { stop: () => void; pause: () => void; resume: () => void; markSeen: () => void } {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile) {
    return { stop: () => {}, pause: () => {}, resume: () => {}, markSeen: () => {} };
  }
  const seenEntryIds = new Set(
    sessionManager
      .getEntries()
      .map((entry) => entryId(entry))
      .filter((id): id is string => Boolean(id)),
  );
  const openFreshSession = () =>
    SessionManager.open(sessionFile, sessionManager.getSessionDir(), cwd);
  const markSeen = () => {
    try {
      for (const entry of openFreshSession().getEntries()) {
        const id = entryId(entry);
        if (id) seenEntryIds.add(id);
      }
    } catch {
      // The owner may be rotating the session file; the next poll will catch up.
    }
  };
  let polling = false;
  let paused = false;
  const poll = () => {
    if (polling || paused) return;
    polling = true;
    try {
      for (const entry of openFreshSession().getEntries()) {
        const id = entryId(entry);
        if (!id || seenEntryIds.has(id)) continue;
        seenEntryIds.add(id);
        const text = followerEntryText(entry);
        if (text) process.stdout.write(`\n${text}\n`);
      }
    } catch {
      // The owner may be rotating the session file; the next poll will catch up.
    } finally {
      polling = false;
    }
  };
  const interval = setInterval(poll, 1000);
  return {
    stop: () => clearInterval(interval),
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    markSeen,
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

/** Returns whether the owner accepted the prompt and streamed its messages. */
async function forwardTuiPrompt(
  lock: WriterLock,
  sessionId: string,
  prompt: string,
): Promise<boolean> {
  if (!lock.coordinatorEndpoint || !lock.coordinatorSecret) return false;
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
    return false;
  }
  await printSseResponse(response);
  return true;
}

async function printSseResponse(response: Response): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n\n");
    while (index !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      printSseBlock(block);
      index = buffer.indexOf("\n\n");
    }
  }
}

function printSseBlock(block: string): void {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return;
  const event = JSON.parse(data) as {
    type?: string;
    role?: string;
    text?: string;
    content?: Array<{ type?: string; text?: string }>;
    error?: { message?: string };
  };
  const text = sseEventText(event);
  if (event.type === "message.completed" && text) {
    process.stdout.write(event.role ? `${event.role}: ${text}\n` : `${text}\n`);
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
