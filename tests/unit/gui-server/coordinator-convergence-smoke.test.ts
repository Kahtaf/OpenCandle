import { spawnSync } from "node:child_process";
import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { createLocalSessionCoordinator } from "../../../gui/server/local-session-coordinator.js";
import { acquireWriterLock, writerLockScopeForSession } from "../../../gui/server/writer-lock.js";
import { emptyUsage, fakeWsHub, startRouteServer } from "../../support/gui-server.js";
import { tempDir } from "../../support/temp-dir.js";

describe("GUI/TUI coordinator convergence smoke", () => {
  // Spawns a real child process that freshly imports
  // @earendil-works/pi-coding-agent to prove cross-process convergence; that
  // spawn+import cost can exceed vitest's default 5s test timeout under a
  // loaded machine even though it stays under a second when idle.
  it("streams a GUI-owned coordinator prompt and a separate TUI-side reader sees the same transcript", async () => {
    const cwd = tempDir("opencandle-wp7-cwd-");
    const sessionDir = tempDir("opencandle-wp7-sessions-");
    let closeServer: (() => Promise<void>) | undefined;
    try {
      const sessionManager = PiSessionManager.create(cwd, sessionDir);
      const session = fakeSession(sessionManager);
      const localCoordinatorSecret = "coordinator-secret";
      let localCoordinatorEndpoint = "";
      const started = await startRouteServer({
        cwd,
        sessionDir,
        localCoordinatorSecret,
        get localCoordinatorEndpoint() {
          return localCoordinatorEndpoint;
        },
        syncCurrentWriterLockScope: vi.fn(),
        getSession: () => session,
        getSessionManager: () => sessionManager,
        createSessionForManager: async () => ({ session }),
        wsHub: fakeWsHub({ buildBootstrapPayload: async () => ({ askUserPrompts: [] }) }),
        localSessionCoordinator: createLocalSessionCoordinator(),
      });
      closeServer = started.close;
      const endpoint = started.endpoint;
      localCoordinatorEndpoint = endpoint;
      await acquireWriterLock(writerLockScopeForSession(sessionManager), "gui", {
        coordinatorEndpoint: endpoint,
        coordinatorSecret: localCoordinatorSecret,
      });

      const prompt = "WP7 coordinator convergence prompt";
      const response = await fetch(`${endpoint}/api/local-coordinator/chat-run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencandle-coordinator-secret": localCoordinatorSecret,
        },
        body: JSON.stringify({
          prompt,
          sessionId: sessionManager.getSessionId(),
          actionId: "wp7-convergence-action",
        }),
      });

      expect(response.status).toBe(200);
      const stream = await response.text();
      expect(stream).toContain('"type":"run.started"');
      expect(stream).toContain('"type":"run.completed"');
      expect(stream).toContain(prompt);
      expect(stream).toContain("GUI owner accepted the coordinator prompt");
      // The attached terminal uses these to tell this run's entries from others.
      const events = stream
        .split("\n\n")
        .filter(Boolean)
        .map((block) => JSON.parse(block.slice("data: ".length)));
      const entryIds = sessionManager.getEntries().map((entry) => entry.id);
      const promptIndex = sessionManager
        .getEntries()
        .findIndex((entry) => entry.type === "message" && entry.message.role === "user");
      const startIndex = entryIds.indexOf(events[0].lastEntryId);
      expect(startIndex).toBeGreaterThanOrEqual(0);
      expect(startIndex).toBeLessThan(promptIndex);
      expect(events.at(-1).lastEntryId).toBe(entryIds.at(-1));

      const sessionFile = sessionManager.getSessionFile();
      expect(sessionFile).toBeTruthy();
      const tuiRead = spawnSync(process.execPath, ["--input-type=module", "-e", tuiReaderScript], {
        encoding: "utf8",
        env: {
          ...process.env,
          OPENCANDLE_WP7_SESSION_FILE: sessionFile ?? "",
          OPENCANDLE_WP7_SESSION_DIR: sessionDir,
          OPENCANDLE_WP7_CWD: cwd,
        },
      });
      expect(tuiRead.status).toBe(0);
      const tuiSnapshot = asRecord(JSON.parse(tuiRead.stdout));
      expect(tuiSnapshot.pid).not.toBe(process.pid);
      expect(tuiSnapshot.sessionId).toBe(sessionManager.getSessionId());
      const tuiTranscript = JSON.stringify(tuiSnapshot.entries);
      expect(tuiTranscript).toContain(prompt);
      expect(tuiTranscript).toContain("GUI owner accepted the coordinator prompt");
      expect(tuiSnapshot.entries).toEqual(JSON.parse(JSON.stringify(sessionManager.getEntries())));
    } finally {
      await closeServer?.();
    }
  }, 20_000);
});

const tuiReaderScript = `
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const sessionFile = process.env.OPENCANDLE_WP7_SESSION_FILE;
const sessionDir = process.env.OPENCANDLE_WP7_SESSION_DIR;
const cwd = process.env.OPENCANDLE_WP7_CWD;
if (!sessionFile || !sessionDir || !cwd) throw new Error("Missing WP7 reader environment");
const session = SessionManager.open(sessionFile, sessionDir, cwd);
process.stdout.write(JSON.stringify({
  pid: process.pid,
  sessionId: session.getSessionId(),
  sessionFile: session.getSessionFile(),
  entries: session.getEntries(),
}));
`;

function fakeSession(sessionManager: SessionManager): AgentSession {
  const model = { provider: "test", id: "test-model" };
  return {
    sessionManager,
    model,
    modelRuntime: {
      refresh: vi.fn(async () => {}),
      reloadConfig: vi.fn(async () => {}),
      getAvailableSnapshot: () => [model],
      hasConfiguredAuth: () => true,
      getModel: () => model,
    },
    isStreaming: false,
    pendingMessageCount: 0,
    async prompt(value: string) {
      sessionManager.appendMessage({ role: "user", content: value, timestamp: Date.now() });
      sessionManager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "GUI owner accepted the coordinator prompt" }],
        api: "openai-responses",
        provider: "test",
        model: "test-model",
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      });
    },
    subscribe: () => () => {},
  } as unknown as AgentSession;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
