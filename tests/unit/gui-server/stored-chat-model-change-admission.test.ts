/**
 * HTTP integration proof for #343: a stored chat's model or thinking change
 * that lands while a chat run is being admitted in this process is refused,
 * so the run never appends from a leaf that predates the change.
 *
 * Defect: the run registers in the run registry before it holds the chat's
 * writer lock, and the model change only counted a run as busy once the lock
 * was held. A change in that window was written through its own
 * SessionManager, then the run appended from its older leaf and left the
 * change on an abandoned branch.
 *
 * Boundary: a real ephemeral `node:http` server around the real
 * `createHttpRequestHandler`, the real model-setup controller wired the way
 * `gui/server/server.ts` wires it, the real run registry, and real Pi
 * `SessionManager`s in a temp session directory. The seams are a fake model
 * turn and a one-shot gate at the writer-lock module boundary that holds the
 * run's lock acquisition open.
 */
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
import { readWriterLock } from "../../../gui/server/writer-lock.js";
import type { WsHub } from "../../../gui/server/ws-hub.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const lockGate = vi.hoisted(() => ({
  entered: undefined as undefined | (() => void),
  release: undefined as undefined | Promise<void>,
}));

// One-shot: hold the next writer-lock acquisition (the run's) open, then let
// every later acquisition through untouched.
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

const privateApiSessionToken = "stored-chat-model-change-admission-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };

describe("stored chat model change during run admission (#343)", () => {
  let server: Server;
  let endpoint: string;
  let tempRoot: string;
  let previousHome: string | undefined;
  let cwd: string;
  let sessionDir: string;
  let storedFile: string;
  let storedId: string;
  let controller: ModelSetupController;
  const runRegistry = createGuiRunRegistry();
  const handlerRejections: unknown[] = [];
  const release = createDeferred<void>();

  beforeAll(async () => {
    previousHome = process.env.OPENCANDLE_HOME;
    tempRoot = mkdtempSync(join(tmpdir(), "oc-model-change-admission-"));
    process.env.OPENCANDLE_HOME = join(tempRoot, "home");
    cwd = join(tempRoot, "cwd");
    sessionDir = join(tempRoot, "sessions");

    const stored = SessionManager.create(cwd, sessionDir);
    stored.appendModelChange("google", "gemini-2.5-flash");
    stored.appendMessage({ role: "user", content: "Earlier question", timestamp: Date.now() });
    stored.appendMessage(assistantMessage("Earlier answer"));
    storedId = stored.getSessionId();
    storedFile = String(stored.getSessionFile());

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
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    release.resolve();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (previousHome === undefined) delete process.env.OPENCANDLE_HOME;
    else process.env.OPENCANDLE_HOME = previousHome;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("refuses the change while the run is admitted, and the next change lands on the run's branch", async () => {
    const entered = createDeferred<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = release.promise;

    const run = fetch(`${endpoint}/api/sessions/${encodeURIComponent(storedId)}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json", ...trustedHeaders },
      body: JSON.stringify({ sessionId: storedId, actionId: "admission-run", prompt: "Next?" }),
    });
    // The run is admitted and waiting for the chat's writer lock.
    await entered.promise;
    expect(runRegistry.has(storedId)).toBe(true);

    await expect(controller.handleSelectModel("openai", "gpt-5.5", storedId)).rejects.toThrow(
      "Wait for this chat's reply to finish",
    );
    await expect(controller.handleSetThinkingLevel?.("high", storedId)).rejects.toThrow(
      "Wait for this chat's reply to finish",
    );
    // The refused change left the chat's lock free for the run.
    expect(readWriterLock(storedFile)).toBeNull();

    release.resolve();
    const response = await run;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");
    await vi.waitFor(() => expect(runRegistry.has(storedId)).toBe(false));

    // Idle again: the change applies to the transcript the next run reads.
    await controller.handleSelectModel("openai", "gpt-5.5", storedId);

    const onDisk = SessionManager.open(storedFile, sessionDir, cwd);
    expect(onDisk.buildSessionContext().model).toEqual({ provider: "openai", modelId: "gpt-5.5" });
    // Nothing sits on an abandoned branch: the run's reply and the change are
    // both on the path the next run continues from.
    expect(onDisk.getBranch()).toHaveLength(onDisk.getEntries().length);
    expect(JSON.stringify(onDisk.getBranch())).toContain("Answer to Next?");
    expect(handlerRejections).toHaveLength(0);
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
