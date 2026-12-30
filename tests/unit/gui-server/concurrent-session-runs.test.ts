/**
 * HTTP integration proof for #254: runs in different sessions are independent.
 *
 * A browser sends a long prompt in session A (the server's current session),
 * then starts a new chat while A is still running and sends a quick prompt
 * there. The new chat used to be rejected with 409 `session_busy` because
 * "new chat" replaced the Pi runtime's current session, which cannot happen
 * while A's run is in flight. The new chat must instead get its own session,
 * whose run is admitted and completes while A keeps running; A then completes
 * normally. One run per session is still enforced.
 *
 * Boundary: a real ephemeral `node:http` server around the real
 * `createHttpRequestHandler`, the real session-actions controller, the real
 * detached-session registry, and real Pi `SessionManager`s in a temp session
 * directory. Only the model turn is a gated fake AgentSession.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDetachedSessionRegistry } from "../../../gui/server/gui-session-manager.js";
import { createLocalSessionCoordinator } from "../../../gui/server/local-session-coordinator.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createSessionActionsController } from "../../../gui/server/session-actions.js";
import {
  attachSessionCancellationState,
  createSessionCancellationState,
} from "../../../src/pi/session-cancellation.js";
import {
  assistantMessage,
  fakeAgentSession,
  runClient,
  startRouteServer,
} from "../../support/gui-server.js";

const privateApiSessionToken = "concurrent-session-runs-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };

describe("chat runs in different sessions are independent", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const { postRun } = runClient(() => endpoint, trustedHeaders);
  let tempRoot: string;
  let currentManager: SessionManager;
  let currentSession: AgentSession;
  const runtimeNewSession = vi.fn(async () => ({ cancelled: false }));
  const createdFor: string[] = [];
  const handlerRejections: unknown[] = [];
  const currentGate = Promise.withResolvers<void>();
  const currentEngaged = Promise.withResolvers<void>();
  const firstNewChatGate = Promise.withResolvers<void>();
  const firstNewChatEngaged = Promise.withResolvers<void>();

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "oc-concurrent-sessions-"));
    vi.stubEnv("OPENCANDLE_HOME", join(tempRoot, "home"));
    const cwd = join(tempRoot, "cwd");
    const sessionDir = join(tempRoot, "sessions");
    currentManager = SessionManager.create(cwd, sessionDir);
    currentSession = gatedSession(currentManager, "long portfolio answer", {
      gate: currentGate,
      engaged: currentEngaged,
    });
    // The real per-session cancellation state is how the controller sees that
    // the current session has a run in flight.
    attachSessionCancellationState(currentSession, createSessionCancellationState());

    const detachedSessions = createDetachedSessionRegistry();
    const localSessionCoordinator = createLocalSessionCoordinator();
    const sessionActionsController = createSessionActionsController({
      role: "writer",
      cwd,
      sessionDir,
      getSession: () => currentSession,
      getSessionManager: () => currentManager,
      askUserBridge: { answer: () => true, cancel: () => true },
      runtime: { newSession: runtimeNewSession },
      sendBoot: vi.fn(),
      broadcastState: vi.fn(),
      broadcastSessions: vi.fn(),
      localSessionCoordinator,
      detachedSessions,
    });

    ({ endpoint, close: closeServer } = await startRouteServer(
      {
        cwd,
        sessionDir,
        privateApiSessionToken,
        getSession: () => currentSession,
        getSessionManager: () => currentManager,
        createSessionForManager: async (sessionManager) => {
          createdFor.push(sessionManager.getSessionId());
          // The first new chat is held too, so two new chats overlap each other
          // as well as the original session.
          const hold =
            createdFor.length === 1
              ? { gate: firstNewChatGate, engaged: firstNewChatEngaged }
              : undefined;
          return { session: gatedSession(sessionManager, "AAPL is trading at $189.42.", hold) };
        },
        sessionActionsController,
        localSessionCoordinator,
        detachedSessions,
      },
      handlerRejections,
    ));
  });

  afterAll(async () => {
    currentGate.resolve();
    firstNewChatGate.resolve();
    await closeServer();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  async function createNewChat(): Promise<string> {
    const created = await fetch(`${endpoint}/api/session/new`, {
      method: "POST",
      headers: trustedHeaders,
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as { sessionId?: string; detached?: boolean };
    expect(body.detached).toBe(true);
    return String(body.sessionId ?? "");
  }

  it("admits and completes a new chat's run while another session's run is still active", async () => {
    const sessionA = currentManager.getSessionId();
    const runA = postRun(sessionA, {
      actionId: "chat-a",
      prompt: "Build me a balanced portfolio with $50,000",
    });
    await currentEngaged.promise;

    // Two new chats while A is still running: separate sessions, not a 409.
    const sessionB = await createNewChat();
    const sessionC = await createNewChat();
    expect(sessionB).toBeTruthy();
    expect(new Set([sessionA, sessionB, sessionC]).size).toBe(3);
    expect(runtimeNewSession).not.toHaveBeenCalled();

    // B's run is admitted on its own Pi session and stays in flight.
    const runB = postRun(sessionB, { actionId: "chat-b", prompt: "What is MSFT trading at?" });
    await firstNewChatEngaged.promise;

    // C runs to completion while both A and B are still in flight: each new
    // chat has its own writer-lock scope.
    const runC = await postRun(sessionC, {
      actionId: "chat-c",
      prompt: "What is AAPL trading at?",
    });
    expect(runC.status).toBe(200);
    const bodyC = await runC.text();
    expect(bodyC).toContain("run.completed");
    expect(bodyC).not.toContain("run.failed");
    expect(createdFor).toEqual([sessionB, sessionC]);

    firstNewChatGate.resolve();
    const responseB = await runB;
    expect(responseB.status).toBe(200);
    const bodyB = await responseB.text();
    expect(bodyB).toContain("run.completed");
    expect(bodyB).not.toContain("run.failed");

    // One run per session still holds for A.
    const secondA = await postRun(sessionA, {
      actionId: "chat-a-2",
      prompt: "A second prompt for A",
    });
    expect(secondA.status).toBe(409);
    await expect(secondA.json()).resolves.toMatchObject({ code: "session_busy" });

    // A's stream was not disrupted by B and completes normally.
    currentGate.resolve();
    const responseA = await runA;
    expect(responseA.status).toBe(200);
    const bodyA = await responseA.text();
    expect(bodyA).toContain("run.completed");
    expect(bodyA).not.toContain("run.failed");

    // B is now a saved session that resolves by id like any other.
    const saved = await SessionManager.list(join(tempRoot, "cwd"), join(tempRoot, "sessions"));
    expect(saved.map((session) => session.id)).toEqual(
      expect.arrayContaining([sessionA, sessionB, sessionC]),
    );
    expect(handlerRejections).toEqual([]);
  });
});

/** A session that answers at once, or waits for `gate` after it has started. */
function gatedSession(
  sessionManager: SessionManager,
  answer: string,
  hold?: { gate: PromiseWithResolvers<void>; engaged: PromiseWithResolvers<void> },
): AgentSession {
  const session = fakeAgentSession(sessionManager, async (prompt) => {
    Object.assign(session, { isStreaming: true });
    try {
      sessionManager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
      if (hold) {
        hold.engaged.resolve();
        await hold.gate.promise;
      }
      sessionManager.appendMessage(assistantMessage(answer));
    } finally {
      Object.assign(session, { isStreaming: false });
    }
  });
  return session;
}
