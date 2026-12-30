/**
 * HTTP integration proof for the trusted-GUI auth boundary.
 *
 * Despite living in the unit-project tree, these cases boot a real ephemeral
 * `node:http` server around the real `createHttpRequestHandler` and the real
 * `private-api-access` guard. Only external/heavy collaborators (doctor report,
 * market-state feeds, sparkline, session listing) are stubbed, and each stub is
 * a sentinel spy so an unauthorized request can be shown to never reach the
 * business handler. No live network calls are made; loopback only.
 *
 * This replaces the source-string `it.each` route rows that previously only
 * grepped `http-routes.ts` for the guard call text.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketIndicesSnapshotStore } from "../../../gui/server/market-indices-snapshot-store.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import {
  fakeModelSetupController,
  fakeSessionActionsController,
  fakeToolInvokeController,
  fakeWsHub,
  startRouteServer,
} from "../../support/gui-server.js";

const mocks = vi.hoisted(() => ({
  buildBootstrapPayload: vi.fn(),
  broadcast: vi.fn(),
  broadcastModelSetup: vi.fn(),
  broadcastState: vi.fn(),
  broadcastSessions: vi.fn(),
  handleNewSession: vi.fn(),
  getSessionManager: vi.fn(),
  currentChatEvents: vi.fn(),
  getSession: vi.fn(),
  refresh: vi.fn(),
  handleSaveModelApiKey: vi.fn(),
  handleSelectModel: vi.fn(),
  handleSaveProviderApiKey: vi.fn(),
  buildDoctorReport: vi.fn(),
  buildModelSetupState: vi.fn(),
  listDisplaySessions: vi.fn(),
  indicesGet: vi.fn(),
  fetchTickerLineSparkline: vi.fn(),
  getInstrumentHistorySnapshot: vi.fn(),
  getInstrumentOverviewSnapshot: vi.fn(),
  handleToolInvokeMessage: vi.fn(),
}));

vi.mock("../../../src/doctor/report.js", () => ({
  buildDoctorReport: mocks.buildDoctorReport,
}));

vi.mock("../../../gui/server/ticker-line-sparkline.js", () => ({
  fetchTickerLineSparkline: mocks.fetchTickerLineSparkline,
}));

vi.mock("../../../gui/server/session-list.js", () => ({
  listDisplaySessions: mocks.listDisplaySessions,
}));

vi.mock("../../../gui/server/model-setup.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../gui/server/model-setup.js")>();
  return { ...actual, buildModelSetupState: mocks.buildModelSetupState };
});

vi.mock("../../../gui/server/market-state-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../gui/server/market-state-api.js")>();
  return {
    ...actual,
    getInstrumentHistorySnapshot: mocks.getInstrumentHistorySnapshot,
    getInstrumentOverviewSnapshot: mocks.getInstrumentOverviewSnapshot,
  };
});

const privateApiSessionToken = "route-auth-boundary-session-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
const wrongCookie = privateApiCookieHeader("not-the-session-token");

type RouteBoundaryCase = {
  name: string;
  method: "GET" | "POST";
  path: string;
  sentinel: ReturnType<typeof vi.fn>;
};

/**
 * One row per trusted GUI route whose authorization the old source-string
 * `it.each` asserted. `sentinel` is the first business-handler call the route
 * makes after the guard, so `not.toHaveBeenCalled()` proves the unauthorized
 * request never crossed the boundary.
 */
