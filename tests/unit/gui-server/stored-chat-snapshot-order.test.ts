import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackgroundQuoteRefreshes } from "../../../gui/server/background-quotes.js";
import { createHttpRequestHandler } from "../../../gui/server/http-routes.js";
import type { ToolInvokeController } from "../../../gui/server/invoke-tool.js";
import type { ModelSetupController } from "../../../gui/server/model-setup.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import type { QuoteSnapshotStore } from "../../../gui/server/quote-snapshot-store.js";
import type { SessionActionsController } from "../../../gui/server/session-actions.js";
import type { WsClient } from "../../../gui/server/websocket.js";
import { acquireWriterLock, writerLockScopeForSession } from "../../../gui/server/writer-lock.js";
import { createWsHub, type WsHub } from "../../../gui/server/ws-hub.js";

const GUI_TOKEN = "gui-private-token";
const OWNER_SECRET = "owner-coordinator-secret";

// Issue #363: a stored chat's snapshots must reach the browser in the order
// they were requested, whichever path asked for them, so the browser never
// gets older entries after newer ones.
describe("stored-chat snapshot order", () => {
  let cwd: string;
  let sessionDir: string;
  const servers: Server[] = [];

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "opencandle-snapshot-order-cwd-"));
    sessionDir = mkdtempSync(join(tmpdir(), "opencandle-snapshot-order-sessions-"));
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close));
    await rm(cwd, { recursive: true, force: true });
    await rm(sessionDir, { recursive: true, force: true });
  });

  it("sends a proxied run's snapshot after a snapshot of the same chat queued before it", async () => {
    const stored = SessionManager.create(cwd, sessionDir);
    stored.appendMessage({ role: "user", content: "first question", timestamp: 1 });
    stored.appendMessage(assistantMessage("first answer"));
    const storedFile = stored.getSessionFile() ?? "";
    const current = SessionManager.inMemory(cwd);

    // The coordinator owning the stored chat is another process: it appends
    // the run's reply to the stored transcript and streams the run back.
    const owner = await listen(
      servers,
      createServer((req, res) => {
        void req.resume().on("end", () => {
          const ownerView = SessionManager.open(storedFile, sessionDir, cwd);
          ownerView.appendMessage({ role: "user", content: "second question", timestamp: 3 });
          ownerView.appendMessage(assistantMessage("second answer"));
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end('data: {"type":"run.completed"}\n\n');
        });
      }),
    );
    await acquireWriterLock(writerLockScopeForSession(stored), "gui", {
      pid: process.ppid,
      coordinatorEndpoint: owner.endpoint,
      coordinatorSecret: OWNER_SECRET,
    });

    // The first preview waits, so the snapshot queued before the run is
    // still in flight when the proxied run finishes.
    let releaseFirstPreview = () => {};
    const firstPreview = new Promise<void>((resolve) => {
      releaseFirstPreview = resolve;
    });
    let previews = 0;
    const modelSetupController = {
      ...fakeModelSetupController(),
      buildSessionModelState: async () => {
        previews += 1;
        if (previews === 1) await firstPreview;
        return { currentModel: "test/test-model" };
      },
    } as ModelSetupController;

    const client = createFakeClient();
    const wsHub = createWsHub({
      role: "follower",
      lock: { role: "follower" },
      cwd,
      sessionDir,
      getSession: () => fakeSession(),
      getSessionManager: () => current,
      backgroundQuoteRefreshes: new BackgroundQuoteRefreshes(),
      askUserBridge: { getPrompts: () => [] },
      modelSetupController,
      toolInvokeController: {} as ToolInvokeController,
      sessionActionsController: {} as SessionActionsController,
      onClientCountChanged: vi.fn(),
      acceptWebSocketFn: () => client,
    });
    wsHub.handleUpgrade(
      { url: "/ws" } as IncomingMessage,
      { destroy: vi.fn() } as unknown as Duplex,
    );

    const { endpoint, handled } = await listenAsGui(servers, {
      cwd,
      sessionDir,
      role: "follower",
      current,
      wsHub,
      modelSetupController,
    });

    wsHub.broadcastSessionSnapshot(stored);
    const response = await postRun(endpoint, stored, "chat-proxied");
    expect(response.status).toBe(200);
    await response.text();
    await Promise.all(handled);
    releaseFirstPreview();

    const snapshots = () =>
      client.messages.filter((message) => asRecord(message).type === "session.snapshot");
    await vi.waitFor(() => expect(snapshots()).toHaveLength(2));
    expect(snapshots().map((message) => entryCount(message))).toEqual([2, 4]);
  });

  // Two processes writing one transcript would run and bill the prompt twice.
  describe("while another live process owns the chat", () => {
    async function runAgainstForeignOwner(role: "writer" | "follower", ownerEndpoint?: string) {
      const stored = SessionManager.create(cwd, sessionDir);
      stored.appendMessage({ role: "user", content: "first question", timestamp: 1 });
      stored.appendMessage(assistantMessage("first answer"));
      const storedFile = stored.getSessionFile() ?? "";
      await acquireWriterLock(writerLockScopeForSession(stored), "tui", {
        pid: process.ppid,
        coordinatorEndpoint: ownerEndpoint,
        coordinatorSecret: ownerEndpoint ? OWNER_SECRET : undefined,
      });
      const prompt = vi.fn(async () => {});
      const { endpoint, handled } = await listenAsGui(servers, {
        cwd,
        sessionDir,
        role,
        current: stored,
        wsHub: {
          broadcastState: vi.fn(),
          broadcastSessionSnapshot: vi.fn(),
        } as unknown as WsHub,
        modelSetupController: fakeModelSetupController(),
        session: { ...fakeSession(), prompt } as unknown as AgentSession,
      });
      const before = readFileSync(storedFile, "utf8");

      const response = await postRun(endpoint, stored, "chat-blocked");
      const text = await response.text();
      await Promise.all(handled);

      expect({ status: response.status, text }).toEqual({
        status: 409,
        text: expect.stringContaining('"code":"syncing"'),
      });
      expect(prompt).not.toHaveBeenCalled();
      expect(readFileSync(storedFile, "utf8")).toBe(before);
    }

    it.each(["writer", "follower"] as const)(
      "refuses a run the owner could not be reached for (%s)",
      async (role) => {
        const gone: Server[] = [];
        const { endpoint } = await listen(gone, createServer());
        await Promise.all(gone.map(close));
        await runAgainstForeignOwner(role, endpoint);
      },
    );

    it("refuses a follower's run when the owner takes no forwarded runs", async () => {
      await runAgainstForeignOwner("follower");
    });
  });
});

