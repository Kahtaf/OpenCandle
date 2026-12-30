import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { MemoryManager } from "../../../src/memory/manager.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import { setDefault } from "../../../src/memory/tool-defaults.js";
import { startRouteServer } from "../../support/gui-server.js";

// A real store behind the real local routes: seed, list, delete, and prove the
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
    const privateApiSessionToken = "preferences-round-trip-token";
    const { endpoint, close } = await startRouteServer({
      cwd,
      sessionDir,
      privateApiSessionToken,
      // The delete guard resolves the real writer-lock scope; an unlocked path
      // means no live lock and the delete proceeds.
      getSessionManager: () =>
        ({
          getSessionId: () => "session-1",
          getSessionFile: () => join(sessionDir, "session-1.jsonl"),
          getSessionDir: () => sessionDir,
        }) as unknown as SessionManager,
    });
    closeServer = close;
    const headers = {
      cookie: privateApiCookieHeader(privateApiSessionToken),
      "content-type": "application/json",
    };
    const list = async () => (await fetch(`${endpoint}/api/preferences`, { headers })).json();
    const remove = async (path: string, body: Record<string, string>) => {
      const response = await fetch(`${endpoint}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
    };

    expect(await list()).toMatchObject({
      preferences: [{ namespace: "global", key: "risk_profile", value: "balanced" }],
      toolDefaults: [{ toolName: "get_stock_history", paramPath: "range", value: "6mo" }],
    });

    await remove("/api/preferences/delete", { namespace: "global", key: "risk_profile" });
    await remove("/api/tool-defaults/delete", {
      toolName: "get_stock_history",
      paramPath: "range",
    });
    expect(await list()).toMatchObject({ preferences: [], toolDefaults: [] });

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
});
