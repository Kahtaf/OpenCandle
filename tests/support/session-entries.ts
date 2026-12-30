import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";

let idCounter = 0;

/** One entry of a stored Pi session, with a fresh id. */
export function sessionEntry(type: string, fields: Record<string, unknown>): SessionEntry {
  idCounter += 1;
  return {
    type,
    id: `e${idCounter}`,
    parentId: null,
    timestamp: new Date().toISOString(),
    ...fields,
  } as SessionEntry;
}

export function userEntry(content: unknown): SessionEntry {
  return sessionEntry("message", { message: { role: "user", content, timestamp: Date.now() } });
}

export function userTextEntry(text: string): SessionEntry {
  return userEntry([{ type: "text", text }]);
}

export function assistantEntry(
  content: unknown[],
  stopReason = "stop",
  extra: Record<string, unknown> = {},
): SessionEntry {
  return sessionEntry("message", {
    message: {
      role: "assistant",
      content,
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason,
      ...extra,
      timestamp: Date.now(),
    },
  });
}

export function assistantTextEntry(text: string): SessionEntry {
  return assistantEntry([{ type: "text", text }]);
}

/** The read-only session manager Pi hands to extensions, over entries in root→leaf order. */
export function fakeSessionManager(entries: SessionEntry[]): ExtensionContext["sessionManager"] {
  return {
    getBranch: () => entries,
    getCwd: () => "/tmp",
    getSessionDir: () => "/tmp",
    getSessionId: () => "test-session",
    getSessionFile: () => undefined,
    getLeafId: () => entries.at(-1)?.id ?? null,
    getLeafEntry: () => entries.at(-1),
    getEntry: (id: string) => entries.find((e) => e.id === id),
    getLabel: () => undefined,
    getHeader: () => null,
    getEntries: () => entries,
    getTree: () => [],
    getSessionName: () => undefined,
  } as unknown as ExtensionContext["sessionManager"];
}

/** Pi's event registration (`pi.on`) plus an `emit` that plays an event to the handlers. */
export function eventBus() {
  const handlers = new Map<string, Array<(event: never) => void>>();
  return {
    on: vi.fn((name: string, handler: (event: never) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    }),
    emit(name: string, event: unknown) {
      for (const handler of handlers.get(name) ?? []) handler(event as never);
    },
  };
}
