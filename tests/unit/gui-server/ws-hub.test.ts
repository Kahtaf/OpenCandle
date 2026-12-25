import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import {
  type AgentSession,
  type SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";
import type { ToolInvokeController } from "../../../gui/server/invoke-tool.js";
import type { ModelSetupController } from "../../../gui/server/model-setup.js";
import type { SessionActionsController } from "../../../gui/server/session-actions.js";
import type { WsClient } from "../../../gui/server/websocket.js";
import { acquireWriterLock, writerLockScopeForSession } from "../../../gui/server/writer-lock.js";
import { createWsHub } from "../../../gui/server/ws-hub.js";
import type { ChatEvent } from "../../../gui/shared/chat-events.js";
import { reduceChatEvents } from "../../../gui/shared/event-reducer.js";

describe("GUI WS hub", () => {
  let cwd: string;
  let sessionDir: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "opencandle-ws-hub-cwd-"));
    sessionDir = mkdtempSync(join(tmpdir(), "opencandle-ws-hub-sessions-"));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
    await rm(sessionDir, { recursive: true, force: true });
  });

  it("sends boot payloads and stops broadcasting to a closed client", async () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      lock: {
        role: "writer",
        processKind: "gui",
        coordinatorEndpoint: "http://127.0.0.1:25000",
        coordinatorSecret: "owner-secret",
      },
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);

    expect(client.messages[0]).toMatchObject({
      type: "boot",
      role: "writer",
      coordination: {
        sessionId: "session-1",
        status: "ready",
        marketStateWritable: true,
        ownerKind: "gui",
      },
      sessionId: "session-1",
      modelSetup: { requirement: "ready" },
    });
    expect(JSON.stringify(client.messages[0])).not.toContain("owner-secret");
    expect(client.messages[1]).toMatchObject({
      type: "state.snapshot",
      sessionId: "session-1",
      entries: [],
    });
    await vi.waitFor(() =>
      expect(client.messages.some((message) => asRecord(message).type === "sessions")).toBe(true),
    );

    const received = client.messages.length;
    client.closeHandlers[0]?.();
    hub.broadcastState();

    expect(client.messages).toHaveLength(received);
  });

  it("rejects untrusted websocket upgrades before accepting the client", () => {
    const acceptWebSocketFn = vi.fn(() => createFakeClient());
    const socket = { destroy: vi.fn() } as unknown as Duplex;
    const hub = createWsHub({
      ...baseHubOptions(),
      isTrustedRequest: () => false,
      acceptWebSocketFn,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, socket);

    expect(acceptWebSocketFn).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledOnce();
  });

  it("closes one client whose boot payload fails to build instead of throwing out of the upgrade (#407)", () => {
    const client = createFakeClient();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const hub = createWsHub({
      ...baseHubOptions(),
      getSessionManager: () =>
        ({
          getSessionId: () => "session-1",
          getSessionName: () => "Macro session",
          getEntries: () => {
            throw new Error("session file could not be read");
          },
        }) as unknown as SessionManager,
      acceptWebSocketFn: () => client,
    });

    expect(() =>
      hub.handleUpgrade(
        { url: "/ws" } as IncomingMessage,
        { destroy: vi.fn() } as unknown as Duplex,
      ),
    ).not.toThrow();

    expect(client.close).toHaveBeenCalledOnce();
    hub.broadcast({ type: "sessions" });
    expect(client.messages).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("event=ws_boot_failed"),
      expect.any(Error),
    );
    log.mockRestore();
  });

  it("sends dispatch errors back to the client", async () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "follower",
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    client.messageHandlers[0]?.({ type: "preferences.delete" });

    await vi.waitFor(() =>
      expect(client.messages).toContainEqual({
        type: "error",
        message: "OpenCandle is reconnecting to this session.",
      }),
    );
  });

  it("echoes the failing request's actionId so the browser can attribute the error", async () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "follower",
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    client.messageHandlers[0]?.({
      type: "preferences.delete",
      actionId: "model-setup-save-api-key-123",
    });

    await vi.waitFor(() =>
      expect(client.messages).toContainEqual({
        type: "error",
        actionId: "model-setup-save-api-key-123",
        message: "OpenCandle is reconnecting to this session.",
      }),
    );
  });

  it("includes public owner kind in boot and bootstrap coordination state", async () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "follower",
      lock: {
        role: "writer",
        processKind: "tui",
        coordinatorEndpoint: "http://127.0.0.1:25000",
        coordinatorSecret: "owner-secret",
      },
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    const bootstrap = await hub.buildBootstrapPayload();

    expect(client.messages[0]).toMatchObject({
      type: "boot",
      role: "follower",
      coordination: { sessionId: "session-1", status: "syncing", ownerKind: "tui" },
    });
    expect(bootstrap).toMatchObject({
      role: "follower",
      coordination: { sessionId: "session-1", status: "syncing", ownerKind: "tui" },
    });
    expect(JSON.stringify(client.messages[0])).not.toContain("owner-secret");
    expect(JSON.stringify(bootstrap)).not.toContain("owner-secret");
  });

  it("reports coordination.marketStateWritable=false for a follower process so the browser cannot treat it as writable", async () => {
    // The local (loopback) runtime never proxies market-state mutations to
    // another process's writer lock the way the hosted runtime forwards
    // actions to its elected writer -- only chat-run requests are proxied
    // cross-process. A follower GUI process must therefore report
    // coordination.marketStateWritable: false, or the client's shared
    // actionSurfaceRole() helper (built for the hosted proxy case, where
    // coordination.marketStateWritable is unconditionally true) will treat this
    // follower as a writer and leave mutation controls enabled for a
    // request the server will reject. supportsSessionActions stays
    // unreported here (true is not this test's concern) because that flag
    // also gates the chat composer, and a local follower's chat prompts do
    // still queue behind the writer.
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "follower",
      lock: { role: "writer", processKind: "tui" },
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    const bootstrap = await hub.buildBootstrapPayload();

    expect(client.messages[0]).toMatchObject({
      type: "boot",
      role: "follower",
      coordination: { marketStateWritable: false },
    });
    expect(bootstrap).toMatchObject({
      role: "follower",
      coordination: { marketStateWritable: false },
    });
  });

  it("refreshes coordination in state snapshot broadcasts", () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "follower",
      lock: {
        role: "writer",
        processKind: "tui",
        coordinatorEndpoint: "http://127.0.0.1:25000",
        coordinatorSecret: "owner-secret",
      },
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    hub.broadcastState();

    const snapshots = client.messages.filter(
      (message) => asRecord(message).type === "state.snapshot",
    );
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      expect(snapshot).toMatchObject({
        coordination: { sessionId: "session-1", status: "syncing", ownerKind: "tui" },
      });
      expect(JSON.stringify(snapshot)).not.toContain("owner-secret");
    }
  });

  it("does not start the 30-second refresh for a browser that left during boot", () => {
    vi.useFakeTimers();
    try {
      const client = createFakeClient();
      client.send = () => {
        for (const close of client.closeHandlers) close();
      };
      const hub = createWsHub({ ...baseHubOptions(), acceptWebSocketFn: () => client });

      hub.handleUpgrade(
        { url: "/ws" } as IncomingMessage,
        { destroy: vi.fn() } as unknown as Duplex,
      );

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-sends session ownership every 30 seconds while a browser is connected", () => {
    vi.useFakeTimers();
    try {
      const client = createFakeClient();
      let sessionManager = baseHubOptions().getSessionManager();
      const hub = createWsHub({
        ...baseHubOptions(),
        getSessionManager: () => sessionManager,
        acceptWebSocketFn: () => client,
      });
      const snapshots = () =>
        client.messages.filter((message) => asRecord(message).type === "state.snapshot").length;
      vi.advanceTimersByTime(60_000);
      hub.handleUpgrade(
        { url: "/ws" } as IncomingMessage,
        { destroy: vi.fn() } as unknown as Duplex,
      );
      expect(snapshots()).toBe(1);

      vi.advanceTimersByTime(30_000);
      expect(snapshots()).toBe(2);
      expect(client.messages.at(-1)).toMatchObject({ coordination: { status: "ready" } });

      // A snapshot that cannot be built is skipped; the next one still goes out.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const readable = sessionManager;
      sessionManager = {
        ...readable,
        getEntries: () => {
          throw new Error("session file could not be read");
        },
      } as unknown as SessionManager;
      vi.advanceTimersByTime(30_000);
      expect(snapshots()).toBe(2);
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
      sessionManager = readable;
      vi.advanceTimersByTime(30_000);
      expect(snapshots()).toBe(3);

      client.closeHandlers[0]?.();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // The live stream never draws a failure card for an empty reply; the browser
  // replaces its transcript with each state.snapshot, so the snapshot sent when
  // the run ends is what the user sees.
  it("sends a run-end snapshot without the failure card when the run recovered from an empty reply", () => {
    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const reply = (text: string, input: number) => ({
      role: "assistant",
      content: text ? [{ type: "text", text }] : [],
      api: "openai-completions",
      provider: "openai",
      model: "test",
      usage: { ...usage, input, totalTokens: input },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    const entry = (id: string, fields: Record<string, unknown>) =>
      ({ id, parentId: null, timestamp: "2026-12-08T00:00:00.000Z", ...fields }) as SessionEntry;
    // A silent overflow, Pi's compaction, then the answer the run went on to give.
    const entries = [
      entry("u1", {
        type: "message",
        message: { role: "user", content: "What is NVDA?", timestamp: Date.now() },
      }),
      entry("a1", { type: "message", message: reply("", 1_048_600) }),
      entry("c1", {
        type: "compaction",
        summary: "## Goal\nSummary of the earlier chat.",
        firstKeptEntryId: "u1",
        tokensBefore: 1_048_600,
        details: { readFiles: [], modifiedFiles: [] },
        fromHook: false,
      }),
      entry("a2", {
        type: "message",
        message: reply("NVDA closed at its last recorded price.", 12),
      }),
    ];
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      getSession: () =>
        ({
          modelRegistry: { refresh: vi.fn() },
          subscribe: vi.fn(() => vi.fn()),
          isStreaming: false,
          pendingMessageCount: 0,
        }) as unknown as AgentSession,
      getSessionManager: () =>
        ({
          getSessionId: () => "session-1",
          getSessionName: () => "NVDA",
          getEntries: () => entries,
        }) as unknown as SessionManager,
      acceptWebSocketFn: () => client,
    });
    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);

    hub.broadcastState();

    const runEnd = client.messages
      .map(asRecord)
      .filter((message) => message.type === "state.snapshot")
      .at(-1);
    const visibleRows = (events: ChatEvent[]) =>
      reduceChatEvents(events)
        .messages.filter((message) => message.text !== "" || message.customType)
        .map((message) => ({
          role: message.role,
          text: message.text,
          customType: message.customType,
        }));
    const shown = visibleRows(runEnd?.events as ChatEvent[]);
    expect(shown).toEqual([
      { role: "user", text: "What is NVDA?", customType: undefined },
      { role: "assistant", text: "NVDA closed at its last recorded price.", customType: undefined },
    ]);
    // A reload of the stored chat shows the same.
    expect(visibleRows(sessionEntriesToChatEvents(entries, { sessionId: "session-1" }))).toEqual(
      shown,
    );
  });

  it("derives boot coordination from the current session lock", async () => {
    const client = createFakeClient();
    const sessionManager = SessionManager.create(cwd, sessionDir);
    await acquireWriterLock(writerLockScopeForSession(sessionManager), "tui", {
      pid: 999_999,
      coordinatorEndpoint: "http://127.0.0.1:25000",
      coordinatorSecret: "owner-secret",
    });
    const hub = createWsHub({
      ...baseHubOptions(),
      role: "writer",
      lock: { role: "writer", processKind: "gui", pid: process.pid },
      getSessionManager: () => sessionManager,
      acceptWebSocketFn: () => client,
    });

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    const bootstrap = await hub.buildBootstrapPayload();

    expect(client.messages[0]).toMatchObject({
      type: "boot",
      role: "writer",
      sessionId: sessionManager.getSessionId(),
      coordination: {
        sessionId: sessionManager.getSessionId(),
        status: "syncing",
        ownerKind: "tui",
      },
    });
    expect(bootstrap).toMatchObject({
      role: "writer",
      sessionId: sessionManager.getSessionId(),
      coordination: {
        sessionId: sessionManager.getSessionId(),
        status: "syncing",
        ownerKind: "tui",
      },
    });
    expect(JSON.stringify(client.messages[0])).not.toContain("owner-secret");
  });

  it("broadcasts targeted snapshots without changing the current session payload", async () => {
    const client = createFakeClient();
    const hub = createWsHub({
      ...baseHubOptions(),
      acceptWebSocketFn: () => client,
    });
    const sessionManager = {
      getSessionId: () => "session-2",
      getSessionName: () => "Historical session",
      getEntries: () => [],
    } as unknown as SessionManager;

    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    hub.broadcastSessionSnapshot(sessionManager);

    await vi.waitFor(() =>
      expect(
        client.messages.find((message) => asRecord(message).type === "session.snapshot"),
      ).toMatchObject({
        type: "session.snapshot",
        sessionId: "session-2",
        entries: [],
        events: [{ type: "session.updated", sessionId: "session-2", title: "Historical session" }],
      }),
    );
  });

  describe("session-addressed model commands (issue #217)", () => {
    const stored = {
      getSessionId: () => "session-2",
      getSessionName: () => "Historical session",
      getEntries: () => [],
    } as unknown as SessionManager;

    async function hubWithController(controller: Partial<ModelSetupController>) {
      const client = createFakeClient();
      const hub = createWsHub({
        ...baseHubOptions(),
        modelSetupController: {
          ...baseHubOptions().modelSetupController,
          buildCurrentSessionModelState: () => ({ currentModel: "for/session-1" }),
          buildSessionModelState: async (sessionManager: SessionManager) => ({
            currentModel: `for/${sessionManager.getSessionId()}`,
          }),
          ...controller,
        } as ModelSetupController,
        acceptWebSocketFn: () => client,
      });
      hub.handleUpgrade(
        { url: "/ws" } as IncomingMessage,
        { destroy: vi.fn() } as unknown as Duplex,
      );
      // Let boot finish (its session list arrives asynchronously) before
      // asserting on what the command itself broadcasts.
      await vi.waitFor(() =>
        expect(client.messages.some((message) => asRecord(message).type === "sessions")).toBe(true),
      );
      client.messages.length = 0;
      return { client, hub };
    }

    it("sends a session's snapshots in order when an earlier one waits longer for its model", async () => {
      let releaseFirst = () => {};
      const firstModel = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const models = ["slow/first", "fast/second"];
      const { client, hub } = await hubWithController({
        buildSessionModelState: async () => {
          const currentModel = models.shift();
          if (currentModel === "slow/first") await firstModel;
          return { currentModel };
        },
      });

      hub.broadcastSessionSnapshot(stored);
      hub.broadcastSessionSnapshot(stored);
      await new Promise((resolve) => setTimeout(resolve, 0));
      releaseFirst();

      await vi.waitFor(() => expect(client.messages).toHaveLength(2));
      expect(client.messages.map((message) => asRecord(message).sessionModel)).toEqual([
        { currentModel: "slow/first" },
        { currentModel: "fast/second" },
      ]);
    });

    it("still sends the snapshot that clears Stop when the model preview fails (issue #363)", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { client, hub } = await hubWithController({
        buildSessionModelState: async () => {
          throw new Error("model unavailable");
        },
      });

      hub.broadcastSessionSnapshot(stored);

      await vi.waitFor(() => expect(client.messages).toHaveLength(1));
      expect(client.messages[0]).toMatchObject({
        type: "session.snapshot",
        sessionId: "session-2",
        activeRun: null,
        // Tells a browser that never loaded the chat not to show another chat's model (#398).
        sessionModelUnavailable: true,
      });
      // Without a model the browser keeps the one it already shows.
      expect(JSON.parse(JSON.stringify(client.messages[0]))).not.toHaveProperty("sessionModel");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("model unavailable"));
      warn.mockRestore();
    });

    it("keeps sending snapshots after one fails to build (issue #363)", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const broken = {
        getSessionId: () => "session-2",
        getSessionName: () => "Historical session",
        getEntries: () => {
          throw new Error("transcript unreadable");
        },
      } as unknown as SessionManager;
      const { client, hub } = await hubWithController({});

      hub.broadcastSessionSnapshot(broken);
      hub.broadcastSessionSnapshot(stored);

      await vi.waitFor(() => expect(client.messages).toHaveLength(1));
      expect(client.messages[0]).toMatchObject({
        type: "session.snapshot",
        sessionModel: { currentModel: "for/session-2" },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("transcript unreadable"));
      warn.mockRestore();
    });

    it.each([
      ["model.setup.select_model", { provider: "openai", modelId: "gpt-6-luna" }],
      ["model.setup.set_thinking", { level: "high" }],
    ])("sends %s to the addressed session and broadcasts its snapshot", async (type, payload) => {
      const handleSelectModel = vi.fn(async () => ({
        current: false,
        sessionManager: stored,
      }));
      const handleSetThinkingLevel = vi.fn(async () => ({
        current: false,
        sessionManager: stored,
      }));
      const { client } = await hubWithController({ handleSelectModel, handleSetThinkingLevel });

      client.messageHandlers[0]?.({ type, ...payload, sessionId: " session-2 " });

      await vi.waitFor(() =>
        expect(client.messages.at(-1)).toMatchObject({
          type: "session.snapshot",
          sessionId: "session-2",
          sessionModel: { currentModel: "for/session-2" },
        }),
      );
      const handler =
        type === "model.setup.select_model" ? handleSelectModel : handleSetThinkingLevel;
      expect(handler.mock.calls[0]?.at(-1)).toBe("session-2");
      expect(client.messages.some((message) => asRecord(message).type === "model.setup")).toBe(
        false,
      );
    });

    it("broadcasts model setup and the current state for a current-session change", async () => {
      const handleSelectModel = vi.fn(async () => ({ current: true }));
      const { client } = await hubWithController({ handleSelectModel });

      client.messageHandlers[0]?.({
        type: "model.setup.select_model",
        provider: "openai",
        modelId: "gpt-6-luna",
      });

      await vi.waitFor(() =>
        expect(client.messages.map((message) => asRecord(message).type)).toEqual([
          "model.setup",
          "state.snapshot",
        ]),
      );
      expect(handleSelectModel.mock.calls[0]?.at(-1)).toBeUndefined();
      expect(client.messages.at(-1)).toMatchObject({
        sessionModel: { currentModel: "for/session-1" },
      });
    });

    it("broadcasts availability and the addressed session after a key save", async () => {
      const handleSaveModelApiKey = vi.fn(async () => ({
        current: false,
        sessionManager: stored,
      }));
      const { client } = await hubWithController({ handleSaveModelApiKey });

      client.messageHandlers[0]?.({
        type: "model.setup.save_api_key",
        provider: "google",
        apiKey: "gem-key",
        sessionId: "session-2",
      });

      await vi.waitFor(() =>
        expect(client.messages.map((message) => asRecord(message).type)).toEqual([
          "model.setup",
          "session.snapshot",
        ]),
      );
      expect(handleSaveModelApiKey).toHaveBeenCalledWith("google", "gem-key", "session-2");
    });

    // Issue #386: a key saved on a busy chat keeps the chat's model; the
    // browser that saved it is told why instead of seeing nothing change.
    it("tells the saving browser why a busy chat kept its model", async () => {
      const notice = "Saved the Google Gemini key. This chat keeps its model while its reply runs.";
      const handleSaveModelApiKey = vi.fn(async () => ({
        current: false,
        sessionManager: stored,
        notice,
      }));
      const { client } = await hubWithController({ handleSaveModelApiKey });

      client.messageHandlers[0]?.({
        type: "model.setup.save_api_key",
        actionId: "save-1",
        provider: "google",
        apiKey: "gem-key",
        sessionId: "session-2",
      });

      await vi.waitFor(() =>
        expect(client.messages).toContainEqual({
          type: "model.setup.notice",
          actionId: "save-1",
          notice,
        }),
      );
    });
  });

  function baseHubOptions() {
    return {
      role: "writer",
      lock: { role: "writer" },
      cwd,
      sessionDir,
      getSession: () =>
        ({
          modelRegistry: { refresh: vi.fn() },
          subscribe: vi.fn(() => vi.fn()),
        }) as unknown as AgentSession,
      getSessionManager: () =>
        ({
          getSessionId: () => "session-1",
          getSessionName: () => "Macro session",
          getEntries: () => [],
        }) as unknown as SessionManager,
      askUserBridge: { getPrompts: () => [] },
      modelSetupController: {
        buildCurrentModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
      } as ModelSetupController,
      toolInvokeController: {} as ToolInvokeController,
      sessionActionsController: {} as SessionActionsController,
    };
  }
});

function createFakeClient(): WsClient & {
  messages: unknown[];
  messageHandlers: Array<(message: unknown) => void>;
  closeHandlers: Array<() => void>;
} {
  const messages: unknown[] = [];
  const messageHandlers: Array<(message: unknown) => void> = [];
  const closeHandlers: Array<() => void> = [];
  return {
    messages,
    messageHandlers,
    closeHandlers,
    send: (message) => messages.push(message),
    close: vi.fn(),
    onMessage: (handler) => messageHandlers.push(handler),
    onClose: (handler) => closeHandlers.push(handler),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
