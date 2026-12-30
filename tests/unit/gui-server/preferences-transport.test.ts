import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createWsHub } from "../../../gui/server/ws-hub.js";
import { loadOnboardingState, saveOnboardingState } from "../../../src/onboarding/state.js";
import {
  createFakeClient,
  fakeWsHub,
  hubOptions,
  startRouteServer,
} from "../../support/gui-server.js";
import { tempDir } from "../../support/temp-dir.js";

const { getPreferencesSnapshotMock, deleteStoredPreferenceMock, deleteStoredToolDefaultMock } =
  vi.hoisted(() => ({
    getPreferencesSnapshotMock: vi.fn(),
    deleteStoredPreferenceMock: vi.fn(),
    deleteStoredToolDefaultMock: vi.fn(),
  }));

vi.mock("../../../gui/server/preferences-api.js", () => ({
  getPreferencesSnapshot: getPreferencesSnapshotMock,
  deleteStoredPreference: deleteStoredPreferenceMock,
  deleteStoredToolDefault: deleteStoredToolDefaultMock,
}));

const { shouldBlockCoordinatorActionMock } = vi.hoisted(() => ({
  shouldBlockCoordinatorActionMock: vi.fn(() => false),
}));

vi.mock("../../../gui/server/writer-lock.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  shouldBlockFailedCoordinatorAction: shouldBlockCoordinatorActionMock,
}));

const SNAPSHOT = {
  preferences: [
    {
      namespace: "global",
      key: "risk_profile",
      value: "balanced",
      source: "explicit",
      confidence: "high",
      updatedAt: "2026-08-01T10:00:00.000Z",
    },
  ],
  toolDefaults: [
    {
      toolName: "get_stock_history",
      paramPath: "range",
      value: "6mo",
      setAt: "2026-08-01T10:00:00.000Z",
    },
  ],
};

// The lock guard is module-mocked, so the manager only needs to be callable.
let lockSessionManager: SessionManager | null = {} as SessionManager;
let openCandleHome = "";

