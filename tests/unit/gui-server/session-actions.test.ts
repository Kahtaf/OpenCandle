import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
  createDetachedSessionRegistry,
  type DetachedSessionRegistry,
} from "../../../gui/server/gui-session-manager.js";
import { createLocalSessionCoordinator } from "../../../gui/server/local-session-coordinator.js";
import {
  createSessionActionsController,
  deleteSessionFile,
  promptAndSettle,
  renameSessionFile,
} from "../../../gui/server/session-actions.js";
import {
  acquireWriterLock,
  releaseWriterLock,
  writerLockScopeForSession,
} from "../../../gui/server/writer-lock.js";
import {
  attachSessionCancellationState,
  createSessionCancellationState,
  startSessionRun,
} from "../../../src/pi/session-cancellation.js";

describe("GUI session actions", () => {
  it("threads image prompt options into the Pi session prompt", async () => {
    const entries = [{ id: "before" }, { id: "after" }];
    const runSession = {
      prompt: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
      isStreaming: false,
      pendingMessageCount: 0,
      sessionManager: {
        getEntries: vi.fn(() => entries),
      },
    } as unknown as AgentSession;

    await promptAndSettle(runSession, "what is in this chart?", new Set(["before"]), undefined, {
      images: [{ type: "image", data: "base64", mimeType: "image/png" }],
    });

    expect(runSession.prompt).toHaveBeenCalledWith("what is in this chart?", {
      images: [{ type: "image", data: "base64", mimeType: "image/png" }],
    });
  });

  it("waits through a comprehensive-analysis workflow's full idle grace instead of settling on its first step", async () => {
    // Regression coverage for the GUI/TUI parity gap: the default settle
    // idle grace (tuned for an ordinary single-turn reply) elapsed in the
    // gap between one workflow step's turn going idle and the runner
    // sending the next step's prompt, so promptAndSettle (and the chat-run
    // endpoint built on it) resolved after only the first step.
    vi.useFakeTimers();
    try {
      const entries = [{ id: "before" }, { id: "after" }];
      const runSession = {
        prompt: vi.fn(async () => undefined),
        subscribe: vi.fn(() => () => undefined),
        isStreaming: false,
        pendingMessageCount: 0,
        sessionManager: {
          getEntries: vi.fn(() => entries),
        },
      } as unknown as AgentSession;

      let settled = false;
      const settling = promptAndSettle(runSession, "analyze NVDA", new Set(["before"])).then(() => {
        settled = true;
      });

      // An ordinary single-turn reply would already be considered settled
      // well before this point (the default idle grace is far shorter).
      await vi.advanceTimersByTimeAsync(5_000);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(30_000);
      await settling;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renames a Pi session by appending session_info so the TUI session list sees it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const manager = SessionManager.create(cwd, sessionDir);
      manager.appendMessage({ role: "user", content: "Original title source" });
      manager.appendMessage(assistantMessage("Original response"));
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error("Expected session file");

      await renameSessionFile(cwd, sessionDir, sessionFile, "Macro watchlist");

      const listed = await SessionManager.list(cwd, sessionDir);
      expect(listed.find((session) => session.path === sessionFile)?.name).toBe("Macro watchlist");
      expect(SessionManager.open(sessionFile).getSessionName()).toBe("Macro watchlist");
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("deletes a Pi session file so it is no longer resumable", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const manager = SessionManager.create(cwd, sessionDir);
      manager.appendMessage({ role: "user", content: "Delete me" });
      manager.appendMessage(assistantMessage("Deleted response"));
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error("Expected session file");

      await deleteSessionFile(cwd, sessionDir, sessionFile);

      expect(existsSync(sessionFile)).toBe(false);
      const listed = await SessionManager.list(cwd, sessionDir);
      expect(listed.some((session) => session.path === sessionFile)).toBe(false);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("does not expose a legacy active-session prompt action", async () => {
    const controller = createSessionActionsController({
      role: "writer",
      cwd: "/tmp",
      sessionDir: "/tmp/sessions",
      getSession: () => ({ prompt: vi.fn() }) as unknown as AgentSession,
      getSessionManager: () => ({ getEntries: () => [] }) as unknown as SessionManager,
      getModelSetupState: () => ({
        requirement: "ready",
        providers: [],
        availableModels: [],
      }),
      askUserBridge: { answer: () => true, cancel: () => true },
      runtime: {
        newSession: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
      },
      sendBoot: vi.fn(),
      broadcastState: vi.fn(),
      broadcastSessions: vi.fn(),
      now: () => 123,
    });

    // Chat prompts must go through the session-addressed chat-run API
    // (http-routes), which owns model-setup gating and action IDs; the
    // controller no longer carries an implicit active-session mutation.
    expect("handlePrompt" in controller).toBe(false);
  });

  it("renames the live current session through the current session manager", async () => {
    const appendSessionInfo = vi.fn();
    const sessionManager = {
      getSessionFile: () => "/tmp/current-session.jsonl",
      appendSessionInfo,
    } as unknown as SessionManager;
    const controller = createSessionActionsController({
      role: "writer",
      cwd: "/tmp",
      sessionDir: "/tmp/sessions",
      getSession: () => ({}) as AgentSession,
      getSessionManager: () => sessionManager,
      getModelSetupState: () => ({
        requirement: "ready",
        providers: [],
        availableModels: [],
      }),
      askUserBridge: { answer: () => true, cancel: () => true },
      runtime: {
        newSession: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
      },
      sendBoot: vi.fn(),
      broadcastState: vi.fn(),
      broadcastSessions: vi.fn(),
    });

    await controller.handleRenameSession("/tmp/current-session.jsonl", " Macro watchlist ");

    expect(appendSessionInfo).toHaveBeenCalledWith("Macro watchlist");
  });

  it("dedupes retried ask_user answers by action id", async () => {
    const answer = vi.fn(() => true);
    const sessionManager = {
      getSessionId: () => "session-1",
    } as unknown as SessionManager;
    const controller = createSessionActionsController({
      role: "writer",
      cwd: "/tmp",
      sessionDir: "/tmp/sessions",
      getSession: () => ({}) as AgentSession,
      getSessionManager: () => sessionManager,
      getModelSetupState: () => ({
        requirement: "ready",
        providers: [],
        availableModels: [],
      }),
      askUserBridge: { answer, cancel: () => true },
      runtime: {
        newSession: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
      },
      sendBoot: vi.fn(),
      broadcastState: vi.fn(),
      broadcastSessions: vi.fn(),
      localSessionCoordinator: createLocalSessionCoordinator(),
    });

    await controller.handleAskUserAnswer("ask-1", "Yes", {
      actionId: "ask-action-1",
      sessionId: "session-1",
      source: "browser",
    });
    await controller.handleAskUserAnswer("ask-1", "Yes", {
      actionId: "ask-action-1",
      sessionId: "session-1",
      source: "browser",
    });

    expect(answer).toHaveBeenCalledOnce();
  });

  it("requires coordinated ask_user answers to name their target session", async () => {
    const answer = vi.fn(() => true);
    const sessionManager = {
      getSessionId: () => "session-1",
    } as unknown as SessionManager;
    const controller = createSessionActionsController({
      role: "writer",
      cwd: "/tmp",
      sessionDir: "/tmp/sessions",
      getSession: () => ({}) as AgentSession,
      getSessionManager: () => sessionManager,
      getModelSetupState: () => ({
        requirement: "ready",
        providers: [],
        availableModels: [],
      }),
      askUserBridge: { answer, cancel: () => true },
      runtime: {
        newSession: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
      },
      sendBoot: vi.fn(),
      broadcastState: vi.fn(),
      broadcastSessions: vi.fn(),
      localSessionCoordinator: createLocalSessionCoordinator(),
    });

    await expect(
      controller.handleAskUserAnswer("ask-1", "Yes", {
        actionId: "ask-action-1",
        source: "browser",
      }),
    ).rejects.toThrow("sessionId is required");
    expect(answer).not.toHaveBeenCalled();
  });

  it("rejects ask_user actions for unknown non-current sessions instead of falling back", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const answer = vi.fn();
      const controller = createSessionActionsController({
        role: "writer",
        cwd,
        sessionDir,
        getSession: () => ({}) as AgentSession,
        getSessionManager: () => currentManager,
        getModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
        askUserBridge: { answer, cancel: vi.fn() },
        runtime: {
          newSession: async () => ({ cancelled: false }),
          switchSession: async () => ({ cancelled: false }),
        },
        sendBoot: vi.fn(),
        broadcastState: vi.fn(),
        broadcastSessions: vi.fn(),
        localSessionCoordinator: createLocalSessionCoordinator(),
      });

      await expect(
        controller.handleAskUserAnswer("ask-1", "Yes", {
          actionId: "ask-action-1",
          sessionId: "missing-session",
          source: "browser",
        }),
      ).rejects.toThrow("Unknown saved session");
      expect(answer).not.toHaveBeenCalled();
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("proxies ask_user answers from non-owner GUI windows", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    const originalFetch = globalThis.fetch;
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const targetManager = SessionManager.create(cwd, sessionDir);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        targetManager.getSessionFile() ?? "",
        `${JSON.stringify({
          type: "session",
          version: 1,
          id: targetManager.getSessionId(),
          timestamp: new Date().toISOString(),
          cwd,
        })}\n`,
      );
      await acquireWriterLock(writerLockScopeForSession(targetManager), "gui", {
        pid: 999_999,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
      });
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      globalThis.fetch = fetchMock as typeof fetch;
      const controller = createSessionActionsController({
        role: "follower",
        cwd,
        sessionDir,
        getSession: () => ({}) as AgentSession,
        getSessionManager: () => currentManager,
        getModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
        askUserBridge: { answer: vi.fn(), cancel: vi.fn() },
        runtime: {
          newSession: async () => ({ cancelled: false }),
          switchSession: async () => ({ cancelled: false }),
        },
        sendBoot: vi.fn(),
        broadcastState: vi.fn(),
        broadcastSessions: vi.fn(),
        localSessionCoordinator: createLocalSessionCoordinator(),
      });

      await controller.handleAskUserAnswer("ask-1", "Yes", {
        actionId: "ask-action-1",
        sessionId: targetManager.getSessionId(),
        source: "browser",
      });

      expect(fetchMock).toHaveBeenCalledWith(
        new URL("http://127.0.0.1:25432/api/local-coordinator/ask-user"),
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "x-opencandle-coordinator-secret": "secret",
          }),
          body: JSON.stringify({
            sessionId: targetManager.getSessionId(),
            actionId: "ask-action-1",
            actionType: "ask_user.answer",
            payload: { id: "ask-1", answer: "Yes" },
          }),
        }),
      );
    } finally {
      globalThis.fetch = originalFetch;
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("does not proxy ask_user answers to TUI-owned sessions", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    const originalFetch = globalThis.fetch;
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const targetManager = SessionManager.create(cwd, sessionDir);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        targetManager.getSessionFile() ?? "",
        `${JSON.stringify({
          type: "session",
          version: 1,
          id: targetManager.getSessionId(),
          timestamp: new Date().toISOString(),
          cwd,
        })}\n`,
      );
      await acquireWriterLock(writerLockScopeForSession(targetManager), "tui", {
        pid: 999_999,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
      });
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      globalThis.fetch = fetchMock as typeof fetch;
      const controller = createSessionActionsController({
        role: "follower",
        cwd,
        sessionDir,
        getSession: () => ({}) as AgentSession,
        getSessionManager: () => currentManager,
        getModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
        askUserBridge: { answer: vi.fn(), cancel: vi.fn() },
        runtime: {
          newSession: async () => ({ cancelled: false }),
          switchSession: async () => ({ cancelled: false }),
        },
        sendBoot: vi.fn(),
        broadcastState: vi.fn(),
        broadcastSessions: vi.fn(),
        localSessionCoordinator: createLocalSessionCoordinator(),
      });

      await expect(
        controller.handleAskUserAnswer("ask-1", "Yes", {
          actionId: "ask-action-1",
          sessionId: targetManager.getSessionId(),
          source: "browser",
        }),
      ).rejects.toThrow("OpenCandle is reconnecting to this session.");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("proxies ask_user answers for non-current sessions from writer windows", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    const originalFetch = globalThis.fetch;
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const targetManager = SessionManager.create(cwd, sessionDir);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        targetManager.getSessionFile() ?? "",
        `${JSON.stringify({
          type: "session",
          version: 1,
          id: targetManager.getSessionId(),
          timestamp: new Date().toISOString(),
          cwd,
        })}\n`,
      );
      await acquireWriterLock(writerLockScopeForSession(targetManager), "gui", {
        pid: 999_999,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
      });
      const fetchMock = vi.fn(
        async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      globalThis.fetch = fetchMock as typeof fetch;
      const answer = vi.fn();
      const controller = createSessionActionsController({
        role: "writer",
        cwd,
        sessionDir,
        getSession: () => ({}) as AgentSession,
        getSessionManager: () => currentManager,
        getModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
        askUserBridge: { answer, cancel: vi.fn() },
        runtime: {
          newSession: async () => ({ cancelled: false }),
          switchSession: async () => ({ cancelled: false }),
        },
        sendBoot: vi.fn(),
        broadcastState: vi.fn(),
        broadcastSessions: vi.fn(),
        localSessionCoordinator: createLocalSessionCoordinator(),
      });

      await controller.handleAskUserAnswer("ask-1", "Yes", {
        actionId: "ask-action-1",
        sessionId: targetManager.getSessionId(),
        source: "browser",
      });

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(answer).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("answers ask_user locally for a reopened session whose run this process owns", async () => {
    await withNonCurrentSession(async ({ cwd, sessionDir, currentManager, targetManager }) => {
      await acquireWriterLock(writerLockScopeForSession(targetManager), "gui", {
        pid: process.pid,
        coordinatorEndpoint: "http://127.0.0.1:25432",
        coordinatorSecret: "secret",
      });
      const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const answer = vi.fn(() => true);
      const cancel = vi.fn(() => true);
      const controller = makeWriterController({
        cwd,
        sessionDir,
        currentManager,
        askUserBridge: { answer, cancel },
      });
      const action = { sessionId: targetManager.getSessionId(), source: "browser" as const };

      await controller.handleAskUserAnswer("ask-1", "Yes", { ...action, actionId: "a-1" });
      await controller.handleAskUserCancel("ask-2", { ...action, actionId: "a-2" });

      expect(answer).toHaveBeenCalledWith("ask-1", "Yes");
      expect(cancel).toHaveBeenCalledWith("ask-2");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("answers ask_user locally when the bridge holds the pending prompt for that session", async () => {
    await withNonCurrentSession(async ({ cwd, sessionDir, currentManager, targetManager }) => {
      const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const answer = vi.fn(() => true);
      const cancel = vi.fn(() => true);
      const has = vi.fn(
        (id: string, sessionId?: string) =>
          id === "ask-1" && sessionId === targetManager.getSessionId(),
      );
      const controller = makeWriterController({
        cwd,
        sessionDir,
        currentManager,
        askUserBridge: { answer, cancel, has },
      });

      await controller.handleAskUserAnswer("ask-1", "Yes", {
        actionId: "a-1",
        sessionId: targetManager.getSessionId(),
        source: "browser",
      });

      expect(answer).toHaveBeenCalledWith("ask-1", "Yes");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("answers and cancels ask_user locally on the coordinator receiver path", async () => {
    await withNonCurrentSession(async ({ cwd, sessionDir, currentManager, targetManager }) => {
      const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const answer = vi.fn(() => true);
      const cancel = vi.fn(() => true);
      const controller = makeWriterController({
        cwd,
        sessionDir,
        currentManager,
        askUserBridge: { answer, cancel },
      });
      const action = {
        sessionId: targetManager.getSessionId(),
        source: "browser" as const,
        allowProxy: false,
      };

      await controller.handleAskUserAnswer("ask-1", "No", { ...action, actionId: "a-1" });
      await controller.handleAskUserCancel("ask-2", { ...action, actionId: "a-2" });

      expect(answer).toHaveBeenCalledWith("ask-1", "No");
      expect(cancel).toHaveBeenCalledWith("ask-2");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("rejects starting a new session while the current session has an active run token", async () => {
    const session = {} as AgentSession;
    const state = createSessionCancellationState();
    startSessionRun(state);
    attachSessionCancellationState(session, state);
    const { controller, newSession } = makeController({ session });

    await expect(controller.handleNewSession()).rejects.toThrow(
      "Session already has an active run",
    );
    expect(newSession).not.toHaveBeenCalled();
  });

  it("rejects starting a new session while the current session is streaming", async () => {
    const session = { isStreaming: true, pendingMessageCount: 0 } as unknown as AgentSession;
    const { controller, newSession } = makeController({ session });

    await expect(controller.handleNewSession()).rejects.toThrow(
      "Session already has an active run",
    );
    expect(newSession).not.toHaveBeenCalled();
  });

  it("rejects starting a new session while the current session has pending messages", async () => {
    const session = { isStreaming: false, pendingMessageCount: 1 } as unknown as AgentSession;
    const { controller, newSession } = makeController({ session });

    await expect(controller.handleNewSession()).rejects.toThrow(
      "Session already has an active run",
    );
    expect(newSession).not.toHaveBeenCalled();
  });

  it("rejects opening another session while the current session has an active run", async () => {
    const session = {} as AgentSession;
    const state = createSessionCancellationState();
    startSessionRun(state);
    attachSessionCancellationState(session, state);
    const { controller, switchSession } = makeController({ session });

    await expect(controller.handleOpenSession("/tmp/sessions/other.jsonl")).rejects.toThrow(
      "Session already has an active run",
    );
    expect(switchSession).not.toHaveBeenCalled();
  });

  it("rejects deleting the current session while it has an active run without deleting the file", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const manager = SessionManager.create(cwd, sessionDir);
      manager.appendMessage({ role: "user", content: "Still running" });
      manager.appendMessage(assistantMessage("Still running response"));
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error("Expected session file");

      const session = {} as AgentSession;
      const state = createSessionCancellationState();
      startSessionRun(state);
      attachSessionCancellationState(session, state);
      const { controller, newSession } = makeController({
        session,
        sessionManager: manager,
        cwd,
        sessionDir,
      });

      await expect(controller.handleDeleteSession({ send: vi.fn() }, sessionFile)).rejects.toThrow(
        "Session already has an active run",
      );
      expect(existsSync(sessionFile)).toBe(true);
      expect(newSession).not.toHaveBeenCalled();
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("starts a separate fresh session while the current session has an active run", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const current = SessionManager.create(cwd, sessionDir);
      const session = {} as AgentSession;
      const state = createSessionCancellationState();
      startSessionRun(state);
      attachSessionCancellationState(session, state);
      const detachedSessions = createDetachedSessionRegistry();
      const { controller, newSession } = makeController({
        session,
        sessionManager: current,
        cwd,
        sessionDir,
        detachedSessions,
      });

      const result = await controller.handleNewSession({ allowDetached: true });

      // The running session is never torn down: the Pi runtime keeps it.
      expect(newSession).not.toHaveBeenCalled();
      const detached = result?.detachedSessionManager;
      expect(detached).toBeDefined();
      expect(detached?.getSessionId()).not.toBe(current.getSessionId());
      expect(detached?.getSessionDir()).toBe(current.getSessionDir());
      expect(detachedSessions.get(detached?.getSessionId() ?? "")).toBe(detached);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it("keeps the runtime session when a run was admitted but has not reached the model yet", async () => {
    const detachedSessions = createDetachedSessionRegistry();
    // Setup phase: the run is registered for admission, but the session has
    // no cancellation token, stream, or pending message yet.
    const { controller, newSession } = makeController({
      session: { isStreaming: false, pendingMessageCount: 0 } as unknown as AgentSession,
      detachedSessions,
    });

    const result = await controller.handleNewSession({
      allowDetached: true,
      currentRunAdmitted: true,
    });

    expect(newSession).not.toHaveBeenCalled();
    expect(result?.detachedSessionManager).toBeDefined();
    await expect(controller.handleNewSession({ currentRunAdmitted: true })).rejects.toThrow(
      "Session already has an active run",
    );
    expect(newSession).not.toHaveBeenCalled();
  });

  it("still switches the runtime to a fresh session when the idle path allows detaching", async () => {
    const detachedSessions = createDetachedSessionRegistry();
    const { controller, newSession } = makeController({
      session: { isStreaming: false, pendingMessageCount: 0 } as unknown as AgentSession,
      detachedSessions,
    });

    const result = await controller.handleNewSession({ allowDetached: true });

    expect(newSession).toHaveBeenCalledOnce();
    expect(result?.detachedSessionManager).toBeUndefined();
  });

  it("still starts a fresh session when the current session is idle", async () => {
    const { controller, newSession } = makeController({
      session: { isStreaming: false, pendingMessageCount: 0 } as unknown as AgentSession,
    });

    await controller.handleNewSession();

    expect(newSession).toHaveBeenCalledOnce();
  });

  it("still deletes a non-current saved session while the current session has an active run", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const targetManager = SessionManager.create(cwd, sessionDir);
      targetManager.appendMessage({ role: "user", content: "Delete me" });
      targetManager.appendMessage(assistantMessage("Deleted response"));
      const targetFile = targetManager.getSessionFile();
      if (!targetFile) throw new Error("Expected target session file");

      const session = {} as AgentSession;
      const state = createSessionCancellationState();
      startSessionRun(state);
      attachSessionCancellationState(session, state);
      const { controller, newSession } = makeController({
        session,
        sessionManager: currentManager,
        cwd,
        sessionDir,
      });

      await controller.handleDeleteSession({ send: vi.fn() }, targetFile);

      expect(existsSync(targetFile)).toBe(false);
      expect(newSession).not.toHaveBeenCalled();
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["an admitted run", "Session already has an active run"],
    ["a live writer lock", "This chat is open in another OpenCandle window"],
  ])("refuses to delete a non-current session that has %s", async (holder, message) => {
    const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
    const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
    try {
      const currentManager = SessionManager.create(cwd, sessionDir);
      const targetManager = SessionManager.create(cwd, sessionDir);
      targetManager.appendMessage({ role: "user", content: "Still running" });
      targetManager.appendMessage(assistantMessage("First step"));
      const targetFile = targetManager.getSessionFile();
      if (!targetFile) throw new Error("Expected target session file");
      const targetId = targetManager.getSessionId();
      let admitted = holder === "an admitted run";
      if (!admitted) await acquireWriterLock(targetFile, "tui", { pid: process.ppid });
      const { controller } = makeController({
        sessionManager: currentManager,
        cwd,
        sessionDir,
        hasActiveRun: (sessionId) => admitted && sessionId === targetId,
      });

      await expect(controller.handleDeleteSession({ send: vi.fn() }, targetFile)).rejects.toThrow(
        message,
      );
      expect(existsSync(targetFile)).toBe(true);

      admitted = false;
      releaseWriterLock(targetFile, process.ppid);
      await controller.handleDeleteSession({ send: vi.fn() }, targetFile);
      expect(existsSync(targetFile)).toBe(false);
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await rm(sessionDir, { recursive: true, force: true });
    }
  });
});

async function withNonCurrentSession(
  run: (context: {
    cwd: string;
    sessionDir: string;
    currentManager: SessionManager;
    targetManager: SessionManager;
  }) => Promise<void>,
): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "opencandle-session-actions-cwd-"));
  const sessionDir = mkdtempSync(join(tmpdir(), "opencandle-session-actions-sessions-"));
  const originalFetch = globalThis.fetch;
  try {
    const currentManager = SessionManager.create(cwd, sessionDir);
    const targetManager = SessionManager.create(cwd, sessionDir);
    writeFileSync(
      targetManager.getSessionFile() ?? "",
      `${JSON.stringify({
        type: "session",
        version: 1,
        id: targetManager.getSessionId(),
        timestamp: new Date().toISOString(),
        cwd,
      })}\n`,
    );
    await run({ cwd, sessionDir, currentManager, targetManager });
  } finally {
    globalThis.fetch = originalFetch;
    await rm(cwd, { recursive: true, force: true });
    await rm(sessionDir, { recursive: true, force: true });
  }
}

function makeWriterController(options: {
  cwd: string;
  sessionDir: string;
  currentManager: SessionManager;
  askUserBridge: {
    answer: (id: string, answer: string) => boolean;
    cancel: (id: string) => boolean;
    has?: (id: string, sessionId?: string) => boolean;
  };
}) {
  return createSessionActionsController({
    role: "writer",
    cwd: options.cwd,
    sessionDir: options.sessionDir,
    getSession: () => ({}) as AgentSession,
    getSessionManager: () => options.currentManager,
    getModelSetupState: () => ({ requirement: "ready", providers: [], availableModels: [] }),
    askUserBridge: options.askUserBridge,
    runtime: {
      newSession: async () => ({ cancelled: false }),
      switchSession: async () => ({ cancelled: false }),
    },
    sendBoot: vi.fn(),
    broadcastState: vi.fn(),
    broadcastSessions: vi.fn(),
    localSessionCoordinator: createLocalSessionCoordinator(),
  });
}

function makeController(
  options: {
    session?: AgentSession;
    sessionManager?: SessionManager;
    newSession?: () => Promise<{ cancelled: boolean }>;
    switchSession?: (path: string) => Promise<{ cancelled: boolean }>;
    cwd?: string;
    sessionDir?: string;
    detachedSessions?: DetachedSessionRegistry;
    hasActiveRun?: (sessionId: string) => boolean;
  } = {},
) {
  const newSession = vi.fn(options.newSession ?? (async () => ({ cancelled: false })));
  const switchSession = vi.fn(options.switchSession ?? (async () => ({ cancelled: false })));
  const controller = createSessionActionsController({
    role: "writer",
    cwd: options.cwd ?? "/tmp",
    sessionDir: options.sessionDir ?? "/tmp/sessions",
    getSession: () => options.session ?? ({} as AgentSession),
    getSessionManager: () =>
      options.sessionManager ??
      ({ getEntries: () => [], getSessionFile: () => null } as unknown as SessionManager),
    getModelSetupState: () => ({ requirement: "ready", providers: [], availableModels: [] }),
    askUserBridge: { answer: () => true, cancel: () => true },
    runtime: { newSession, switchSession },
    sendBoot: vi.fn(),
    broadcastState: vi.fn(),
    broadcastSessions: vi.fn(),
    detachedSessions: options.detachedSessions,
    hasActiveRun: options.hasActiveRun,
  });
  return { controller, newSession, switchSession };
}

function assistantMessage(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-responses",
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
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}