const routeBoundaryCases: RouteBoundaryCase[] = [
  {
    name: "GET /api/bootstrap",
    method: "GET",
    path: "/api/bootstrap",
    sentinel: mocks.buildBootstrapPayload,
  },
  {
    name: "POST /api/session/new",
    method: "POST",
    path: "/api/session/new",
    sentinel: mocks.handleNewSession,
  },
  {
    name: "GET /api/sessions",
    method: "GET",
    path: "/api/sessions",
    sentinel: mocks.getSessionManager,
  },
  {
    name: "GET /api/session/events",
    method: "GET",
    path: "/api/session/events",
    sentinel: mocks.currentChatEvents,
  },
  {
    name: "POST /api/model-setup/refresh",
    method: "POST",
    path: "/api/model-setup/refresh",
    sentinel: mocks.refresh,
  },
  {
    name: "POST /api/model-setup/api-key",
    method: "POST",
    path: "/api/model-setup/api-key",
    sentinel: mocks.handleSaveModelApiKey,
  },
  {
    name: "POST /api/model-setup/model",
    method: "POST",
    path: "/api/model-setup/model",
    sentinel: mocks.handleSelectModel,
  },
  {
    name: "POST /api/provider-setup/api-key",
    method: "POST",
    path: "/api/provider-setup/api-key",
    sentinel: mocks.handleSaveProviderApiKey,
  },
  {
    name: "GET /api/doctor",
    method: "GET",
    path: "/api/doctor",
    sentinel: mocks.buildDoctorReport,
  },
  {
    name: "GET /api/market-state/indices",
    method: "GET",
    path: "/api/market-state/indices",
    sentinel: mocks.indicesGet,
  },
  {
    name: "GET /api/market-state/sparkline",
    method: "GET",
    path: "/api/market-state/sparkline?symbol=AAPL&assetType=equity",
    sentinel: mocks.fetchTickerLineSparkline,
  },
  {
    name: "GET /api/instruments/history",
    method: "GET",
    path: "/api/instruments/history?symbol=AAPL&range=1D",
    sentinel: mocks.getInstrumentHistorySnapshot,
  },
  {
    name: "GET /api/instruments/overview",
    method: "GET",
    path: "/api/instruments/overview?symbol=AAPL",
    sentinel: mocks.getInstrumentOverviewSnapshot,
  },
];

describe("GUI route authorization HTTP integration", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    mocks.buildBootstrapPayload.mockResolvedValue({});
    mocks.handleNewSession.mockResolvedValue(undefined);
    mocks.getSessionManager.mockReturnValue({ getSessionId: () => "session-1" });
    mocks.currentChatEvents.mockReturnValue([]);
    mocks.getSession.mockReturnValue({ modelRuntime: { refresh: mocks.refresh }, model: {} });
    mocks.refresh.mockResolvedValue(undefined);
    mocks.handleSaveModelApiKey.mockResolvedValue(undefined);
    mocks.handleSelectModel.mockResolvedValue(undefined);
    mocks.handleSaveProviderApiKey.mockResolvedValue(undefined);
    mocks.buildDoctorReport.mockResolvedValue({});
    mocks.buildModelSetupState.mockReturnValue({ requirement: "ready", providers: [] });
    mocks.listDisplaySessions.mockResolvedValue([]);
    mocks.indicesGet.mockResolvedValue({ generatedAt: "2026-01-01T00:00:00.000Z", indices: [] });
    mocks.fetchTickerLineSparkline.mockResolvedValue({
      status: "ok",
      sparkline: { svg: "<svg></svg>", dataAsOf: "2026-01-01T00:00:00.000Z", stale: false },
    });
    mocks.getInstrumentHistorySnapshot.mockResolvedValue({ status: "ok", bars: [] });
    mocks.getInstrumentOverviewSnapshot.mockResolvedValue({ status: "ok", symbol: "AAPL" });

    ({ endpoint, close: closeServer } = await startRouteServer(routes()));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockClear();
  });

  it.each(routeBoundaryCases)(
    "$name rejects missing, wrong, and cross-origin credentials before the handler, then serves a trusted same-origin request",
    async ({ method, path, sentinel }) => {
      const expectDenied = async (headers: Record<string, string>) => {
        sentinel.mockClear();
        const response = await fetch(`${endpoint}${path}`, { method, headers });
        expect(response.status).toBe(403);
        expect(sentinel).not.toHaveBeenCalled();
      };

      await expectDenied({});
      await expectDenied({ cookie: wrongCookie });
      await expectDenied({ ...trustedHeaders, origin: "http://untrusted.example" });

      sentinel.mockClear();
      const authorized = await fetch(`${endpoint}${path}`, { method, headers: trustedHeaders });

      expect(authorized.status).toBe(200);
      expect(sentinel).toHaveBeenCalledTimes(1);
    },
  );
});

