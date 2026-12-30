import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";
import { createHttpRequestHandler } from "../../gui/server/http-routes.js";
import type { ToolInvokeController } from "../../gui/server/invoke-tool.js";
import type { ModelSetupController } from "../../gui/server/model-setup.js";
import type { QuoteSnapshotStore } from "../../gui/server/quote-snapshot-store.js";
import type { SessionActionsController } from "../../gui/server/session-actions.js";
import type { WsClient } from "../../gui/server/websocket.js";
import type { WsHub } from "../../gui/server/ws-hub.js";

type RouteOptions = Parameters<typeof createHttpRequestHandler>[0];

/** Inert collaborators for the real HTTP routes. A test overrides only what it watches. */
export function fakeWsHub(overrides: Partial<WsHub> = {}): WsHub {
  return {
    handleUpgrade: vi.fn(),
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
    ...overrides,
  };
}

export function fakeModelSetupController(
  overrides: Partial<ModelSetupController> = {},
): ModelSetupController {
  return {
    buildCurrentModelSetupState: () => ({
      requirement: "ready",
      providers: [],
      availableModels: [],
    }),
    handleSaveModelApiKey: async () => {},
    handleSaveProviderApiKey: async () => {},
    handleSelectModel: async () => {},
    ...overrides,
  };
}

export function fakeSessionActionsController(
  overrides: Partial<SessionActionsController> = {},
): SessionActionsController {
  return {
    handleAskUserAnswer: async () => {},
    handleAskUserCancel: async () => {},
    handleNewSession: async () => {},
    handleRenameSession: async () => {},
    handleDeleteSession: async () => {},
    ...overrides,
  };
}

export function fakeToolInvokeController(
  overrides: Partial<ToolInvokeController> = {},
): ToolInvokeController {
  return {
    handleToolInvoke: async () => {
      throw new Error("this test does not expect a tool call");
    },
    handleToolInvokeMessage: async () => {},
    ...overrides,
  };
}

/** Starts the real HTTP routes on a free port, with inert collaborators unless overridden. */
export async function startRouteServer(
  overrides: Partial<RouteOptions>,
  /** Collects requests the handler itself failed to answer; without it they fail the run. */
  rejections?: unknown[],
): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const unexpected = () => {
    throw new Error("this test does not expect an agent session");
  };
  const options: RouteOptions = {
    host: "127.0.0.1",
    port: 0,
    webDist: "/missing-web-dist",
    role: "writer",
    cwd: process.cwd(),
    agentDir: "/missing-agent-dir",
    sessionDir: "/missing-session-dir",
    privateApiSessionToken: "route-test-token",
    localCoordinatorEndpoint: "",
    localCoordinatorSecret: "coordinator-secret",
    allowRemotePrivateApi: false,
    getSession: unexpected,
    getSessionManager: unexpected,
    createSessionForManager: async () => unexpected(),
    wsHub: fakeWsHub(),
    modelSetupController: fakeModelSetupController(),
    sessionActionsController: fakeSessionActionsController(),
    toolInvokeController: fakeToolInvokeController(),
    quoteSnapshotStore: {
      get: async () => ({ updatedAt: new Date().toISOString(), quotes: [] }),
      invalidate: vi.fn(),
    } as unknown as QuoteSnapshotStore,
    indicesSnapshotStore: {
      get: async () => ({ updatedAt: new Date().toISOString(), indices: [] }),
      invalidate: vi.fn(),
    } as never,
  };
  // Copies getters as getters, so a test can change `role` while the server runs.
  Object.defineProperties(options, Object.getOwnPropertyDescriptors(overrides));
  const handler = createHttpRequestHandler(options);
  const server = createServer((req, res) => {
    const handled = handler(req, res);
    if (!rejections) return;
    handled.catch((error: unknown) => {
      rejections.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  return { endpoint: await listen(server), close: () => closeServer(server) };
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/** Sends the run and Stop requests a browser tab sends for one chat. */
export function runClient(endpoint: () => string, headers: Record<string, string>) {
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${endpoint()}/api/sessions/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return {
    postRun: (sessionId: string, body: Record<string, unknown>) =>
      post(`${encodeURIComponent(sessionId)}/runs`, body),
    postCancel: (sessionId: string, body: Record<string, unknown>) =>
      post(`${encodeURIComponent(sessionId)}/run-cancel`, body),
  };
}

export const testModel = { provider: "test-provider", id: "test-model" };

/** The model lookups a run makes before it prompts; only the test model exists. */
export const testModelRuntime = {
  refresh: () => undefined,
  getError: () => undefined,
  getModels: () => [testModel],
  getAvailableSnapshot: () => [testModel],
  getModel: () => undefined,
  hasConfiguredAuth: () => true,
};

/** An idle agent session whose `prompt` the test supplies. */
export function fakeAgentSession(
  sessionManager: SessionManager,
  prompt: (text: string) => Promise<void>,
): AgentSession {
  return {
    modelRuntime: testModelRuntime,
    model: testModel,
    sessionManager,
    isStreaming: false,
    pendingMessageCount: 0,
    subscribe: () => () => {},
    dispose: () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    abort: async () => {},
    prompt,
  } as unknown as AgentSession;
}

export function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function assistantMessage(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-responses",
    provider: "test",
    model: "test-model",
    usage: emptyUsage(),
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

/** Options for the real `createWsHub`: a writer with one idle, empty chat open. */
export function hubOptions(cwd: string, sessionDir: string) {
  return {
    role: "writer",
    lock: { role: "writer" },
    cwd,
    sessionDir,
    getSession: () =>
      ({
        modelRuntime: { refresh: vi.fn() },
        subscribe: vi.fn(() => vi.fn()),
      }) as unknown as AgentSession,
    getSessionManager: () =>
      ({
        getSessionId: () => "session-1",
        getSessionName: () => "Macro session",
        getEntries: () => [],
      }) as unknown as SessionManager,
    askUserBridge: { getPrompts: () => [] },
    modelSetupController: fakeModelSetupController(),
    toolInvokeController: {} as ToolInvokeController,
    sessionActionsController: {} as SessionActionsController,
  };
}

/** A browser tab's socket that records what the server sends and what it listens for. */
export function createFakeClient(): WsClient & {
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
