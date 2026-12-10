/**
 * HTTP integration proof for issue #386: a message sent while a stored chat's
 * model change is still pending (for example while it waits out a crashed
 * process's writer lock) goes after the change. It runs on the picked model
 * when the change lands, and is not sent when the change fails, so the reply
 * never comes from the model the user just switched away from.
 *
 * Boundary: the same as stored-chat-model-change-admission.test.ts: a real
 * `node:http` server around `createHttpRequestHandler`, the real model-setup
 * controller and run registry, and real Pi `SessionManager`s. The seams are a
 * fake model turn and a one-shot gate that holds the next writer-lock
 * acquisition (the model change's) open.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createHttpRequestHandler,
  resolveSessionManagerById,
} from "../../../gui/server/http-routes.js";
import type { ToolInvokeController } from "../../../gui/server/invoke-tool.js";
import {
  createModelSetupController,
  type ModelSetupController,
} from "../../../gui/server/model-setup.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import type { QuoteSnapshotStore } from "../../../gui/server/quote-snapshot-store.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import type { SessionActionsController } from "../../../gui/server/session-actions.js";
import { acquireWriterLock, readWriterLock } from "../../../gui/server/writer-lock.js";
import type { WsHub } from "../../../gui/server/ws-hub.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const lockGate = vi.hoisted(() => ({
  entered: undefined as undefined | (() => void),
  release: undefined as undefined | Promise<void>,
}));

// One-shot: hold the next writer-lock acquisition open, then let every later
// acquisition through untouched.
vi.mock("../../../src/pi/session-writer-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/pi/session-writer-lock.js")>();
  return {
    ...actual,
    acquireWriterLock: async (...args: Parameters<typeof actual.acquireWriterLock>) => {
      const release = lockGate.release;
      lockGate.release = undefined;
      if (release) {
        lockGate.entered?.();
        await release;
      }
      return actual.acquireWriterLock(...args);
    },
  };
});

const privateApiSessionToken = "stored-chat-pick-before-send-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
// The model each fake turn ran on, read from the transcript it was given.
const runModels: Array<string | undefined> = [];

describe("a message sent while a stored chat's model change is pending (#386)", () => {
  let server: Server;
  let endpoint: string;
  let tempRoot: string;
  let previousHome: string | undefined;
  let cwd: string;
  let sessionDir: string;
  let controller: ModelSetupController;
  const runRegistry = createGuiRunRegistry();
  const handlerRejections: unknown[] = [];

  beforeAll(async () => {
    previousHome = process.env.OPENCANDLE_HOME;
    tempRoot = mkdtempSync(join(tmpdir(), "oc-pick-before-send-"));
    process.env.OPENCANDLE_HOME = join(tempRoot, "home");
    cwd = join(tempRoot, "cwd");
    sessionDir = join(tempRoot, "sessions");

    const currentManager = SessionManager.create(cwd, sessionDir);
    const { modelRuntime } = await createTestModelRuntime({
      google: { type: "api_key", key: "test-key" },
      openai: { type: "api_key", key: "test-key" },
    });
    const settingsManager = SettingsManager.inMemory();
    controller = createModelSetupController({
      role: "writer",
      getSession: () => ({ modelRuntime, setModel: vi.fn(), settingsManager }) as never,
      getSessionManager: () => currentManager,
      broadcastState: vi.fn(),
      settingsManager,
      resolveSessionManager: (sessionId) =>
        resolveSessionManagerById(
          { cwd, sessionDir, getSessionManager: () => currentManager },
          sessionId,
        ),
      hasActiveRun: runRegistry.has,
    });

    const handler = createHttpRequestHandler({
      host: "127.0.0.1",
      port: 0,
      webDist: "/missing-web-dist",
      role: "writer",
      cwd,
      agentDir: "/missing-agent-dir",
      sessionDir,
      privateApiSessionToken,
      localCoordinatorEndpoint: "",
      localCoordinatorSecret: "coordinator-secret",
      allowRemotePrivateApi: false,
      getSession: () => fakeAgentSession(currentManager),
      getSessionManager: () => currentManager,
      createSessionForManager: async (sessionManager) => ({
        session: fakeAgentSession(sessionManager),
      }),
      wsHub: fakeWsHub(),
      modelSetupController: controller,
      sessionActionsController: fakeSessionActionsController(),
      toolInvokeController: fakeToolInvokeController(),
      quoteSnapshotStore: fakeQuoteSnapshotStore(),
      indicesSnapshotStore: fakeIndicesStore(),
      runRegistry,
    });
    server = createServer((req, res) => {
      void handler(req, res).catch((error: unknown) => {
        handlerRejections.push(error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    lockGate.release = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (previousHome === undefined) delete process.env.OPENCANDLE_HOME;
    else process.env.OPENCANDLE_HOME = previousHome;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  function storedChat() {
    const stored = SessionManager.create(cwd, sessionDir);
    stored.appendModelChange("google", "gemini-2.5-flash");
    stored.appendMessage({ role: "user", content: "Earlier question", timestamp: Date.now() });
    stored.appendMessage(assistantMessage("Earlier answer"));
    const file = String(stored.getSessionFile());
    return {
      id: stored.getSessionId(),
      file,
      reopen: () => SessionManager.open(file, sessionDir, cwd),
    };
  }

  /** Starts a pick whose writer-lock wait stays open until `release` is called. */
  async function pendingPick(chatId: string) {
    const entered = createDeferred<void>();
    const gate = createDeferred<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = gate.promise;
    const pick = controller.handleSelectModel("openai", "gpt-5.5", chatId);
    void pick.catch(() => {});
    await entered.promise;
    return { pick, release: () => gate.resolve() };
  }

  function send(chatId: string, actionId: string, prompt: string) {
    return fetch(`${endpoint}/api/sessions/${encodeURIComponent(chatId)}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json", ...trustedHeaders },
      body: JSON.stringify({ sessionId: chatId, actionId, prompt }),
    });
  }

  it("runs a message sent during the pick on the picked model, after the pick", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const run = send(chat.id, "pick-then-ask", "Next?");
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The message waits: it is not admitted while the pick is pending.
    expect(runRegistry.has(chat.id)).toBe(false);

    release();
    await pick;
    const response = await run;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");

    expect(runModels.at(-1)).toBe("gpt-5.5");
    const onDisk = chat.reopen();
    const branch = onDisk.getBranch();
    const changeIndex = branch.findIndex(
      (entry) => entry.type === "model_change" && entry.modelId === "gpt-5.5",
    );
    const answerIndex = branch.findIndex((entry) =>
      JSON.stringify(entry).includes("Answer to Next?"),
    );
    expect(changeIndex).toBeGreaterThan(-1);
    expect(answerIndex).toBeGreaterThan(changeIndex);
    expect(branch).toHaveLength(onDisk.getEntries().length);
    expect(handlerRejections).toHaveLength(0);
  });

  it("does not send a message when the pick it waited for fails, and says why", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);
    // A live process takes the chat while the pick waits, so the pick fails.
    await acquireWriterLock(chat.file, "tui", { pid: process.ppid, ownerId: "live-other" });

    const run = send(chat.id, "pick-fails", "Next?");
    // The message reaches the server while the pick is still pending.
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await expect(pick).rejects.toThrow("open in another OpenCandle window");
    const response = await run;

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("model_change_failed");
    expect(body.error).toBe(
      "Not sent: the switch to openai/gpt-5.5 did not apply. This chat is open in another OpenCandle window or a running tool. Close it there, then change its model.",
    );
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Next?");
    expect(readWriterLock(chat.file)?.ownerId).toBe("live-other");
  });

  it("starts a message stopped during the pick as a stopped turn that never runs", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);
    const turnsBefore = runModels.length;

    const run = send(chat.id, "stopped-while-waiting", "Next?");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stop = await fetch(`${endpoint}/api/sessions/${encodeURIComponent(chat.id)}/run-cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", ...trustedHeaders },
      body: JSON.stringify({
        sessionId: chat.id,
        actionId: "stop-1",
        targetActionId: "stopped-while-waiting",
      }),
    });
    expect(stop.status).toBe(200);
    release();
    await pick;

    const text = await (await run).text();
    expect(text).toContain("Run stopped.");
    expect(runModels.length).toBe(turnsBefore);
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Answer to Next?");
  });

  it("waits for a pick made after the message as well, and runs on that later pick", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const run = send(chat.id, "pick-send-pick", "Next?");
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The user changes their mind while the first pick still waits.
    const secondPick = controller.handleSelectModel("google", "gemini-2.5-pro", chat.id);
    release();
    await pick;
    await secondPick;
    const response = await run;

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");
    expect(runModels.at(-1)).toBe("gemini-2.5-pro");
    const branch = chat.reopen().getBranch();
    const laterPickIndex = branch.findIndex(
      (entry) => entry.type === "model_change" && entry.modelId === "gemini-2.5-pro",
    );
    const answerIndex = branch.findIndex((entry) =>
      JSON.stringify(entry).includes("Answer to Next?"),
    );
    expect(laterPickIndex).toBeGreaterThan(-1);
    expect(answerIndex).toBeGreaterThan(laterPickIndex);
  });

  it("keeps a failed pick's refusal when a reasoning change queued after it succeeds", async () => {
    const chat = storedChat();
    const currentLevel = (await controller.buildSessionModelState?.(chat.reopen()))
      ?.currentThinkingLevel;
    expect(currentLevel).toBeTruthy();
    const { pick, release } = await pendingPick(chat.id);
    await acquireWriterLock(chat.file, "tui", { pid: process.ppid, ownerId: "live-other-2" });
    // Re-selecting the level the chat already has needs no write, so it succeeds.
    const reasoning = controller.handleSetThinkingLevel?.(String(currentLevel), chat.id);

    const run = send(chat.id, "pick-fails-then-reasoning", "Next?");
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await expect(pick).rejects.toThrow("open in another OpenCandle window");
    await reasoning;
    const response = await run;

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("model_change_failed");
    expect(body.error).toContain("Not sent: the switch to openai/gpt-5.5 did not apply.");
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Next?");
  });

  it("admits one of two messages sent during the pick and reports the other as busy", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const first = send(chat.id, "queued-1", "First?");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = send(chat.id, "queued-2", "Second?");
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await pick;

    const statuses = await Promise.all(
      [first, second].map(async (response) => (await response).status),
    );
    // Either message may win; exactly one runs.
    expect([...statuses].sort()).toEqual([200, 409]);
  });
});

