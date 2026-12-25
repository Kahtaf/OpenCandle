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
