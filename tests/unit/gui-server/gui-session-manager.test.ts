import { mkdtempSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  createDetachedSessionRegistry,
  createInitialGuiSessionManager,
} from "../../../gui/server/gui-session-manager.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { writerLockScopeForSession } from "../../../gui/server/writer-lock.js";

describe("createInitialGuiSessionManager", () => {
  it("starts the GUI on a fresh chat instead of continuing the most recent session", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    try {
      const previous = SessionManager.create(cwd, sessionDir);
      previous.appendMessage({ role: "user", content: "previous session" });

      const initial = createInitialGuiSessionManager(cwd, sessionDir);

      expect(initial.getSessionId()).not.toBe(previous.getSessionId());
      expect(initial.getEntries()).toEqual([]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });
});

describe("createDetachedSessionRegistry", () => {
  it("creates a resolvable fresh session without touching the current one or the disk", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    try {
      const registry = createDetachedSessionRegistry();
      const detached = registry.create(cwd, sessionDir);

      expect(detached.getSessionId()).toBeTruthy();
      expect(detached.getEntries()).toEqual([]);
      expect(registry.get(detached.getSessionId())).toBe(detached);
      expect(registry.get("unknown-session")).toBeUndefined();
      expect(readdirSync(sessionDir)).toEqual([]);
      // Each unsent session already has its own file path, so it gets its own
      // writer-lock scope rather than sharing the session directory.
      const other = registry.create(cwd, sessionDir);
      expect(writerLockScopeForSession(detached)).not.toBe(sessionDir);
      expect(writerLockScopeForSession(detached)).not.toBe(writerLockScopeForSession(other));
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("hands resolution back to the saved session list once the session is persisted", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    try {
      const registry = createDetachedSessionRegistry();
      const detached = registry.create(cwd, sessionDir);
      detached.appendMessage({ role: "user", content: "first prompt" });
      detached.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "first answer" }],
        api: "openai-completions",
        provider: "test",
        model: "test",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      });

      expect(registry.get(detached.getSessionId())).toBeUndefined();
      const saved = await SessionManager.list(cwd, sessionDir);
      expect(saved.map((session) => session.id)).toContain(detached.getSessionId());
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("keeps a bounded number of unsent sessions", () => {
    const registry = createDetachedSessionRegistry({ limit: 2 });
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    const first = registry.create(cwd, sessionDir);
    const second = registry.create(cwd, sessionDir);
    const third = registry.create(cwd, sessionDir);

    expect(registry.get(first.getSessionId())).toBeUndefined();
    expect(registry.get(second.getSessionId())).toBe(second);
    expect(registry.get(third.getSessionId())).toBe(third);
  });

  it("keeps an unsent session whose first run is still in flight when the bound is reached", () => {
    const runs = createGuiRunRegistry();
    const registry = createDetachedSessionRegistry({ limit: 2, hasActiveRun: runs.has });
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    const running = registry.create(cwd, sessionDir);
    const run = runs.start({ sessionId: running.getSessionId(), actionId: "chat-1" });
    const idle = registry.create(cwd, sessionDir);
    const newest = registry.create(cwd, sessionDir);

    expect(registry.get(running.getSessionId())).toBe(running);
    expect(registry.get(idle.getSessionId())).toBeUndefined();
    expect(registry.get(newest.getSessionId())).toBe(newest);

    // Once the run ends the session is an ordinary eviction candidate again.
    if (run) runs.finish(run);
    const after = registry.create(cwd, sessionDir);
    expect(registry.get(running.getSessionId())).toBeUndefined();
    expect(registry.get(newest.getSessionId())).toBe(newest);
    expect(registry.get(after.getSessionId())).toBe(after);
  });

  it("keeps the session it just created when every older session has a run in flight", () => {
    const runs = createGuiRunRegistry();
    const registry = createDetachedSessionRegistry({ limit: 1, hasActiveRun: runs.has });
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-gui-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-gui-sessions-"));
    const running = registry.create(cwd, sessionDir);
    runs.start({ sessionId: running.getSessionId(), actionId: "chat-1" });

    const created = registry.create(cwd, sessionDir);

    expect(registry.get(running.getSessionId())).toBe(running);
    expect(registry.get(created.getSessionId())).toBe(created);
  });
});