function fakeAgentSession(sessionManager: SessionManager): AgentSession {
  const model = { provider: "test-provider", id: "test-model" };
  const session = {
    modelRuntime: {
      refresh: () => undefined,
      getError: () => undefined,
      getModels: () => [model],
      getAvailableSnapshot: () => [model],
      getModel: () => undefined,
      hasConfiguredAuth: () => true,
    },
    model,
    sessionManager,
    isStreaming: false,
    pendingMessageCount: 0,
    subscribe: () => () => {},
    dispose: () => {},
    abort: async () => {},
    prompt: async (prompt: string) => {
      runModels.push(sessionManager.buildSessionContext().model?.modelId);
      sessionManager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
      sessionManager.appendMessage(assistantMessage(`Answer to ${prompt}`));
    },
  };
  return session as unknown as AgentSession;
}

function assistantMessage(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-completions",
    provider: "test-provider",
    model: "test-model",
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

function fakeWsHub(): WsHub {
  return {
    handleUpgrade: vi.fn(),
    getClientCount: () => 0,
    closeClients: vi.fn(),
    sendBoot: vi.fn(),
    buildBootstrapPayload: async () => ({}),
    broadcast: vi.fn(),
    broadcastModelSetup: vi.fn(),
    broadcastState: vi.fn(),
    broadcastSessionSnapshot: vi.fn(),
    broadcastSessions: vi.fn(),
    buildStateSnapshot: () => ({ sessionId: "session", state: {}, entries: [], events: [] }),
    currentChatEvents: () => [],
    subscribeToSessionEvents: () => () => {},
  } as unknown as WsHub;
}

function fakeSessionActionsController(): SessionActionsController {
  return {
    handleAskUserAnswer: async () => {},
    handleAskUserCancel: async () => {},
    handleNewSession: async () => {},
    handleOpenSession: async () => {},
    handleRenameSession: async () => {},
    handleDeleteSession: async () => {},
  };
}

function fakeToolInvokeController(): ToolInvokeController {
  return {
    handleToolInvoke: async () => {
      throw new Error("not used by model change admission tests");
    },
    handleToolInvokeMessage: async () => {},
  };
}

function fakeQuoteSnapshotStore(): QuoteSnapshotStore {
  return {
    get: async () => ({ updatedAt: new Date().toISOString(), quotes: [] }),
    invalidate: vi.fn(),
  } as unknown as QuoteSnapshotStore;
}

function fakeIndicesStore() {
  return {
    get: async () => ({ updatedAt: new Date().toISOString(), indices: [] }),
    invalidate: vi.fn(),
  } as never;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