/** Serves the real GUI routes as one GUI process with `current` open. */
async function listenAsGui(
  servers: Server[],
  options: {
    cwd: string;
    sessionDir: string;
    role: "writer" | "follower";
    current: SessionManager;
    wsHub: WsHub;
    modelSetupController: ModelSetupController;
    session?: AgentSession;
  },
): Promise<{ endpoint: string; handled: Promise<void>[] }> {
  const session = options.session ?? fakeSession();
  const handler = createHttpRequestHandler({
    host: "127.0.0.1",
    port: 0,
    webDist: join(options.cwd, "missing-web-dist"),
    role: options.role,
    cwd: options.cwd,
    agentDir: join(options.cwd, ".agent"),
    sessionDir: options.sessionDir,
    privateApiSessionToken: GUI_TOKEN,
    localCoordinatorEndpoint: "",
    localCoordinatorSecret: "gui-unused-secret",
    allowRemotePrivateApi: false,
    getSession: () => session,
    getSessionManager: () => options.current,
    createSessionForManager: async () => ({ session }),
    wsHub: options.wsHub,
    modelSetupController: options.modelSetupController,
    sessionActionsController: {} as SessionActionsController,
    toolInvokeController: {} as ToolInvokeController,
    quoteSnapshotStore: fakeQuoteSnapshotStore(),
    indicesSnapshotStore: fakeIndicesStore(),
  });
  const handled: Promise<void>[] = [];
  const { endpoint } = await listen(
    servers,
    createServer((req: IncomingMessage, res: ServerResponse) => {
      handled.push(handler(req, res));
    }),
  );
  return { endpoint, handled };
}

function postRun(endpoint: string, chat: SessionManager, actionId: string): Promise<Response> {
  return fetch(`${endpoint}/api/sessions/${chat.getSessionId()}/runs`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: privateApiCookieHeader(GUI_TOKEN),
    },
    body: JSON.stringify({ prompt: "second question", actionId }),
  });
}

function entryCount(message: unknown): number {
  const entries = asRecord(message).entries;
  return Array.isArray(entries) ? entries.length : -1;
}

function assistantMessage(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-responses",
    provider: "test",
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
    timestamp: 2,
  };
}

function fakeSession(): AgentSession {
  return {
    isStreaming: false,
    pendingMessageCount: 0,
    subscribe: () => () => {},
  } as unknown as AgentSession;
}

function fakeModelSetupController(): ModelSetupController {
  return {
    buildCurrentModelSetupState: () => ({
      requirement: "ready",
      providers: [],
      availableModels: [],
    }),
    handleSaveModelApiKey: async () => {},
    handleSaveProviderApiKey: async () => {},
    handleSelectModel: async () => {},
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

function createFakeClient(): WsClient & { messages: unknown[] } {
  const messages: unknown[] = [];
  return {
    messages,
    send: (message) => messages.push(message),
    close: vi.fn(),
    onMessage: () => {},
    onClose: () => {},
  };
}

async function listen(servers: Server[], server: Server): Promise<{ endpoint: string }> {
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
