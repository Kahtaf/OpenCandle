import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
  buildChatRunActionEnvelope,
  buildSessionBootstrapPayload,
  canProxyChatRunToCoordinator,
  resolveSessionManagerById,
  sessionIdFromRoute,
} from "../../../gui/server/http-routes.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { acquireWriterLock, writerLockScopeForSession } from "../../../gui/server/writer-lock.js";
import type { WsHub } from "../../../gui/server/ws-hub.js";

describe("session-addressed GUI bootstrap", () => {
  it("restores only the requested session's active run and clears it when ownership is released", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-run-bootstrap-"));
    const sessionDir = join(cwd, "sessions");
    try {
      const requested = SessionManager.create(cwd, sessionDir);
      const other = SessionManager.create(cwd, sessionDir);
      const runRegistry = createGuiRunRegistry();
      const running = runRegistry.start({
        sessionId: requested.getSessionId(),
        actionId: "requested-run",
      })!;
      runRegistry.start({ sessionId: other.getSessionId(), actionId: "other-run" });
      const options = {
        cwd,
        sessionDir,
        role: "writer" as const,
        runRegistry,
        getSessionManager: () => other,
        wsHub: wsHubWithPrompts(),
        modelSetupController: {
          buildCurrentModelSetupState: () => ({
            requirement: "ready",
            providers: [],
            availableModels: [],
          }),
        },
      };
      expect((await buildSessionBootstrapPayload(options, requested)).snapshot).toMatchObject({
        activeRun: { actionId: "requested-run" },
      });
      runRegistry.finish(running);
      expect((await buildSessionBootstrapPayload(options, requested)).snapshot).toMatchObject({
        activeRun: null,
      });
      expect((await buildSessionBootstrapPayload(options, other)).snapshot).toMatchObject({
        activeRun: { actionId: "other-run" },
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("builds a transcript snapshot for the requested session without using active state", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-sessions-"));
    try {
      const requested = SessionManager.create(cwd, sessionDir);
      requested.appendSessionInfo("Requested session");
      requested.appendMessage({ role: "user", content: "Load this exact session" });

      const other = SessionManager.create(cwd, sessionDir);
      other.appendMessage({ role: "user", content: "Do not load me" });

      const payload = await buildSessionBootstrapPayload(
        {
          cwd,
          sessionDir,
          role: "writer",
          getSessionManager: () => other,
          wsHub: wsHubWithPrompts(),
          modelSetupController: {
            buildCurrentModelSetupState: () => ({
              requirement: "ready",
              providers: [],
              availableModels: [],
            }),
          },
        },
        requested,
      );

      expect(payload.sessionId).toBe(requested.getSessionId());
      // Pi persists the first user message so an interrupted first turn remains
      // reopenable before any assistant response exists.
      expect(payload.sessionPersisted).toBe(true);
      const snapshot = payload.snapshot as {
        sessionId: string;
        events: Array<{ sessionId: string; type: string }>;
      };
      expect(snapshot.sessionId).toBe(requested.getSessionId());
      expect(snapshot.events.every((event) => event.sessionId === requested.getSessionId())).toBe(
        true,
      );
      expect(JSON.stringify(snapshot.events)).toContain("Load this exact session");
      expect(JSON.stringify(snapshot.events)).not.toContain("Do not load me");
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  // Issue #398: a chat whose model preview throws must still load, and must
  // say its model is unknown rather than show the server's current chat's.
  it("still loads a chat whose model preview fails and flags its model as unavailable", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-preview-"));
    const sessionDir = join(cwd, "sessions");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const requested = SessionManager.create(cwd, sessionDir);
      requested.appendMessage({ role: "user", content: "Load me anyway" });
      const other = SessionManager.create(cwd, sessionDir);
      const payload = await buildSessionBootstrapPayload(
        {
          cwd,
          sessionDir,
          role: "writer",
          getSessionManager: () => other,
          wsHub: wsHubWithPrompts(),
          modelSetupController: {
            buildCurrentModelSetupState: () => ({
              requirement: "ready",
              currentModel: "current/chat-model",
              providers: [],
              availableModels: [],
            }),
            buildModelSetupStateForSession: async () => {
              throw new Error("preview failed");
            },
            buildSessionModelState: async () => {
              throw new Error("preview failed");
            },
          },
        },
        requested,
      );

      expect(payload.sessionId).toBe(requested.getSessionId());
      expect(payload.snapshot).toMatchObject({ sessionModelUnavailable: true });
      expect(payload.snapshot).not.toHaveProperty("sessionModel");
      expect(JSON.stringify(payload.snapshot)).toContain("Load me anyway");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("preview failed"));
    } finally {
      warn.mockRestore();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reports follower role when the requested session is locked by another writer", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-sessions-"));
    try {
      const requested = SessionManager.create(cwd, sessionDir);
      const current = SessionManager.create(cwd, sessionDir);
      await acquireWriterLock(writerLockScopeForSession(requested), "tui", { pid: 999_999 });

      const payload = await buildSessionBootstrapPayload(
        {
          cwd,
          sessionDir,
          role: "writer",
          getSessionManager: () => current,
          wsHub: wsHubWithPrompts(),
          modelSetupController: {
            buildCurrentModelSetupState: () => ({
              requirement: "ready",
              providers: [],
              availableModels: [],
            }),
          },
        },
        requested,
      );

      expect(payload.role).toBe("follower");
      expect(payload.sessionId).toBe(requested.getSessionId());
      // This local runtime never proxies market-state mutations
      // cross-process to the other writer, so a browser bootstrapping this
      // session must see coordination.marketStateWritable: false and not the
      // shared actionSurfaceRole() helper mistake it for a writer.
      expect(payload.coordination).toMatchObject({ marketStateWritable: false });
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("resolves the current fresh session before it appears in saved-session listings", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-sessions-"));
    try {
      const current = SessionManager.create(cwd, sessionDir);

      const resolved = await resolveSessionManagerById(
        {
          cwd,
          sessionDir,
          getSessionManager: () => current,
        },
        current.getSessionId(),
      );

      expect(resolved).toBe(current);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("includes pending ask-user prompts in requested session bootstrap payloads", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-sessions-"));
    try {
      const requested = SessionManager.create(cwd, sessionDir);

      const payload = await buildSessionBootstrapPayload(
        {
          cwd,
          sessionDir,
          role: "writer",
          getSessionManager: () => requested,
          wsHub: wsHubWithPrompts([
            {
              id: "ask-1",
              sessionId: requested.getSessionId(),
              question: "Continue?",
              status: "pending",
            },
          ]),
          modelSetupController: {
            buildCurrentModelSetupState: () => ({
              requirement: "ready",
              providers: [],
              availableModels: [],
            }),
          },
        },
        requested,
      );

      expect(payload.askUserPrompts).toMatchObject([
        { id: "ask-1", sessionId: requested.getSessionId(), status: "pending" },
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("ignores malformed percent-encoded session route ids instead of throwing", () => {
    expect(sessionIdFromRoute("/api/sessions/%/bootstrap", "bootstrap")).toBe("");
    expect(sessionIdFromRoute("/api/sessions/%/runs", "runs")).toBe("");
    expect(sessionIdFromRoute("/api/sessions/session%20id/bootstrap", "bootstrap")).toBe(
      "session id",
    );
  });

  it("builds a session-scoped chat action envelope from chat run requests", () => {
    expect(
      buildChatRunActionEnvelope(
        {
          prompt: "Tell me about AAPL",
          actionId: "action-1",
          sessionId: "session-from-body",
        },
        "session-from-route",
      ),
    ).toEqual({
      sessionId: "session-from-route",
      actionId: "action-1",
      actionType: "chat.prompt",
      payload: { prompt: "Tell me about AAPL" },
      source: "browser",
    });
  });

  it("does not mint a fallback chat action id when older clients do not send one", () => {
    const action = buildChatRunActionEnvelope({ prompt: "hello" }, "session-1");

    expect(action).toEqual({
      sessionId: "session-1",
      actionId: "",
      actionType: "chat.prompt",
      payload: { prompt: "hello" },
      source: "browser",
    });
  });

  it("detects only a fresh live per-session coordinator when this process owns another session", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-bootstrap-sessions-"));
    try {
      const current = SessionManager.create(cwd, sessionDir);
      const requested = SessionManager.create(cwd, sessionDir);
      const staleRequested = SessionManager.create(cwd, sessionDir);
      await acquireWriterLock(writerLockScopeForSession(current), "gui", { pid: process.pid });
      await acquireWriterLock(writerLockScopeForSession(requested), "tui", {
        pid: process.ppid,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
      });
      await acquireWriterLock(writerLockScopeForSession(staleRequested), "tui", {
        pid: process.ppid,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
        now: () => new Date("2000-01-01T00:00:00.000Z"),
      });

      expect(canProxyChatRunToCoordinator(current)).toBe(false);
      expect(canProxyChatRunToCoordinator(requested)).toBe(true);
      expect(canProxyChatRunToCoordinator(staleRequested)).toBe(false);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });
});

function wsHubWithPrompts(askUserPrompts: unknown[] = []): WsHub {
  return {
    buildBootstrapPayload: async () => ({ askUserPrompts }),
  } as unknown as WsHub;
}
