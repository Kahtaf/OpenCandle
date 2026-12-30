/**
 * HTTP integration proof that a Stop arriving while a chat run is still being
 * set up prevents the queued prompt from starting.
 *
 * Defect (review P2): the run handle is registered before setup awaits
 * (prompt dispatch, writer lock, session creation). A Stop during those awaits
 * was remembered, but the queued prompt was still dispatched afterwards, so a
 * slash command such as `/analyze` (which Pi runs without the extension input
 * hook that checks the cancellation token) ran anyway. The run must settle as
 * stopped without ever calling `prompt()`.
 *
 * Boundary: a real ephemeral `node:http` server around the real
 * `createHttpRequestHandler`. The only seam is a deterministic gate at the
 * writer-lock module boundary, which holds setup open until the Stop lands.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSession,
  type SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { fakeAgentSession, runClient, startRouteServer } from "../../support/gui-server.js";

const lockGate = vi.hoisted(() => ({
  entered: undefined as undefined | (() => void),
  release: undefined as undefined | Promise<void>,
}));

// Hold writer-lock acquisition open so a Stop deterministically lands during
// setup; the real implementation still runs once the gate opens.
vi.mock("../../../src/pi/session-writer-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/pi/session-writer-lock.js")>();
  return {
    ...actual,
    acquireWriterLock: async (...args: Parameters<typeof actual.acquireWriterLock>) => {
      lockGate.entered?.();
      if (lockGate.release) await lockGate.release;
      return actual.acquireWriterLock(...args);
    },
  };
});

const privateApiSessionToken = "run-cancel-during-setup-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
const sessionId = "session-cancel-during-setup";

describe("chat-run Stop during setup", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const { postRun, postCancel } = runClient(() => endpoint, trustedHeaders);
  let tempRoot: string;
  let sessionDir: string;
  let sessionFile: string;
  let entries: SessionEntry[];
  let agentSession: AgentSession;
  let promptCalls: string[];
  // A real Pi session manager for a brand-new chat (no file on disk yet).
  let realManager: SessionManager | null = null;

  const runRegistry = createGuiRunRegistry();
  const handlerRejections: unknown[] = [];

  function currentSessionManager(): SessionManager {
    return {
      getSessionId: () => sessionId,
      getSessionFile: () => sessionFile,
      getSessionDir: () => sessionDir,
      getEntries: () => entries,
      getSessionName: () => "Cancel during setup session",
      isPersisted: () => false,
      appendMessage: (message: unknown) => {
        entries.push({
          id: `entry-${entries.length}`,
          type: "message",
          message,
          timestamp: Date.now(),
        } as unknown as SessionEntry);
      },
      appendCustomEntry: () => {},
      appendCustomMessageEntry: () => {},
      appendSessionInfo: () => {},
    } as unknown as SessionManager;
  }

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "oc-run-cancel-setup-"));
    vi.stubEnv("OPENCANDLE_HOME", join(tempRoot, "home"));

    ({ endpoint, close: closeServer } = await startRouteServer(
      {
        // Follower role forces the writer-lock await even for the current
        // session, which is the setup window this test holds open.
        role: "follower",
        privateApiSessionToken,
        getSession: () => agentSession,
        getSessionManager: () => realManager ?? currentSessionManager(),
        createSessionForManager: async () => ({ session: agentSession }),
        runRegistry,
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
    promptCalls = [];
    handlerRejections.length = 0;
    lockGate.entered = undefined;
    lockGate.release = undefined;
    realManager = null;
    agentSession = fakeAgentSession(currentSessionManager(), async (text) => {
      promptCalls.push(text);
      entries.push({
        id: `entry-${entries.length}`,
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "analysis ran" }],
          stopReason: "stop",
        },
        timestamp: Date.now(),
      } as unknown as SessionEntry);
    });
  });

  it.each([
    ["a slash command", "/analyze AAPL"],
    ["a chat prompt", "hello"],
  ])("never starts %s when Stop lands before setup resolves", async (_label, prompt) => {
    const actionId = `chat-setup-${prompt.startsWith("/") ? "slash" : "chat"}`;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = release.promise;

    const runPromise = postRun(sessionId, { actionId, prompt, sessionId });
    await entered.promise;

    const stop = await postCancel(sessionId, {
      actionId: `stop-${actionId}`,
      targetActionId: actionId,
    });
    await expect(stop.json()).resolves.toEqual({ ok: true, cancelled: true, duplicate: false });

    release.resolve();
    const response = await runPromise;
    expect(response.status).toBe(200);
    const body = await response.text();

    expect(promptCalls).toEqual([]);
    expect(body).toContain("run.failed");
    expect(body).toContain("Run stopped.");
    expect(body).not.toContain("run.completed");
    expect(body).not.toContain("Timed out");
    expect(handlerRejections).toHaveLength(0);
    await vi.waitFor(() => expect(runRegistry.has(sessionId)).toBe(false));
  });

  it("keeps a new chat's prompt and Stopped marker on disk when Stop lands during setup", async () => {
    // A brand-new chat has no session file until Pi flushes its first
    // assistant reply. A Stop during setup used to return without recording
    // anything, so a reload of the session URL fell back to an empty chat.
    realManager = SessionManager.create(process.cwd(), sessionDir);
    const newSessionId = realManager.getSessionId();
    const sessionFilePath = realManager.getSessionFile();
    expect(sessionFilePath && existsSync(sessionFilePath)).toBe(false);
    const prompt = "What is MSFT trading at before I change my mind?";
    const actionId = "chat-setup-new-session";
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = release.promise;

    const runPromise = postRun(newSessionId, { actionId, prompt, sessionId: newSessionId });
    await entered.promise;
    const stop = await postCancel(newSessionId, {
      actionId: `stop-${actionId}`,
      targetActionId: actionId,
    });
    await expect(stop.json()).resolves.toEqual({ ok: true, cancelled: true, duplicate: false });
    release.resolve();
    const response = await runPromise;
    expect(response.status).toBe(200);
    const body = await response.text();

    expect(promptCalls).toEqual([]);
    expect(body).toContain("Run stopped.");
    expect(handlerRejections).toHaveLength(0);
    // Durable: the file exists and replays the prompt as a stopped turn.
    expect(sessionFilePath && existsSync(sessionFilePath)).toBe(true);
    const persisted = readFileSync(String(sessionFilePath), "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(persisted).toContainEqual(
      expect.objectContaining({
        type: "custom",
        customType: "opencandle-run-cancelled",
        data: expect.objectContaining({ text: prompt }),
      }),
    );
    // The action stays unaccepted so Retry mints a fresh run.
    expect(JSON.stringify(persisted)).not.toContain(`"${actionId}"`);
    await vi.waitFor(() => expect(runRegistry.has(newSessionId)).toBe(false));
  });

  it.each([
    ["an /analyze workflow", "/analyze AAPL", "/analyze AAPL"],
    ["another slash command", "/help", undefined],
  ])(
    "names a new chat stopped during setup after what the user typed for %s",
    async (_label, prompt, expectedName) => {
      // An /analyze run used to skip the placeholder name, so the sidebar fell
      // back to Pi's first message, the expanded internal workflow prompt, and
      // kept it whenever the run was stopped before a model title (#224).
      realManager = SessionManager.create(process.cwd(), sessionDir);
      const newSessionId = realManager.getSessionId();
      const actionId = `chat-setup-title-${prompt.length}`;
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      lockGate.entered = () => entered.resolve();
      lockGate.release = release.promise;

      const runPromise = postRun(newSessionId, { actionId, prompt, sessionId: newSessionId });
      await entered.promise;
      await postCancel(newSessionId, { actionId: `stop-${actionId}`, targetActionId: actionId });
      release.resolve();
      await (await runPromise).text();

      expect(promptCalls).toEqual([]);
      expect(realManager.getSessionName()).toBe(expectedName);
      await vi.waitFor(() => expect(runRegistry.has(newSessionId)).toBe(false));
    },
  );

  it("records the typed slash command before the workflow prompt starts", async () => {
    const manager = SessionManager.create(process.cwd(), sessionDir);
    realManager = manager;
    let entriesAtPrompt: SessionEntry[] = [];
    agentSession.prompt = async () => {
      entriesAtPrompt = manager.getEntries();
      throw new Error("model unavailable");
    };

    const response = await postRun(manager.getSessionId(), {
      actionId: "chat-slash-marker",
      prompt: "/analyze AAPL",
    });
    await expect(response.text()).resolves.toContain("run.failed");

    expect(entriesAtPrompt).toContainEqual(
      expect.objectContaining({
        customType: "opencandle-user-input",
        data: { original: "/analyze AAPL", attachments: [] },
      }),
    );
  });

  it("never starts a run whose Stop overtook the run request", async () => {
    const actionId = "chat-stop-overtook-run";
    // Deterministic worst case: the Stop is fully handled before the run
    // request is even sent, so the run is not registered yet.
    const stop = await postCancel(sessionId, {
      actionId: `stop-${actionId}`,
      targetActionId: actionId,
    });
    expect(stop.status).toBe(200);

    const response = await postRun(sessionId, { actionId, prompt: "hello", sessionId });
    expect(response.status).toBe(200);
    const body = await response.text();

    expect(promptCalls).toEqual([]);
    expect(body).toContain("Run stopped.");
    expect(body).not.toContain("run.completed");
    expect(handlerRejections).toHaveLength(0);
    await vi.waitFor(() => expect(runRegistry.has(sessionId)).toBe(false));
  });
});
