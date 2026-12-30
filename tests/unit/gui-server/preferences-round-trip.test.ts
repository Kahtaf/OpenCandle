import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createWsHub } from "../../../gui/server/ws-hub.js";
import { MemoryManager } from "../../../src/memory/manager.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import { setDefault } from "../../../src/memory/tool-defaults.js";
import { createFakeClient, hubOptions, startRouteServer } from "../../support/gui-server.js";

// A real store behind the real local commands: seed, list, delete, and prove the
// deletion reaches the prompt-context reader the agent actually uses.
describe("local preferences round trip", () => {
  let home: string;
  let cwd: string;
  let sessionDir: string;
  let closeServer: (() => Promise<void>) | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "opencandle-preferences-home-"));
    vi.stubEnv("OPENCANDLE_HOME", home);
    cwd = mkdtempSync(join(tmpdir(), "opencandle-preferences-cwd-"));
    sessionDir = mkdtempSync(join(tmpdir(), "opencandle-preferences-sessions-"));

    const db = initDefaultDatabase();
    try {
      new MemoryStorage(db).upsertPreference({
        namespace: "global",
        key: "risk_profile",
        valueJson: JSON.stringify("balanced"),
        confidence: "high",
        source: "explicit",
      });
      setDefault("get_stock_history", "range", "6mo", db);
    } finally {
      db.close();
    }
  });

  afterEach(async () => {
    await closeServer?.();
    closeServer = undefined;
    await Promise.all([
      rm(home, { recursive: true, force: true }),
      rm(cwd, { recursive: true, force: true }),
      rm(sessionDir, { recursive: true, force: true }),
    ]);
  });

  it("lists the seeded rows, deletes them, and drops the preference from prompt context", async () => {
    const client = connect();

    client.messageHandlers[0]?.({ type: "preferences.list" });
    await vi.waitFor(() => expect(latestPreferences(client)).toBeTruthy());
    expect(latestPreferences(client)).toMatchObject({
      preferences: [{ namespace: "global", key: "risk_profile", value: "balanced" }],
      toolDefaults: [{ toolName: "get_stock_history", paramPath: "range", value: "6mo" }],
    });

    client.messageHandlers[0]?.({
      type: "preferences.delete",
      namespace: "global",
      key: "risk_profile",
    });
    await vi.waitFor(() => expect(latestPreferences(client)?.preferences).toEqual([]));

    client.messageHandlers[0]?.({
      type: "tool_defaults.delete",
      toolName: "get_stock_history",
      paramPath: "range",
    });
    await vi.waitFor(() => expect(latestPreferences(client)?.toolDefaults).toEqual([]));

    const db = initDefaultDatabase();
    try {
      const storage = new MemoryStorage(db);
      expect(storage.listAllPreferences()).toEqual([]);
      expect(new MemoryManager(storage).buildContext("portfolio_builder")).not.toContain(
        "risk_profile",
      );
      expect(storage.getWorkflowPreferences().riskProfile).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("serves the same live payload over the HTTP fallback route", async () => {
    const privateApiSessionToken = "preferences-round-trip-token";
    const { endpoint, close } = await startRouteServer({ cwd, sessionDir, privateApiSessionToken });
    closeServer = close;

    const response = await fetch(`${endpoint}/api/preferences`, {
      headers: { cookie: privateApiCookieHeader(privateApiSessionToken) },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      preferences: [{ key: "risk_profile", value: "balanced" }],
      toolDefaults: [{ toolName: "get_stock_history", paramPath: "range" }],
    });
  });

  function connect() {
    const client = createFakeClient();
    const hub = createWsHub({
      ...hubOptions(cwd, sessionDir),
      getSessionManager: () =>
        ({
          getSessionId: () => "session-1",
          getSessionName: () => "Macro session",
          getEntries: () => [],
          // The delete guard resolves the real writer-lock scope; an
          // unlocked path means no live lock and the delete proceeds.
          getSessionFile: () => join(sessionDir, "session-1.jsonl"),
          getSessionDir: () => sessionDir,
        }) as unknown as SessionManager,
      acceptWebSocketFn: () => client,
    });
    hub.handleUpgrade({ url: "/ws" } as IncomingMessage, { destroy: vi.fn() } as unknown as Duplex);
    return client;
  }
});

function latestPreferences(client: { messages: unknown[] }) {
  return client.messages.findLast(
    (message) => (message as { type?: string }).type === "preferences",
  ) as { preferences?: unknown[]; toolDefaults?: unknown[] } | undefined;
}
