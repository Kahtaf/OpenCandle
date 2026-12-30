import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startTuiSessionCoordinatorServer } from "../../../src/pi/tui-session-coordinator.js";
import { tempDir } from "../../support/temp-dir.js";

describe("TUI session coordinator", () => {
  const servers: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  async function startCoordinator(
    manager: SessionManager,
    overrides: Partial<Parameters<typeof startTuiSessionCoordinatorServer>[0]> = {},
  ) {
    const server = await startTuiSessionCoordinatorServer({
      getSession: () => fakeSession(manager),
      getSessionManager: () => manager,
      getModelUnavailableMessage: () => null,
      ...overrides,
    });
    servers.push(server);
    /** Forwards a prompt to the TUI the way the GUI does, with the coordinator secret. */
    const chatRun = (prompt: string, actionId = "chat-action-1") =>
      fetch(`${server.endpoint}/api/local-coordinator/chat-run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencandle-coordinator-secret": server.secret,
        },
        body: JSON.stringify({ prompt, sessionId: manager.getSessionId(), actionId }),
      });
    return { server, chatRun };
  }

  it("rejects unauthorized local coordinator requests", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const { server } = await startCoordinator(manager, {
      getModelUnavailableMessage: () => "Connect an AI model before chat can run.",
    });

    const response = await fetch(`${server.endpoint}/api/local-coordinator/chat-run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello", sessionId: manager.getSessionId() }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Local coordinator request was not authorized.",
    });
  });

  it("returns a syncing response when the writer lock scope cannot be synced", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const { chatRun } = await startCoordinator(manager, {
      syncWriterLockScope: () => {
        throw new Error("OpenCandle is reconnecting to this session.");
      },
    });

    const response = await chatRun("hello", "chat-action-sync-lost");

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "syncing" });
  });

  it("accepts an authorized forwarded prompt and streams the canonical transcript", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const { chatRun } = await startCoordinator(manager, {
      getModelUnavailableMessage: () => "Connect an AI model before chat can run.",
    });

    const response = await chatRun("Can GUI write into this TUI session?");

    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(stream).toContain('"type":"run.started"');
    expect(stream).toContain('"type":"message.completed"');
    expect(stream).toContain("Can GUI write into this TUI session?");
    expect(stream).toContain("Connect an AI model before chat can run.");
    expect(stream).toContain('"type":"run.completed"');
    expect(JSON.stringify(manager.getEntries())).toContain("Can GUI write into this TUI session?");
  });

  it("dedupes retried action ids and keeps concurrent prompts session-busy", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    let releasePrompt: (() => void) | undefined;
    const prompt = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePrompt = resolve;
        }),
    );
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => fakeSession(manager, prompt),
    });

    const first = chatRun("First");

    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    const busy = await chatRun("Second", "chat-action-2");
    expect(busy.status).toBe(409);
    await expect(busy.json()).resolves.toMatchObject({ code: "session_busy" });

    manager.appendMessage({ role: "user", content: "First" });
    manager.appendMessage({ role: "assistant", content: "Done" });
    releasePrompt?.();
    expect((await first).status).toBe(200);

    const duplicate = await chatRun("First");

    expect(duplicate.status).toBe(200);
    await expect(duplicate.json()).resolves.toMatchObject({ duplicate: true });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("does not dedupe failed forwarded prompts as accepted", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const prompt = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary model failure"))
      .mockImplementationOnce(async (value: string) => {
        manager.appendMessage({ role: "user", content: value });
        manager.appendMessage({ role: "assistant", content: "Recovered" });
      });
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => fakeSession(manager, prompt),
    });

    const request = () => chatRun("Retry me");

    const failed = await request();
    expect(failed.status).toBe(200);
    expect(await failed.text()).toContain('"type":"run.failed"');

    const retried = await request();
    expect(retried.status).toBe(200);
    const retriedStream = await retried.text();
    expect(retriedStream).toContain('"type":"run.completed"');
    expect(retriedStream).toContain("Recovered");
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it("dedupes forwarded prompts that fail after the user turn is admitted", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const subscribers: Array<(event: unknown) => void> = [];
    const syncWriterLockScope = vi.fn();
    let syncsDuringAdmission = 0;
    const prompt = vi.fn(async (value: string) => {
      const syncsBefore = syncWriterLockScope.mock.calls.length;
      for (const subscriber of subscribers) {
        subscriber({ type: "message_start", message: { role: "user", content: value } });
      }
      syncsDuringAdmission = syncWriterLockScope.mock.calls.length - syncsBefore;
      throw new Error("failed after admission");
    });
    const session = {
      ...fakeSession(manager, prompt),
      subscribe(handler: (event: unknown) => void) {
        subscribers.push(handler);
        return () => {
          const index = subscribers.indexOf(handler);
          if (index >= 0) subscribers.splice(index, 1);
        };
      },
    } as ReturnType<typeof fakeSession> & {
      subscribe(handler: (event: unknown) => void): () => void;
    };
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => session,
      syncWriterLockScope,
    });

    const request = () => chatRun("Admitted once");

    const failed = await request();
    expect(failed.status).toBe(200);
    expect(await failed.text()).toContain('"type":"run.failed"');

    // Admitting the user turn re-syncs the writer lock scope.
    expect(syncsDuringAdmission).toBe(1);

    const retried = await request();
    expect(retried.status).toBe(200);
    await expect(retried.json()).resolves.toMatchObject({ duplicate: true });
    expect(prompt).toHaveBeenCalledOnce();
  });

  it("rejects forwarded prompts while the TUI session is already streaming", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const prompt = vi.fn();
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => fakeSession(manager, prompt, { isStreaming: true }),
    });

    const response = await chatRun("GUI overlap");

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "session_busy" });
    expect(prompt).not.toHaveBeenCalled();
  });

  it("does not stay busy when a forwarded prompt arrives before runtime startup", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    let ready = false;
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => {
        if (!ready) throw new Error("OpenCandle is still starting this session.");
        return fakeSession(manager);
      },
      getModelUnavailableMessage: () => "Connect an AI model before chat can run.",
    });

    const first = await chatRun("Too early");
    expect(first.status).toBe(409);
    await expect(first.json()).resolves.toMatchObject({ code: "session_starting" });

    ready = true;
    const second = await chatRun("After startup");

    expect(second.status).toBe(200);
    expect(await second.text()).toContain("After startup");
  });

  it("syncs the writer lock scope before accepting a forwarded prompt", async () => {
    const manager = SessionManager.create(tempDir(), tempDir());
    const syncWriterLockScope = vi.fn();
    const prompt = vi.fn(async () => {});
    const { chatRun } = await startCoordinator(manager, {
      getSession: () => fakeSession(manager, prompt),
      syncWriterLockScope,
    });

    const response = await chatRun("Sync before prompt");

    expect(response.status).toBe(200);
    expect(syncWriterLockScope.mock.invocationCallOrder[0]).toBeLessThan(
      prompt.mock.invocationCallOrder[0],
    );
  });
});

function fakeSession(
  sessionManager: SessionManager,
  prompt: (value: string) => Promise<void> = async (value) => {
    sessionManager.appendMessage({ role: "user", content: value });
    sessionManager.appendMessage({ role: "assistant", content: "ok" });
  },
  state: { isStreaming?: boolean; pendingMessageCount?: number } = {},
) {
  return {
    sessionManager,
    prompt,
    subscribe: () => () => {},
    isStreaming: state.isStreaming ?? false,
    pendingMessageCount: state.pendingMessageCount ?? 0,
  } as unknown as import("@earendil-works/pi-coding-agent").AgentSession;
}
