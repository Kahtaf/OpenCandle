/**
 * HTTP integration proof that Stop retires a run whose tool is waiting on an
 * open ask_user question.
 *
 * Defect: the run-cancel route acknowledged the Stop (cancelled: true) but the
 * tool kept awaiting the GUI question, which only settled on an answer or an
 * explicit cancel. The run never ended, so every later send hit 409
 * session_busy. Stop must cancel the session's open questions so the waiting
 * tool settles and the run terminates as stopped.
 *
 * Boundary: a real ephemeral `node:http` server around the real
 * `createHttpRequestHandler` and the real ask_user bridge. The fake session's
 * prompt() stands in for a tool that ignores the abort signal and waits on the
 * bridge, which is the worst case the route must still retire.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { createAskUserBridge } from "../../../gui/shared/ask-user-bridge.js";
import {
  runClient,
  startRouteServer,
  testModel,
  testModelRuntime,
} from "../../support/gui-server.js";

const privateApiSessionToken = "run-cancel-open-question-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
const sessionId = "session-open-question";

describe("chat-run Stop while an ask_user question is open", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const { postRun, postCancel } = runClient(() => endpoint, trustedHeaders);
  let tempRoot: string;
  let sessionDir: string;
  const entries: SessionEntry[] = [];
  const runRegistry = createGuiRunRegistry();
  const bridge = createAskUserBridge({ broadcast: () => {}, getSessionId: () => sessionId });
  const askAnswers: Array<{ answer: string | null; cancelled: boolean }> = [];
  let questionOpened: () => void = () => {};

  function currentSessionManager(): SessionManager {
    return {
      getSessionId: () => sessionId,
      getSessionFile: () => join(sessionDir, `${sessionId}.jsonl`),
      getSessionDir: () => sessionDir,
      getEntries: () => entries,
      getSessionName: () => "Open question session",
      isPersisted: () => false,
      appendMessage: () => {},
      appendCustomEntry: () => {},
      appendCustomMessageEntry: () => {},
      appendSessionInfo: () => {},
    } as unknown as SessionManager;
  }

  const agentSession = {
    modelRuntime: testModelRuntime,
    model: testModel,
    get sessionManager() {
      return currentSessionManager();
    },
    isStreaming: false,
    pendingMessageCount: 0,
    subscribe: () => () => {},
    dispose: () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    // A tool that ignores the abort signal: abort alone never settles it.
    abort: async () => {},
    prompt: async () => {
      const pending = bridge.askForSession(sessionId)({
        question: "Which horizon?",
        questionType: "select",
        options: ["1 month", "1 year"],
      });
      questionOpened();
      askAnswers.push(await pending);
      entries.push({
        id: `entry-${entries.length}`,
        type: "message",
        message: { role: "assistant", content: [], stopReason: "aborted" },
        timestamp: Date.now(),
      } as unknown as SessionEntry);
    },
  } as unknown as AgentSession;

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "oc-run-cancel-question-"));
    vi.stubEnv("OPENCANDLE_HOME", join(tempRoot, "home"));
    sessionDir = mkdtempSync(join(tempRoot, "session-"));

    ({ endpoint, close: closeServer } = await startRouteServer({
      privateApiSessionToken,
      getSession: () => agentSession,
      getSessionManager: currentSessionManager,
      createSessionForManager: async () => ({ session: agentSession }),
      cancelAskUserPromptsForSession: (id) => bridge.cancelForSession(id),
      runRegistry,
    }));
  });

  afterAll(async () => {
    for (const prompt of bridge.getPrompts()) bridge.cancel(prompt.id);
    await closeServer();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("settles the open question as cancelled and retires the run", async () => {
    const actionId = "chat-open-question";
    const opened = new Promise<void>((resolve) => {
      questionOpened = resolve;
    });
    const runPromise = postRun(sessionId, { actionId, prompt: "Ask me which horizon", sessionId });
    await opened;
    const response = await runPromise;
    expect(response.status).toBe(200);

    const stop = await postCancel(sessionId, {
      actionId: `stop-${actionId}`,
      targetActionId: actionId,
    });
    await expect(stop.json()).resolves.toEqual({ ok: true, cancelled: true, duplicate: false });

    const body = await response.text();
    expect(body).toContain("Run stopped.");
    expect(body).not.toContain("run.completed");
    expect(askAnswers).toEqual([{ answer: null, cancelled: true }]);
    expect(bridge.getPrompts()[0]).toMatchObject({ status: "cancelled" });
    await vi.waitFor(() => expect(runRegistry.has(sessionId)).toBe(false));
  });
});
