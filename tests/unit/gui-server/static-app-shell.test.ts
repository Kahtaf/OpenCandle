import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHttpRequestHandler } from "../../../gui/server/http-routes.js";
import type { ToolInvokeController } from "../../../gui/server/invoke-tool.js";
import type { ModelSetupController } from "../../../gui/server/model-setup.js";
import type { QuoteSnapshotStore } from "../../../gui/server/quote-snapshot-store.js";
import type { SessionActionsController } from "../../../gui/server/session-actions.js";
import type { WsHub } from "../../../gui/server/ws-hub.js";

const APP_SHELL = "<!doctype html><title>OpenCandle app shell</title>";

describe("static app shell fallback", () => {
  let server: Server;
  let endpoint: string;
  let webDist: string;

  beforeAll(async () => {
    webDist = mkdtempSync(join(tmpdir(), "oc-web-dist-"));
    writeFileSync(join(webDist, "index.html"), APP_SHELL);
    mkdirSync(join(webDist, "assets"));
    writeFileSync(join(webDist, "assets", "app.js"), "export {};");
    const unavailable = () => {
      throw new Error("not used by static asset tests");
    };
    const handler = createHttpRequestHandler({
      host: "127.0.0.1",
      port: 0,
      webDist,
      role: "follower",
      cwd: process.cwd(),
      agentDir: "/missing-agent-dir",
      sessionDir: "/missing-session-dir",
      privateApiSessionToken: "static-app-shell-token",
      localCoordinatorEndpoint: "",
      localCoordinatorSecret: "coordinator-secret",
      allowRemotePrivateApi: false,
      getSession: unavailable,
      getSessionManager: unavailable,
      createSessionForManager: async () => unavailable(),
      wsHub: {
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
      } as unknown as WsHub,
      modelSetupController: {} as ModelSetupController,
      sessionActionsController: {} as SessionActionsController,
      toolInvokeController: {} as ToolInvokeController,
      quoteSnapshotStore: {} as QuoteSnapshotStore,
    });
    server = createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    rmSync(webDist, { recursive: true, force: true });
  });

  async function get(path: string) {
    const response = await fetch(`${endpoint}${path}`);
    return { status: response.status, body: await response.text() };
  }

  it.each(["/symbol/AAPL", "/symbol/TEVA.TA", "/symbol/BRK.B", "/symbol/7203.T"])(
    "serves the app shell for the client route %s",
    async (path) => {
      await expect(get(path)).resolves.toEqual({ status: 200, body: APP_SHELL });
    },
  );

  it("still serves real static files", async () => {
    await expect(get("/assets/app.js")).resolves.toEqual({ status: 200, body: "export {};" });
  });

  it.each(["/assets/missing.js", "/favicon.ico", "/symbol.js"])(
    "still 404s the missing static file %s",
    async (path) => {
      expect((await get(path)).status).toBe(404);
    },
  );

  it.each(["/assets", "/assets/"])(
    "answers a request for the directory %s and keeps serving",
    async (path) => {
      await expect(get(path)).resolves.toEqual({ status: 200, body: APP_SHELL });
      await expect(get("/assets/app.js")).resolves.toEqual({ status: 200, body: "export {};" });
    },
  );
});
