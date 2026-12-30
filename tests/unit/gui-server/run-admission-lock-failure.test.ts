/**
 * HTTP integration proof for failed writer-lock acquisition on the
 * session-addressed chat-run route.
 *
 * Defect (verified full-branch autoreview P2): `streamAcceptedSseChatRun`
 * registers a cancellable run handle before it awaits `buildDispatchedPrompt`
 * and `acquireWriterLock`. The lock await used to sit *outside* every cleanup
 * path, so a throw from writer-lock storage leaked the registered handle for
 * the session forever. `activeGuiRuns.start` then refused every later run with
 * 409 `session_busy`, and a Stop for the leaked action id could "cancel" a run
 * that no longer existed. Ownership must be released on every unsuccessful
 * setup exit after registration.
 *
 * Boundary: this boots a real ephemeral `node:http` server around the real
 * `createHttpRequestHandler` and the real chat-run pipeline. The single fault
 * is a deterministic throw injected at the writer-lock module boundary
 * (`acquireWriterLock`) — no chmod/permission dependence, no production flag.
 * The recovery run is then driven through the real model-setup gate and the
 * real prompt/settle path with a gated fake session so a stale Stop can be
 * issued while the recovered run is genuinely active.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalSessionCoordinator } from "../../../gui/server/local-session-coordinator.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { readWriterLock } from "../../../gui/server/writer-lock.js";
import { fakeAgentSession, runClient, startRouteServer } from "../../support/gui-server.js";

const lockFault = vi.hoisted(() => ({
  failNextAcquire: false,
  acquireCalls: 0,
}));

// Fault injection lives at the writer-lock module boundary: the real
// implementation stays in place for the recovery run, and one deterministic
// throw models writer-lock storage failing (EIO/ENOSPC) without relying on
// filesystem permissions that behave differently across platforms.
vi.mock("../../../src/pi/session-writer-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/pi/session-writer-lock.js")>();
  return {
    ...actual,
    acquireWriterLock: async (...args: Parameters<typeof actual.acquireWriterLock>) => {
      lockFault.acquireCalls += 1;
      if (lockFault.failNextAcquire) {
        lockFault.failNextAcquire = false;
        throw new Error("EIO: writer lock storage unavailable");
      }
      return actual.acquireWriterLock(...args);
    },
  };
});

const privateApiSessionToken = "run-admission-lock-failure-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
const sessionId = "session-lock-fault";
const actionId = "chat-lock-fault";
const recoveredActionId = "chat-lock-recovered";

describe("chat-run writer-lock failure releases run ownership", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const { postRun, postCancel } = runClient(() => endpoint, trustedHeaders);
  let tempRoot: string;
  let sessionDir: string;
  let sessionFile: string;
  let entries: SessionEntry[];
  let agentSession: AgentSession;

  const runRegistry = createGuiRunRegistry();
  const handlerRejections: unknown[] = [];
  let sessionName: string | undefined = "Lock fault session";
  let nameWriteFailure: Error | null = null;
  let gateArmed = false;
  let promptGate!: PromiseWithResolvers<void>;
  let promptEngaged!: PromiseWithResolvers<void>;

  function currentSessionManager(): SessionManager {
    return {
      getSessionId: () => sessionId,
      getSessionFile: () => sessionFile,
      getSessionDir: () => sessionDir,
      getEntries: () => entries,
      getSessionName: () => sessionName,
      appendMessage: (message: unknown) => {
        entries.push({
          id: `entry-${entries.length}`,
          type: "message",
          message,
          timestamp: Date.now(),
        } as unknown as SessionEntry);
      },
      appendCustomMessageEntry: (
        customType: string,
        content: unknown,
        _display: boolean,
        details: unknown,
      ) => {
        entries.push({
          id: `entry-${entries.length}`,
          type: "custom_message",
          customType,
          content,
          details,
          timestamp: Date.now(),
        } as unknown as SessionEntry);
      },
      appendSessionInfo: () => {
        if (!nameWriteFailure) return;
        const failure = nameWriteFailure;
        nameWriteFailure = null;
        throw failure;
      },
    } as unknown as SessionManager;
  }

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "oc-run-admission-lock-"));
    vi.stubEnv("OPENCANDLE_HOME", join(tempRoot, "home"));

    ({ endpoint, close: closeServer } = await startRouteServer(
      {
        // Follower role forces the writer-lock acquisition branch even for the
        // current session, which is the exact setup boundary under test.
        role: "follower",
        privateApiSessionToken,
        getSession: () => agentSession,
        getSessionManager: currentSessionManager,
        createSessionForManager: async () => ({ session: agentSession }),
        runRegistry,
        // server.ts always passes one, so a failed admission must not be deduped by it.
        localSessionCoordinator: createLocalSessionCoordinator(),
      },
      handlerRejections,
    ));
  });

  afterAll(async () => {
    await closeServer();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    sessionDir = mkdtempSync(join(tempRoot, "session-"));
    sessionFile = join(sessionDir, `${sessionId}.jsonl`);
    entries = [];
    lockFault.failNextAcquire = false;
    lockFault.acquireCalls = 0;
    handlerRejections.length = 0;
    sessionName = "Lock fault session";
    nameWriteFailure = null;
    gateArmed = false;
    agentSession = fakeAgentSession(currentSessionManager(), async () => {
      if (gateArmed) {
        gateArmed = false;
        promptEngaged.resolve();
        await promptGate.promise;
      }
      entries.push({
        id: `entry-${entries.length}`,
        type: "message",
        message: { role: "user", content: "hello" },
        timestamp: Date.now(),
      } as unknown as SessionEntry);
      entries.push({
        id: `entry-${entries.length}`,
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "ok" }],
          stopReason: "stop",
        },
        timestamp: Date.now(),
      } as unknown as SessionEntry);
    });
  });

  it("returns 500 and releases ownership so the next run on the same session is admitted", async () => {
    // Stage 1: writer-lock storage throws during setup, after the run handle
    // was registered. The handler must fail closed with 500 and no rejection.
    lockFault.failNextAcquire = true;
    const failed = await postRun(sessionId, { actionId, prompt: "hello", sessionId });
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: expect.stringContaining("EIO"),
    });
    expect(lockFault.acquireCalls).toBe(1);

    // No ownership may survive the failed setup: the registry has no active
    // run, so a Stop for that action id is an idle no-op, not a "cancellation".
    expect(runRegistry.has(sessionId)).toBe(false);
    expect(handlerRejections).toHaveLength(0);
    const staleAfterFailure = await postCancel(sessionId, {
      actionId: "stop-1",
      targetActionId: actionId,
    });
    expect(staleAfterFailure.status).toBe(200);
    await expect(staleAfterFailure.json()).resolves.toEqual({
      ok: true,
      cancelled: false,
      reason: "no_active_run",
    });

    // Stage 2: the FS/lock boundary recovers. The same session must be
    // admitted (not 409 session_busy) and complete through the real pipeline.
    promptGate = Promise.withResolvers<void>();
    promptEngaged = Promise.withResolvers<void>();
    gateArmed = true;
    const recoveredPromise = postRun(sessionId, {
      actionId: recoveredActionId,
      prompt: "hello again",
      sessionId,
    });
    // Race admission against the response so a leaked handle surfaces as a
    // fast 409 red instead of hanging on a prompt that is never reached.
    const admission = await Promise.race([
      promptEngaged.promise.then(() => "admitted" as const),
      recoveredPromise.then((response) => ({ response })),
    ]);
    expect(admission).toBe("admitted");

    // Stage 3: while the recovered run is genuinely active (paused inside its
    // prompt), a stale Stop naming the failed run must stay stale_target and
    // must not retire the recovered run.
    expect(runRegistry.has(sessionId)).toBe(true);
    const staleStop = await postCancel(sessionId, { actionId: "stop-2", targetActionId: actionId });
    expect(staleStop.status).toBe(200);
    await expect(staleStop.json()).resolves.toEqual({
      ok: true,
      cancelled: false,
      reason: "stale_target",
    });

    promptGate.resolve();
    const recovered = await recoveredPromise;
    expect(recovered.status).toBe(200);
    const recoveredBody = await recovered.text();
    expect(recoveredBody).toContain("run.completed");
    expect(recoveredBody).not.toContain("run.failed");
    expect(handlerRejections).toHaveLength(0);
  });

  it.each([
    [
      "setup",
      () => {
        lockFault.failNextAcquire = true;
      },
    ],
    [
      "prompt",
      () => {
        vi.spyOn(agentSession, "prompt").mockRejectedValueOnce(new Error("provider exploded"));
      },
    ],
  ])("admits a retry of the same action id after a %s failure", async (stage, injectFault) => {
    const body = { actionId: `chat-retry-after-${stage}-failure`, prompt: "hello", sessionId };
    injectFault();
    const failed = await postRun(sessionId, body);
    expect(await failed.text()).toContain(stage === "setup" ? "EIO" : "run.failed");

    const retry = await postRun(sessionId, body);

    expect(retry.status).toBe(200);
    expect(await retry.text()).toContain("run.completed");
    expect(handlerRejections).toHaveLength(0);
  });

  it("releases ownership when naming the chat cannot be written to its session file", async () => {
    sessionName = undefined;
    nameWriteFailure = new Error("ENOSPC: no space left on device");
    const failed = await postRun(sessionId, {
      actionId: "chat-name-fault",
      prompt: "hello",
      sessionId,
    });
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: expect.stringContaining("ENOSPC"),
    });
    expect(runRegistry.has(sessionId)).toBe(false);
    expect(readWriterLock(sessionFile)).toBeNull();

    const recovered = await postRun(sessionId, {
      actionId: "chat-name-ok",
      prompt: "hello",
      sessionId,
    });
    expect(recovered.status).toBe(200);
    expect(await recovered.text()).toContain("run.completed");
  });
});