describe("direct HTTP responses", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    mocks.buildBootstrapPayload.mockResolvedValue({ sessionId: "session-1" });
    ({ endpoint, close: closeServer } = await startRouteServer(routes()));
  });

  afterAll(async () => {
    await closeServer();
  });

  // Issue #386: the HTTP fallback shows the same notice the socket sends.
  it("returns why a busy chat kept its model with a key save's bootstrap", async () => {
    const notice = "Saved the Google Gemini key. This chat keeps its model while its reply runs.";
    mocks.handleSaveModelApiKey.mockResolvedValueOnce({ current: true, notice });

    const response = await fetch(`${endpoint}/api/model-setup/api-key`, {
      method: "POST",
      headers: { ...trustedHeaders, "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", apiKey: "gem-key" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: "session-1", notice });
  });

  it.each([
    ["/api/tool-invoke", trustedHeaders, true],
    [
      "/api/local-coordinator/tool-invoke",
      { "x-opencandle-coordinator-secret": "coordinator-secret" },
      false,
    ],
  ])("answers a tool invocation posted to %s", async (path, headers, allowProxy) => {
    const post = () =>
      fetch(`${endpoint}${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "session-1",
          actionId: "tool-1",
          toolName: "get_stock_quote",
          args: { symbol: "AAPL" },
          recordTranscript: false,
        }),
      });

    mocks.handleToolInvokeMessage.mockImplementationOnce(async (client) =>
      client.send({ ok: true, result: { toolCallId: "ui-1", content: [] } }),
    );
    const accepted = await post();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ result: { toolCallId: "ui-1", content: [] } });
    expect(mocks.handleToolInvokeMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: "session-1",
        actionId: "tool-1",
        toolName: "get_stock_quote",
        args: { symbol: "AAPL" },
        recordTranscript: false,
        allowProxy,
      }),
    );

    mocks.handleToolInvokeMessage.mockImplementationOnce(async (client) =>
      client.send({ ok: false, error: { message: "Unknown tool: get_stock_quote" } }),
    );
    const rejected = await post();
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "Unknown tool: get_stock_quote" });
  });
});

function routes(): Parameters<typeof startRouteServer>[0] {
  return {
    privateApiSessionToken,
    getSession: mocks.getSession as unknown as () => never,
    getSessionManager: mocks.getSessionManager as unknown as () => never,
    wsHub: fakeWsHub({
      buildBootstrapPayload: mocks.buildBootstrapPayload,
      broadcast: mocks.broadcast,
      broadcastModelSetup: mocks.broadcastModelSetup,
      broadcastState: mocks.broadcastState,
      broadcastSessions: mocks.broadcastSessions,
      currentChatEvents: mocks.currentChatEvents,
    }),
    modelSetupController: fakeModelSetupController({
      handleSaveModelApiKey: mocks.handleSaveModelApiKey,
      handleSaveProviderApiKey: mocks.handleSaveProviderApiKey,
      handleSelectModel: mocks.handleSelectModel,
    }),
    sessionActionsController: fakeSessionActionsController({
      handleNewSession: mocks.handleNewSession,
    }),
    toolInvokeController: fakeToolInvokeController({
      handleToolInvokeMessage: mocks.handleToolInvokeMessage,
    }),
    indicesSnapshotStore: { get: mocks.indicesGet } as unknown as MarketIndicesSnapshotStore,
  };
}
