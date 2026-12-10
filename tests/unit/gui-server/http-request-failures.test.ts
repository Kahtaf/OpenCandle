/**
 * A saved chat with one malformed line, or any route that throws, must not take
 * the GUI server down. Boots a real `node:http` server around the real
 * `createHttpRequestHandler` with real session files on disk (#407).
 */
import { appendFileSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHttpRequestHandler } from "../../../gui/server/http-routes.js";
import type { ToolInvokeController } from "../../../gui/server/invoke-tool.js";
import type { MarketIndicesSnapshotStore } from "../../../gui/server/market-indices-snapshot-store.js";
import type { ModelSetupController } from "../../../gui/server/model-setup.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import type { QuoteSnapshotStore } from "../../../gui/server/quote-snapshot-store.js";
import type { SessionActionsController } from "../../../gui/server/session-actions.js";
import type { WsHub } from "../../../gui/server/ws-hub.js";

const privateApiSessionToken = "http-request-failures-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
const UNREADABLE_TOOL_RESULT = "OpenCandle could not read this saved tool result.";

const toolResultLine = (toolName: string, content: unknown) => ({
  role: "toolResult",
  toolCallId: "call-1",
  toolName,
  isError: false,
  timestamp: Date.now(),
  ...(content === undefined ? {} : { content }),
});

// Pi's session listing already skips a file whose message line has no message,
// so those lines are covered at the adapter and projector level only.
const malformedLines: Array<{ name: string; message: unknown }> = [
  { name: "a quote result with no content", message: toolResultLine("get_stock_quote", undefined) },
  {
    name: "an option chain result with no content",
    message: toolResultLine("get_option_chain", undefined),
  },
  {
    name: 'a quote result whose content is "oops"',
    message: toolResultLine("get_stock_quote", "oops"),
  },
];

describe("GUI HTTP server with failing requests", () => {
  let server: Server;
  let endpoint: string;
  let cwd: string;
  let sessionDir: string;
  const sessionIds = new Map<string, string>();
  const currentChatEvents = vi.fn();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  beforeAll(async () => {
    cwd = mkdtempSync(join(tmpdir(), "opencandle-http-failures-cwd-"));
    sessionDir = mkdtempSync(join(tmpdir(), "opencandle-http-failures-sessions-"));
    for (const { name, message } of malformedLines) {
      sessionIds.set(name, writeSessionWithMalformedLine(cwd, sessionDir, message));
    }
    const current = SessionManager.create(cwd, sessionDir);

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
      getSession: () => {
        throw new Error("not used");
      },
      getSessionManager: () => current,
      createSessionForManager: async () => {
        throw new Error("not used");
      },
      wsHub: {
        buildBootstrapPayload: async () => ({ askUserPrompts: [] }),
        currentChatEvents,
      } as unknown as WsHub,
      modelSetupController: {
        buildCurrentModelSetupState: () => ({
          requirement: "ready",
          providers: [],
          availableModels: [],
        }),
      } as unknown as ModelSetupController,
      sessionActionsController: {} as SessionActionsController,
      toolInvokeController: {} as ToolInvokeController,
      quoteSnapshotStore: {} as QuoteSnapshotStore,
      indicesSnapshotStore: {} as MarketIndicesSnapshotStore,
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    log.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(cwd, { recursive: true, force: true });
    await rm(sessionDir, { recursive: true, force: true });
  });

  it.each(malformedLines)(
    "opens a saved chat holding $name, with a placeholder for that result",
    async ({ name }) => {
      const response = await fetch(
        `${endpoint}/api/sessions/${encodeURIComponent(sessionIds.get(name) ?? "")}/bootstrap`,
        { headers: trustedHeaders, signal: AbortSignal.timeout(3_000) },
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as { snapshot: { events: unknown[] } };
      const events = JSON.stringify(body.snapshot.events);
      expect(events).toContain("Show me AAPL");
      expect(events).toContain(UNREADABLE_TOOL_RESULT);
    },
  );

  it("answers 500 when a route throws and keeps serving other requests", async () => {
    currentChatEvents.mockImplementationOnce(() => {
      throw new TypeError("route exploded");
    });

    const failed = await fetch(`${endpoint}/api/session/events`, {
      headers: trustedHeaders,
      signal: AbortSignal.timeout(3_000),
    });

    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "OpenCandle could not complete this request." });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("route exploded"));
    const health = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(3_000) });
    expect(health.status).toBe(200);
  });
});

function writeSessionWithMalformedLine(cwd: string, sessionDir: string, message: unknown): string {
  const session = SessionManager.create(cwd, sessionDir);
  session.appendMessage({ role: "user", content: "Show me AAPL", timestamp: Date.now() });
  const parentId = session.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "Here is AAPL." }],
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
  } as Message);
  const line = {
    type: "message",
    id: "malformed1",
    parentId,
    timestamp: new Date().toISOString(),
    ...(message === undefined ? {} : { message }),
  };
  appendFileSync(session.getSessionFile() ?? "", `${JSON.stringify(line)}\n`);
  return session.getSessionId();
}
