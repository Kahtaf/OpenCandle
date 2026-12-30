import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { startRouteServer } from "../../support/gui-server.js";

const privateApiSessionToken = "run-cancel-route-token";
const coordinatorSecret = "run-cancel-coordinator-secret";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };

describe("run cancellation HTTP route", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const runRegistry = createGuiRunRegistry();
  let currentSessionId = "session-0";
  let sessionCounter = 0;

  beforeAll(async () => {
    ({ endpoint, close: closeServer } = await startRouteServer({
      privateApiSessionToken,
      localCoordinatorSecret: coordinatorSecret,
      getSession: () => ({}) as AgentSession,
      getSessionManager: () => sessionManager(currentSessionId),
      createSessionForManager: async () => ({ session: {} as AgentSession }),
      runRegistry,
    }));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    sessionCounter += 1;
    currentSessionId = `session-${sessionCounter}`;
  });

  async function postCancel(body: Record<string, unknown>, headers: Record<string, string> = {}) {
    return fetch(`${endpoint}/api/sessions/${currentSessionId}/run-cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  it("rejects untrusted callers before touching the run registry", async () => {
    const response = await postCancel({ actionId: "stop-1", targetActionId: "chat-1" });
    expect(response.status).toBe(403);
  });

  it("requires a client action id", async () => {
    const response = await postCancel({ targetActionId: "chat-1" }, trustedHeaders);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "actionId is required" });
  });

  it("requires the original run action id", async () => {
    const response = await postCancel({ actionId: "stop-1" }, trustedHeaders);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "targetActionId is required" });
  });

  it("rejects an unknown session", async () => {
    const response = await fetch(`${endpoint}/api/sessions/missing-session/run-cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", ...trustedHeaders },
      body: JSON.stringify({ actionId: "stop-1", targetActionId: "chat-1" }),
    });
    // getSessionManager only claims session-1; unknown ids fall through to the
    // session list and resolve to null.
    expect(response.status).toBe(404);
  });

  it("safely reports no active run for a known but idle session", async () => {
    const response = await postCancel(
      { actionId: "stop-1", targetActionId: "chat-1" },
      trustedHeaders,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      cancelled: false,
      reason: "no_active_run",
    });
  });

  it("rejects a stale stop that names an older run", async () => {
    const applyCancel = vi.fn();
    runRegistry
      .start({ sessionId: currentSessionId, actionId: "chat-new" })
      .setApplyCancel(applyCancel);

    const response = await postCancel(
      { actionId: "stop-1", targetActionId: "chat-old" },
      trustedHeaders,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      cancelled: false,
      reason: "stale_target",
    });
    expect(applyCancel).not.toHaveBeenCalled();
  });

  it("cancels the matching active run", async () => {
    const applyCancel = vi.fn();
    runRegistry
      .start({ sessionId: currentSessionId, actionId: "chat-1" })
      .setApplyCancel(applyCancel);

    const response = await postCancel(
      { actionId: "stop-1", targetActionId: "chat-1" },
      trustedHeaders,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      cancelled: true,
      duplicate: false,
    });
    expect(applyCancel).toHaveBeenCalledOnce();
  });
});

function sessionManager(sessionId = "session-1"): SessionManager {
  return {
    getSessionId: () => sessionId,
    getSessionFile: () => `/missing/${sessionId}.jsonl`,
    getSessionDir: () => "/missing-session-dir",
  } as unknown as SessionManager;
}
