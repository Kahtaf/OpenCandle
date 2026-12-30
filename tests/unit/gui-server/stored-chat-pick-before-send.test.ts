import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSession,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveSessionManagerById } from "../../../gui/server/http-routes.js";
import {
  createModelSetupController,
  type ModelSetupController,
} from "../../../gui/server/model-setup.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { createGuiRunRegistry } from "../../../gui/server/run-cancellation.js";
import { acquireWriterLock, readWriterLock } from "../../../gui/server/writer-lock.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";
import {
  assistantMessage,
  fakeAgentSession,
  runClient,
  startRouteServer,
} from "../../support/gui-server.js";

const lockGate = vi.hoisted(() => ({
  entered: undefined as undefined | (() => void),
  release: undefined as undefined | Promise<void>,
}));

// One-shot: hold the next writer-lock acquisition open, then let every later
// acquisition through untouched.
vi.mock("../../../src/pi/session-writer-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/pi/session-writer-lock.js")>();
  return {
    ...actual,
    acquireWriterLock: async (...args: Parameters<typeof actual.acquireWriterLock>) => {
      const release = lockGate.release;
      lockGate.release = undefined;
      if (release) {
        lockGate.entered?.();
        await release;
      }
      return actual.acquireWriterLock(...args);
    },
  };
});

const privateApiSessionToken = "stored-chat-pick-before-send-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };
// The model each fake turn ran on, read from the transcript it was given.
const runModels: Array<string | undefined> = [];

