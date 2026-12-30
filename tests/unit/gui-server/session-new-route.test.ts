import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { SessionBusyError } from "../../../gui/server/session-actions.js";
import {
  fakeSessionActionsController,
  fakeWsHub,
  startRouteServer,
} from "../../support/gui-server.js";

const privateApiSessionToken = "session-new-route-token";
const trustedHeaders = {
  cookie: privateApiCookieHeader(privateApiSessionToken),
};

describe("session new HTTP route", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  let handleNewSession: ReturnType<typeof vi.fn>;
  let broadcastState: ReturnType<typeof vi.fn>;
  const currentSessionManager = {
    getSessionId: () => "current-running-session",
    getSessionFile: () => "/missing-session-dir/current-running-session.jsonl",
    getSessionDir: () => "/missing-session-dir",
  } as unknown as SessionManager;

  beforeAll(async () => {
    handleNewSession = vi.fn(async () => {});
    broadcastState = vi.fn();
    ({ endpoint, close: closeServer } = await startRouteServer({
      privateApiSessionToken,
      getSessionManager: () => currentSessionManager,
      wsHub: fakeWsHub({ broadcastState }),
      sessionActionsController: fakeSessionActionsController({ handleNewSession }),
    }));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    handleNewSession.mockReset();
    handleNewSession.mockResolvedValue(undefined);
    broadcastState.mockReset();
  });

  it("returns 409 session_busy when the current session has an active run", async () => {
    handleNewSession.mockRejectedValueOnce(new SessionBusyError());

    const response = await fetch(`${endpoint}/api/session/new`, {
      method: "POST",
      headers: trustedHeaders,
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "Session already has an active run",
      code: "session_busy",
    });
    expect(broadcastState).not.toHaveBeenCalled();
  });

  it("returns a separate fresh session while the current session keeps running", async () => {
    const detached = SessionManager.inMemory(process.cwd());
    handleNewSession.mockResolvedValueOnce({ detachedSessionManager: detached });

    const response = await fetch(`${endpoint}/api/session/new`, {
      method: "POST",
      headers: trustedHeaders,
    });

    expect(response.status).toBe(200);
    expect(handleNewSession).toHaveBeenCalledWith({ allowDetached: true });
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      detached: true,
      sessionId: detached.getSessionId(),
      role: "writer",
      snapshot: { sessionId: detached.getSessionId(), entries: [] },
    });
    // The server's current session did not change, so nothing is re-broadcast
    // as the current state.
    expect(broadcastState).not.toHaveBeenCalled();
  });

  it("broadcasts state and returns bootstrap when the current session is idle", async () => {
    const response = await fetch(`${endpoint}/api/session/new`, {
      method: "POST",
      headers: trustedHeaders,
    });

    expect(response.status).toBe(200);
    expect(handleNewSession).toHaveBeenCalledOnce();
    expect(broadcastState).toHaveBeenCalledOnce();
  });
});