beforeEach(() => {
  openCandleHome = tempDir("oc-preferences-transport-");
  vi.stubEnv("OPENCANDLE_HOME", openCandleHome);
  saveOnboardingState({
    version: 2,
    providers: { fred: { status: "never_ask", lastPromptAt: "2026-12-26T01:43:07.707Z" } },
  });
  lockSessionManager = {} as SessionManager;
  shouldBlockCoordinatorActionMock.mockReset().mockReturnValue(false);
  getPreferencesSnapshotMock.mockReset().mockReturnValue(SNAPSHOT);
  deleteStoredPreferenceMock.mockReset().mockReturnValue({ ...SNAPSHOT, preferences: [] });
  deleteStoredToolDefaultMock.mockReset().mockReturnValue({ ...SNAPSHOT, toolDefaults: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("provider prompt WS commands", () => {
  it('asks for a provider key again after "Never ask" is taken back', async () => {
    const client = connect();

    client.messageHandlers[0]?.({ type: "provider.reenable", providerId: "fred" });

    await vi.waitFor(() =>
      expect(client.messages).toContainEqual(expect.objectContaining({ type: "catalog" })),
    );
    expect(loadOnboardingState().providers).not.toHaveProperty("fred");
  });

  it.each([
    ["a follower", "follower", false],
    ["a writer whose session another live process owns", "writer", true],
  ])(
    'refuses to take back a provider\'s "Never ask" from %s',
    async (_who, role, lockOwnedElsewhere) => {
      shouldBlockCoordinatorActionMock.mockReturnValue(lockOwnedElsewhere);
      const client = connect(role);

      client.messageHandlers[0]?.({ type: "provider.reenable", providerId: "fred" });
      client.messageHandlers[0]?.({
        type: "provider.status.check",
        providerId: "fred",
        reenable: true,
      });

      const refusal = { type: "error", message: "OpenCandle is reconnecting to this session." };
      await vi.waitFor(() => expect(client.messages).toEqual([refusal, refusal]));
      expect(loadOnboardingState().providers).toHaveProperty("fred");
    },
  );

  function connect(role = "writer") {
    const client = createFakeClient();
    const hub = createWsHub({
      ...hubOptions(process.cwd(), "/missing-session-dir"),
      role,
      acceptWebSocketFn: () => client,
    });
    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    client.messages.length = 0;
    return client;
  }
});

describe("preferences HTTP routes", () => {
  const privateApiSessionToken = "preferences-route-token";
  const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
  let endpoint: string;
  let closeServer: () => Promise<void>;
  let role = "writer";
  const broadcast = vi.fn();

  beforeAll(async () => {
    ({ endpoint, close: closeServer } = await startRouteServer({
      get role() {
        return role;
      },
      privateApiSessionToken,
      wsHub: fakeWsHub({ broadcast }),
      getSessionManager: () => {
        if (!lockSessionManager) throw new Error("no session is open");
        return lockSessionManager;
      },
    }));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    role = "writer";
    broadcast.mockClear();
  });

  it("requires a trusted browser session", async () => {
    expect((await fetch(`${endpoint}/api/preferences`)).status).toBe(403);
    expect(
      (
        await fetch(`${endpoint}/api/preferences/delete`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ namespace: "global", key: "risk_profile" }),
        })
      ).status,
    ).toBe(403);
  });

  it("deletes a preference and a tool default and sends the new list to every window", async () => {
    const preference = await fetch(`${endpoint}/api/preferences/delete`, {
      method: "POST",
      headers: { ...trustedHeaders, "content-type": "application/json" },
      body: JSON.stringify({ namespace: "global", key: "risk_profile" }),
    });
    expect(preference.status).toBe(200);
    expect(await preference.json()).toEqual({ ...SNAPSHOT, preferences: [] });
    expect(deleteStoredPreferenceMock).toHaveBeenCalledWith("global", "risk_profile");
    expect(broadcast).toHaveBeenLastCalledWith({
      type: "preferences",
      ...SNAPSHOT,
      preferences: [],
    });

    const toolDefault = await fetch(`${endpoint}/api/tool-defaults/delete`, {
      method: "POST",
      headers: { ...trustedHeaders, "content-type": "application/json" },
      body: JSON.stringify({ toolName: "get_stock_history", paramPath: "range" }),
    });
    expect(toolDefault.status).toBe(200);
    expect(await toolDefault.json()).toEqual({ ...SNAPSHOT, toolDefaults: [] });
    expect(broadcast).toHaveBeenLastCalledWith({
      type: "preferences",
      ...SNAPSHOT,
      toolDefaults: [],
    });
  });

  it.each([
    ["a follower window", "follower", false],
    ["a writer whose session another live process owns", "writer", true],
  ])("refuses deletes from %s but still lists", async (_who, serverRole, lockOwnedElsewhere) => {
    role = serverRole;
    shouldBlockCoordinatorActionMock.mockReturnValue(lockOwnedElsewhere);

    for (const [path, body] of [
      ["/api/preferences/delete", { namespace: "global", key: "risk_profile" }],
      ["/api/tool-defaults/delete", { toolName: "get_stock_history", paramPath: "range" }],
    ] as const) {
      const response = await fetch(`${endpoint}${path}`, {
        method: "POST",
        headers: { ...trustedHeaders, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "syncing" });
    }
    expect(deleteStoredPreferenceMock).not.toHaveBeenCalled();
    expect(deleteStoredToolDefaultMock).not.toHaveBeenCalled();

    const list = await fetch(`${endpoint}/api/preferences`, { headers: trustedHeaders });
    expect(await list.json()).toEqual(SNAPSHOT);
  });

  const reenableFred = () =>
    fetch(`${endpoint}/api/provider-setup/reenable`, {
      method: "POST",
      headers: { ...trustedHeaders, "content-type": "application/json" },
      body: JSON.stringify({ providerId: "fred" }),
    });

  it.each([
    ["a follower window", "follower", false],
    ["a writer whose session another live process owns", "writer", true],
  ])(
    'refuses to take back a provider\'s "Never ask" from %s',
    async (_who, serverRole, lockOwnedElsewhere) => {
      role = serverRole;
      shouldBlockCoordinatorActionMock.mockReturnValue(lockOwnedElsewhere);

      const response = await reenableFred();

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "syncing" });
      expect(loadOnboardingState().providers).toHaveProperty("fred");
    },
  );
});
