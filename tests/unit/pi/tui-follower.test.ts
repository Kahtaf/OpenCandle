import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WriterLock } from "../../../src/pi/session-writer-lock.js";
import { runFollowerLoop } from "../../../src/pi/tui-follower.js";
import { startTuiSessionCoordinatorServer } from "../../../src/pi/tui-session-coordinator.js";

describe("follower terminal", () => {
  let dir: string;
  let output: string;
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "opencandle-follower-"));
    output = "";
    previousExitCode = process.exitCode;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
    rmSync(dir, { recursive: true, force: true });
  });

  function savedSession(): SessionManager {
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "user", content: "earlier question", timestamp: 1 });
    manager.appendMessage(assistant("earlier answer"));
    return manager;
  }

  function lockFor(endpoint: string, secret: string): WriterLock {
    return {
      pid: process.pid,
      processKind: "tui",
      acquiredAt: "2026-12-25T00:00:00.000Z",
      lastHeartbeat: "2026-12-25T00:00:00.000Z",
      coordinatorEndpoint: endpoint,
      coordinatorSecret: secret,
    };
  }

  function typed(...lines: string[]) {
    return { question: vi.fn(async () => lines.shift() ?? "/exit"), close: vi.fn() };
  }

  it("prints each new message once, as the owner records it", async () => {
    const owner = savedSession();
    let outputDuringRun = "";
    const server = await startTuiSessionCoordinatorServer({
      getSession: () =>
        ({
          isStreaming: false,
          pendingMessageCount: 0,
          prompt: async (prompt: string) => {
            owner.appendMessage({ role: "user", content: prompt, timestamp: 2 });
            owner.appendMessage(assistant("Checking the quote."));
            // Longer than the follower's one-second transcript poll.
            await new Promise((resolve) => setTimeout(resolve, 1_500));
            outputDuringRun = output;
            owner.appendMessage(assistant("The final answer."));
          },
        }) as never,
      getSessionManager: () => owner,
      getModelUnavailableMessage: () => null,
    });
    try {
      const follower = SessionManager.open(owner.getSessionFile() as string, dir, dir);
      await runFollowerLoop(
        typed("price of gold?"),
        lockFor(server.endpoint, server.secret),
        follower,
        dir,
      );
    } finally {
      await server.close();
    }

    const count = (text: string) => output.split(text).length - 1;
    expect(count("price of gold?")).toBe(1);
    expect(count("Checking the quote.")).toBe(1);
    expect(count("The final answer.")).toBe(1);
    expect(outputDuringRun).toContain("Checking the quote.");
    expect(output).not.toContain("earlier answer");
  });

  it("prints what the owner recorded just before the prompt was accepted", async () => {
    const owner = savedSession();
    let promptArrived = false;
    const server = await startTuiSessionCoordinatorServer({
      getSession: () =>
        ({
          isStreaming: false,
          pendingMessageCount: 0,
          prompt: async (prompt: string) => {
            owner.appendMessage({ role: "user", content: prompt, timestamp: 2 });
            owner.appendMessage(assistant("The new answer."));
          },
        }) as never,
      getSessionManager: () => owner,
      getModelUnavailableMessage: () => null,
      // Runs once the request has reached the owner, before the run starts.
      syncWriterLockScope: () => {
        if (promptArrived) return;
        promptArrived = true;
        owner.appendMessage(assistant("Recorded in flight."));
      },
    });
    const follower = SessionManager.open(owner.getSessionFile() as string, dir, dir);
    const lines = ["try again", "/exit"];
    const input = {
      question: vi.fn(async () => {
        const line = lines.shift() ?? "/exit";
        // Sooner than the follower's next transcript poll.
        if (line === "try again") owner.appendMessage(assistant("Recorded before sending."));
        // Leave time for a poll, which must not repeat anything.
        else await new Promise((resolve) => setTimeout(resolve, 1_200));
        return line;
      }),
      close: vi.fn(),
    };
    try {
      await runFollowerLoop(input, lockFor(server.endpoint, server.secret), follower, dir);
    } finally {
      await server.close();
    }

    expect(output.split("\n").filter(Boolean)).toEqual([
      "assistant: Recorded before sending.",
      "assistant: Recorded in flight.",
      "user: try again",
      "assistant: The new answer.",
    ]);
  });

  it("prints what the owner records after the run ends but before the stream closes", async () => {
    const owner = savedSession();
    const events = () => {
      const startEntryId = owner.getEntries().at(-1)?.id;
      owner.appendMessage(assistant("Streamed answer."));
      const endEntryId = owner.getEntries().at(-1)?.id;
      owner.appendMessage(assistant("A later workflow step."));
      return [
        { type: "run.started", lastEntryId: startEntryId },
        {
          type: "message.completed",
          role: "assistant",
          content: [{ type: "text", text: "Streamed answer." }],
        },
        { type: "run.completed", lastEntryId: endEntryId },
      ];
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          events()
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
        ),
    );
    const follower = SessionManager.open(owner.getSessionFile() as string, dir, dir);
    const lines = ["go", "/exit"];
    const input = {
      question: vi.fn(async () => {
        const line = lines.shift() ?? "/exit";
        if (line === "/exit") await new Promise((resolve) => setTimeout(resolve, 1_200));
        return line;
      }),
      close: vi.fn(),
    };

    await runFollowerLoop(input, lockFor("http://127.0.0.1:1", "secret"), follower, dir);

    expect(output.split("\n").filter(Boolean)).toEqual([
      "assistant: Streamed answer.",
      "assistant: A later workflow step.",
    ]);
  });

  it("explains a lost connection and closes when the owning window is gone", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = savedSession();
    const server = await startTuiSessionCoordinatorServer({
      getSession: () => ({}) as never,
      getSessionManager: () => owner,
      getModelUnavailableMessage: () => null,
    });
    await server.close();
    const input = typed("price of gold?", "still there?");

    await runFollowerLoop(input, lockFor(server.endpoint, server.secret), owner, dir);

    expect(error).toHaveBeenCalledWith(
      "Lost the connection to the active OpenCandle window. Start OpenCandle again to continue this session.",
    );
    expect(input.question).toHaveBeenCalledTimes(1);
    expect(input.close).toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});

function assistant(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-completions" as const,
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: 1,
  };
}