describe("a message sent while a stored chat's model change is pending (#386)", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  const { postRun, postCancel } = runClient(() => endpoint, trustedHeaders);
  let tempRoot: string;
  let cwd: string;
  let sessionDir: string;
  let controller: ModelSetupController;
  const runRegistry = createGuiRunRegistry();
  const handlerRejections: unknown[] = [];

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "oc-pick-before-send-"));
    vi.stubEnv("OPENCANDLE_HOME", join(tempRoot, "home"));
    cwd = join(tempRoot, "cwd");
    sessionDir = join(tempRoot, "sessions");

    const currentManager = SessionManager.create(cwd, sessionDir);
    const { modelRuntime } = await createTestModelRuntime({
      google: { type: "api_key", key: "test-key" },
      openai: { type: "api_key", key: "test-key" },
    });
    const settingsManager = SettingsManager.inMemory();
    controller = createModelSetupController({
      role: "writer",
      getSession: () => ({ modelRuntime, setModel: vi.fn(), settingsManager }) as never,
      getSessionManager: () => currentManager,
      broadcastState: vi.fn(),
      settingsManager,
      resolveSessionManager: (sessionId) =>
        resolveSessionManagerById(
          { cwd, sessionDir, getSessionManager: () => currentManager },
          sessionId,
        ),
      hasActiveRun: runRegistry.has,
    });

    ({ endpoint, close: closeServer } = await startRouteServer(
      {
        cwd,
        sessionDir,
        privateApiSessionToken,
        getSession: () => answeringSession(currentManager),
        getSessionManager: () => currentManager,
        createSessionForManager: async (sessionManager) => ({
          session: answeringSession(sessionManager),
        }),
        modelSetupController: controller,
        runRegistry,
      },
      handlerRejections,
    ));
  });

  afterAll(async () => {
    lockGate.release = undefined;
    await closeServer();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  function storedChat() {
    const stored = SessionManager.create(cwd, sessionDir);
    stored.appendModelChange("google", "gemini-2.5-flash");
    stored.appendMessage({ role: "user", content: "Earlier question", timestamp: Date.now() });
    stored.appendMessage(assistantMessage("Earlier answer"));
    const file = String(stored.getSessionFile());
    return {
      id: stored.getSessionId(),
      file,
      reopen: () => SessionManager.open(file, sessionDir, cwd),
    };
  }

  /** Starts a pick whose writer-lock wait stays open until `release` is called. */
  async function pendingPick(chatId: string) {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = gate.promise;
    const pick = controller.handleSelectModel("openai", "gpt-5.5", chatId);
    void pick.catch(() => {});
    await entered.promise;
    return { pick, release: () => gate.resolve() };
  }

  it("runs a message sent during the pick on the picked model, after the pick", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const run = postRun(chat.id, { actionId: "pick-then-ask", prompt: "Next?" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The message waits: it is not admitted while the pick is pending.
    expect(runRegistry.has(chat.id)).toBe(false);

    release();
    await pick;
    const response = await run;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");

    expect(runModels.at(-1)).toBe("gpt-5.5");
    const onDisk = chat.reopen();
    const branch = onDisk.getBranch();
    const changeIndex = branch.findIndex(
      (entry) => entry.type === "model_change" && entry.modelId === "gpt-5.5",
    );
    const answerIndex = branch.findIndex((entry) =>
      JSON.stringify(entry).includes("Answer to Next?"),
    );
    expect(changeIndex).toBeGreaterThan(-1);
    expect(answerIndex).toBeGreaterThan(changeIndex);
    expect(branch).toHaveLength(onDisk.getEntries().length);
    expect(handlerRejections).toHaveLength(0);
  });

  it("does not send a message when the pick it waited for fails, and says why", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);
    // A live process takes the chat while the pick waits, so the pick fails.
    await acquireWriterLock(chat.file, "tui", { pid: process.ppid, ownerId: "live-other" });

    const run = postRun(chat.id, { actionId: "pick-fails", prompt: "Next?" });
    // The message reaches the server while the pick is still pending.
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await expect(pick).rejects.toThrow("open in another OpenCandle window");
    const response = await run;

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("model_change_failed");
    expect(body.error).toBe(
      "Not sent: the switch to openai/gpt-5.5 did not apply. This chat is open in another OpenCandle window or a running tool. Close it there, then change its model.",
    );
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Next?");
    expect(readWriterLock(chat.file)?.ownerId).toBe("live-other");
  });

  it("starts a message stopped during the pick as a stopped turn that never runs", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);
    const turnsBefore = runModels.length;

    const run = postRun(chat.id, { actionId: "stopped-while-waiting", prompt: "Next?" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stop = await postCancel(chat.id, {
      sessionId: chat.id,
      actionId: "stop-1",
      targetActionId: "stopped-while-waiting",
    });
    expect(stop.status).toBe(200);
    release();
    await pick;

    const text = await (await run).text();
    expect(text).toContain("Run stopped.");
    expect(runModels.length).toBe(turnsBefore);
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Answer to Next?");
  });

  it("waits for a pick made after the message as well, and runs on that later pick", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const run = postRun(chat.id, { actionId: "pick-send-pick", prompt: "Next?" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The user changes their mind while the first pick still waits.
    const secondPick = controller.handleSelectModel("google", "gemini-2.5-pro", chat.id);
    release();
    await pick;
    await secondPick;
    const response = await run;

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");
    expect(runModels.at(-1)).toBe("gemini-2.5-pro");
    const branch = chat.reopen().getBranch();
    const laterPickIndex = branch.findIndex(
      (entry) => entry.type === "model_change" && entry.modelId === "gemini-2.5-pro",
    );
    const answerIndex = branch.findIndex((entry) =>
      JSON.stringify(entry).includes("Answer to Next?"),
    );
    expect(laterPickIndex).toBeGreaterThan(-1);
    expect(answerIndex).toBeGreaterThan(laterPickIndex);
  });

  it("keeps a failed pick's refusal when a reasoning change queued after it succeeds", async () => {
    const chat = storedChat();
    const currentLevel = (await controller.buildSessionModelState?.(chat.reopen()))
      ?.currentThinkingLevel;
    expect(currentLevel).toBeTruthy();
    const { pick, release } = await pendingPick(chat.id);
    await acquireWriterLock(chat.file, "tui", { pid: process.ppid, ownerId: "live-other-2" });
    // Re-selecting the level the chat already has needs no write, so it succeeds.
    const reasoning = controller.handleSetThinkingLevel?.(String(currentLevel), chat.id);

    const run = postRun(chat.id, { actionId: "pick-fails-then-reasoning", prompt: "Next?" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await expect(pick).rejects.toThrow("open in another OpenCandle window");
    await reasoning;
    const response = await run;

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("model_change_failed");
    expect(body.error).toContain("Not sent: the switch to openai/gpt-5.5 did not apply.");
    expect(JSON.stringify(chat.reopen().getEntries())).not.toContain("Next?");
  });

  it("admits one of two messages sent during the pick and reports the other as busy", async () => {
    const chat = storedChat();
    const { pick, release } = await pendingPick(chat.id);

    const first = postRun(chat.id, { actionId: "queued-1", prompt: "First?" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = postRun(chat.id, { actionId: "queued-2", prompt: "Second?" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await pick;

    const statuses = await Promise.all(
      [first, second].map(async (response) => (await response).status),
    );
    // Either message may win; exactly one runs.
    expect([...statuses].sort()).toEqual([200, 409]);
  });

  // #343: a change that lands while a run waits for the chat's lock would be
  // written to a branch the run then abandons, so it is refused.
  it("refuses a change while a run is admitted, and the next change lands on the run's branch", async () => {
    const chat = storedChat();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    lockGate.entered = () => entered.resolve();
    lockGate.release = release.promise;

    const run = postRun(chat.id, { actionId: "admission-run", prompt: "Next?" });
    try {
      // The run is admitted and waiting for the chat's writer lock.
      await entered.promise;
      expect(runRegistry.has(chat.id)).toBe(true);

      await expect(controller.handleSelectModel("openai", "gpt-5.5", chat.id)).rejects.toThrow(
        "Wait for this chat's reply to finish",
      );
      await expect(controller.handleSetThinkingLevel?.("high", chat.id)).rejects.toThrow(
        "Wait for this chat's reply to finish",
      );
      // The refused change left the chat's lock free for the run.
      expect(readWriterLock(chat.file)).toBeNull();
    } finally {
      release.resolve();
    }
    const response = await run;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("run.completed");
    await vi.waitFor(() => expect(runRegistry.has(chat.id)).toBe(false));

    // Idle again: the change applies to the transcript the next run reads.
    await controller.handleSelectModel("openai", "gpt-5.5", chat.id);

    const onDisk = chat.reopen();
    expect(onDisk.buildSessionContext().model).toEqual({ provider: "openai", modelId: "gpt-5.5" });
    // Nothing sits on an abandoned branch: the run's reply and the change are
    // both on the path the next run continues from.
    expect(onDisk.getBranch()).toHaveLength(onDisk.getEntries().length);
    expect(JSON.stringify(onDisk.getBranch())).toContain("Answer to Next?");
    expect(handlerRejections).toHaveLength(0);
  });
});

function answeringSession(sessionManager: SessionManager): AgentSession {
  return fakeAgentSession(sessionManager, async (prompt) => {
    runModels.push(sessionManager.buildSessionContext().model?.modelId);
    sessionManager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
    sessionManager.appendMessage(assistantMessage(`Answer to ${prompt}`));
  });
}
