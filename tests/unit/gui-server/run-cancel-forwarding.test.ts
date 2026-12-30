import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry, type GuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { acquireWriterLock, writerLockScopeForSession } from "../../../gui/server/writer-lock.js";
import { startRouteServer } from "../../support/gui-server.js";

const OWNER_SECRET = "owner-coordinator-secret";
const FOLLOWER_TOKEN = "follower-private-token";
const SESSION_ID = "forwarded-session";
const TARGET_ACTION_ID = "chat-original";

let tempDir = "";
let sessionFile = "";

describe("run cancellation owner forwarding", () => {
  let closeOwner: () => Promise<void>;
  let ownerEndpoint: string;
  let closeFollower: () => Promise<void>;
  let followerEndpoint: string;
  let child: ChildProcess;
  let runRegistry: GuiRunRegistry;
  let applyCancel: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "opencandle-run-cancel-forward-"));
    sessionFile = join(tempDir, "session.jsonl");

    // A genuinely-live process with a pid distinct from this test process, so
    // hasLiveCoordinatorLock accepts the owner lock as another process.
    child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    await new Promise<void>((resolve) => child.once("spawn", () => resolve()));
    const ownerPid = child.pid;
    expect(ownerPid).toBeTypeOf("number");

    runRegistry = createGuiRunRegistry();
    applyCancel = vi.fn();
    runRegistry
      .start({ sessionId: SESSION_ID, actionId: TARGET_ACTION_ID })!
      .setApplyCancel(applyCancel);

    ({ endpoint: ownerEndpoint, close: closeOwner } = await startServer({
      role: "writer",
      privateApiSessionToken: "owner-token",
      localCoordinatorSecret: OWNER_SECRET,
      getSessionManager: () => sessionManager(SESSION_ID, sessionFile),
      runRegistry,
    }));

    ({ endpoint: followerEndpoint, close: closeFollower } = await startServer({
      role: "follower",
      privateApiSessionToken: FOLLOWER_TOKEN,
      localCoordinatorSecret: "follower-unused-secret",
      getSessionManager: () => sessionManager(SESSION_ID, sessionFile),
    }));

    // The follower's writer lock points at the owner process/endpoint with the
    // authenticated secret the owner route checks.
    await acquireWriterLock(
      writerLockScopeForSession(sessionManager(SESSION_ID, sessionFile)),
      "gui",
      {
        pid: ownerPid,
        coordinatorEndpoint: ownerEndpoint,
        coordinatorSecret: OWNER_SECRET,
      },
    );
  });

  afterAll(async () => {
    child.kill();
    await Promise.all([closeOwner(), closeFollower()]);
    await rm(tempDir, { recursive: true, force: true });
  });

  it("forwards a follower stop to the owner as run.cancel, ignoring a caller-supplied action type", async () => {
    const response = await fetch(`${followerEndpoint}/api/sessions/${SESSION_ID}/run-cancel`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: privateApiCookieHeader(FOLLOWER_TOKEN),
      },
      body: JSON.stringify({
        actionId: "stop-1",
        targetActionId: TARGET_ACTION_ID,
        actionType: "evil.override",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      cancelled: true,
      duplicate: false,
    });
    expect(applyCancel).toHaveBeenCalledOnce();
  });

  it("fails closed with a non-2xx when a live foreign owner is unreachable, without a local cancel", async () => {
    const failureSession = "unreachable-owner-session";
    const failureSessionFile = join(tempDir, "unreachable-session.jsonl");
    const localRegistry = createGuiRunRegistry();
    const localCancel = vi.fn();
    localRegistry
      .start({ sessionId: failureSession, actionId: TARGET_ACTION_ID })!
      .setApplyCancel(localCancel);

    const { endpoint: failureEndpoint, close: closeFailure } = await startServer({
      role: "follower",
      privateApiSessionToken: FOLLOWER_TOKEN,
      localCoordinatorSecret: "follower-unused-secret",
      getSessionManager: () => sessionManager(failureSession, failureSessionFile),
      runRegistry: localRegistry,
    });
    try {
      // Live foreign owner lock (live pid) but an unreachable coordinator
      // endpoint: the Stop cannot be delivered and must not read as "no active
      // run" locally.
      await acquireWriterLock(
        writerLockScopeForSession(sessionManager(failureSession, failureSessionFile)),
        "gui",
        {
          pid: child.pid,
          coordinatorEndpoint: "http://127.0.0.1:1",
          coordinatorSecret: "unreachable-owner-secret",
        },
      );

      const response = await fetch(`${failureEndpoint}/api/sessions/${failureSession}/run-cancel`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: privateApiCookieHeader(FOLLOWER_TOKEN),
        },
        body: JSON.stringify({ actionId: "stop-fail", targetActionId: TARGET_ACTION_ID }),
      });

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        error: "Could not reach the session owner to confirm the run stopped.",
        code: "cancel_forward_failed",
      });
      expect(localCancel).not.toHaveBeenCalled();
      expect(localRegistry.has(failureSession)).toBe(true);
    } finally {
      await closeFailure();
    }
  });
});

function startServer(options: Parameters<typeof startRouteServer>[0]) {
  return startRouteServer({
    cwd: tempDir,
    sessionDir: tempDir,
    getSession: () => ({}) as AgentSession,
    createSessionForManager: async () => ({ session: {} as AgentSession }),
    ...options,
  });
}

function sessionManager(sessionId: string, sessionFile: string): SessionManager {
  return {
    getSessionId: () => sessionId,
    getSessionFile: () => sessionFile,
    getSessionDir: () => tempDir,
  } as unknown as SessionManager;
}
