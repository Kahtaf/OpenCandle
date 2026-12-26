import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../../../gui/shared/chat-events.js";
import { createLiveChatEventAdapter } from "../../../gui/shared/live-chat-event-adapter.js";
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
          subscribe: () => () => {},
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
          subscribe: () => () => {},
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

  it("prints replies and tool results streamed by a GUI window", async () => {
    const owner = savedSession();
    const base = { runId: "run-1", sessionId: owner.getSessionId() };
    const sent: ChatEvent[] = [
      { ...base, seq: 1, type: "run.started", lastEntryId: owner.getEntries().at(-1)?.id },
    ];
    const adapter = createLiveChatEventAdapter({
      ...base,
      startSeq: 2,
      emit: (event) => sent.push(event),
    });
    const toolReply = {
      ...assistant("Checking the quote."),
      content: [
        { type: "text" as const, text: "Checking the quote." },
        { type: "toolCall" as const, id: "call-1", name: "get_quote", arguments: {} },
        { type: "toolCall" as const, id: "call-2", name: "get_news", arguments: {} },
      ],
    };
    const record = (message: Parameters<SessionManager["appendMessage"]>[0]) => {
      owner.appendMessage(message);
      adapter.handle({ type: "message_start", message } as AgentSessionEvent);
      adapter.handle({ type: "message_end", message } as AgentSessionEvent);
    };
    const recordTool = (toolCallId: string, toolName: string, text: string, isError: boolean) => {
      const content = [{ type: "text" as const, text }];
      adapter.handle({
        type: "tool_execution_end",
        toolCallId,
        toolName,
        result: { content },
        isError,
      } as AgentSessionEvent);
      record({ role: "toolResult", toolCallId, toolName, content, isError, timestamp: 2 });
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      record({ role: "user", content: "price of gold?", timestamp: 2 });
      record(toolReply);
      recordTool("call-1", "get_quote", "Gold: 4,100", false);
      recordTool("call-2", "get_news", "News is unavailable", true);
      record(assistant("The final answer."));
      sent.push({
        ...base,
        seq: adapter.nextSeq(),
        type: "run.completed",
        lastEntryId: owner.getEntries().at(-1)?.id,
      });
      return new Response(sent.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    });
    const follower = SessionManager.open(owner.getSessionFile() as string, dir, dir);

    await runFollowerLoop(
      typed("price of gold?"),
      lockFor("http://127.0.0.1:1", "secret"),
      follower,
      dir,
    );

    expect(output.split("\n").filter(Boolean)).toEqual([
      "user: price of gold?",
      "assistant: Checking the quote.",
      "toolResult: Gold: 4,100",
      "toolResult: News is unavailable",
      "assistant: The final answer.",
    ]);
  });

  it("says so when the owner switches chats while the message is being answered", async () => {
    const error = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const chat = savedSession();
    let ownerChat = chat;
    const server = await startTuiSessionCoordinatorServer({
      getSession: () =>
        ({
          isStreaming: false,
          pendingMessageCount: 0,
          subscribe: () => () => {},
          prompt: async () => {
            ownerChat = savedSession();
          },
        }) as never,
      getSessionManager: () => ownerChat,
      getModelUnavailableMessage: () => null,
    });
    try {
      await runFollowerLoop(
        typed("price of gold?"),
        lockFor(server.endpoint, server.secret),
        chat,
        dir,
      );
    } finally {
      await server.close();
    }

    expect(error).toHaveBeenCalledWith(
      "The active OpenCandle window moved to a different chat before this message was finished.\n",
    );
  });

  it("explains a connection lost in the middle of a run", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const owner = savedSession();
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "run.started" })}\n\n`, () => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const input = typed("price of gold?", "still there?");
    try {
      await runFollowerLoop(input, lockFor(`http://127.0.0.1:${port}`, "secret"), owner, dir);
    } finally {
      server.close();
    }

    expect(error).toHaveBeenCalledWith(
      "Lost the connection to the active OpenCandle window. Start OpenCandle again to continue this session.",
    );
    expect(input.question).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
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
