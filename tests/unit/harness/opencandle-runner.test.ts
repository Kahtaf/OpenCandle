import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskUserHandler } from "../../../src/types/index.js";
import {
  drainOpenCandleCustomEntries,
  runOpenCandleSession,
  toEvalTrace,
} from "../../harness/opencandle-runner.js";
import type { AgentTrace } from "../../harness/types.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const { createOpenCandleSessionMock } = vi.hoisted(() => ({
  createOpenCandleSessionMock: vi.fn(),
}));

vi.mock("../../../src/index.js", () => ({
  createOpenCandleSession: createOpenCandleSessionMock,
}));

/** Pi session stats for a fake session that made no model calls. */
const NO_USAGE_STATS = {
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
};

describe("OpenCandle harness runner helpers", () => {
  it("drains only opencandle custom entries in append order", () => {
    const sm = SessionManager.inMemory();
    sm.appendCustomEntry("opencandle-router", { output: { routeKind: "workflow_dispatch" } });
    sm.appendCustomEntry("other-extension", { ignored: true });
    sm.appendCustomEntry("opencandle-workflow", { workflow: "portfolio_builder" });

    const entries = drainOpenCandleCustomEntries(sm);

    expect(entries.map((entry) => entry.customType)).toEqual([
      "opencandle-router",
      "opencandle-workflow",
    ]);
    expect(entries[0]?.data).toEqual({ output: { routeKind: "workflow_dispatch" } });
  });

  it("flattens AgentTrace into the EvalTrace shape used by scorers", () => {
    const agentTrace: AgentTrace = {
      prompt: "Compare AAPL and MSFT",
      turns: [
        {
          text: "First pass.",
          toolCalls: [
            {
              name: "get_stock_quote",
              args: { symbol: "AAPL" },
              result: { symbol: "AAPL" },
              isError: false,
              durationMs: 12,
            },
          ],
        },
        {
          text: "Final pass.",
          toolCalls: [
            {
              name: "get_stock_quote",
              args: { symbol: "MSFT" },
              result: { symbol: "MSFT" },
              isError: false,
              durationMs: 8,
            },
          ],
        },
      ],
      interactions: [
        {
          question: "Which metric matters most?",
          method: "text",
          answer: "growth",
        },
      ],
      finalText: "Final pass.",
      toolSequence: ["get_stock_quote", "get_stock_quote"],
      durationMs: 20,
      customEntries: [
        {
          customType: "opencandle-router",
          timestamp: "2026-05-16T00:00:00.000Z",
          data: {
            output: {
              routeKind: "workflow_dispatch",
              workflow: "compare_assets",
              entities: { symbols: ["AAPL", "MSFT"] },
              confidence: "high",
            },
          },
        },
      ],
    };

    const trace = toEvalTrace(agentTrace);

    expect(trace.classification).toMatchObject({
      workflow: "compare_assets",
      tier: "llm",
      entities: { symbols: ["AAPL", "MSFT"] },
    });
    expect(trace.toolCalls.map((tool) => tool.name)).toEqual([
      "get_stock_quote",
      "get_stock_quote",
    ]);
    expect(trace.askUserTranscript).toEqual([
      { question: "Which metric matters most?", answer: "growth" },
    ]);
    expect(trace.text).toBe("Final pass.");
    expect(trace.customEntries).toHaveLength(1);
  });
});

describe("toEvalTrace answer text", () => {
  it("grades the visible answer, without the hidden answer record", () => {
    const answer =
      'Verdict: AAPL.\n\n<!-- opencandle-answer {"kind":"recommendation","symbols":["AAPL"],"horizon":"6mo"} -->';
    const trace = toEvalTrace({
      prompt: "Compare AAPL and MSFT",
      turns: [{ text: answer, toolCalls: [] }],
      interactions: [],
      finalText: answer,
      toolSequence: [],
      durationMs: 1,
      customEntries: [],
    });
    expect(trace.text).toBe("Verdict: AAPL.");
  });
});

describe("runOpenCandleSession", () => {
  const originalHome = process.env.OPENCANDLE_HOME;

  beforeEach(() => {
    createOpenCandleSessionMock.mockReset();
  });

  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.OPENCANDLE_HOME;
    } else {
      process.env.OPENCANDLE_HOME = originalHome;
    }
  });

  it("passes explicit auth and model registry into the isolated harness session", async () => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const session = {
      subscribe: vi.fn((listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return () => {};
      }),
      prompt: vi.fn(async () => {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "done" },
            });
            listener({
              type: "turn_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [{ type: "text", text: "done" }],
              },
              toolResults: [],
            });
            listener({ type: "agent_end", messages: [] });
          }
        });
      }),
      dispose: vi.fn(),
      getSessionStats: () => NO_USAGE_STATS,
      sessionManager: {
        getEntries: () => [],
      },
    };
    createOpenCandleSessionMock.mockResolvedValue({ session });

    const { modelRuntime } = await createTestModelRuntime({
      google: { type: "api_key", key: "test-key" },
    });

    await runOpenCandleSession({
      prompt: "What is AAPL trading at?",
      modelRuntime,
      defaultProvider: "google",
      defaultModel: "gemini-2.5-flash",
      settleGraceMs: 0,
      timeoutMs: 1000,
    });

    const options = createOpenCandleSessionMock.mock.calls[0]?.[0];
    expect(options.modelRuntime).toBe(modelRuntime);
    expect(options.useInlineExtension).toBe(true);
    expect(options.settingsManager.getDefaultProvider()).toBe("google");
    expect(options.settingsManager.getDefaultModel()).toBe("gemini-2.5-flash");
    expect(process.env.OPENCANDLE_HOME).toBe(originalHome);
  });

  it("passes an imported Pi session manager through for cross-surface continuation", async () => {
    const importedSessionManager = SessionManager.inMemory("/tmp/imported-hosted-session");
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const session = {
      subscribe: vi.fn((listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return () => {};
      }),
      prompt: vi.fn(async () => {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "done" },
            });
            listener({
              type: "turn_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [{ type: "text", text: "done" }],
              },
              toolResults: [],
            });
            listener({ type: "agent_end", messages: [] });
          }
        });
      }),
      dispose: vi.fn(),
      getSessionStats: () => NO_USAGE_STATS,
      sessionManager: importedSessionManager,
    };
    createOpenCandleSessionMock.mockResolvedValue({ session });

    await runOpenCandleSession({
      prompt: "Continue this hosted session",
      sessionManager: importedSessionManager,
      settleGraceMs: 0,
      timeoutMs: 1000,
    });

    expect(createOpenCandleSessionMock.mock.calls[0]?.[0].sessionManager).toBe(
      importedSessionManager,
    );
  });

  it("keeps single prompt traces in the original one-prompt shape", async () => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const session = {
      subscribe: vi.fn((listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return () => {};
      }),
      prompt: vi.fn(async () => {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "done" },
            });
            listener({
              type: "turn_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [{ type: "text", text: "done" }],
              },
              toolResults: [],
            });
            listener({ type: "agent_end", messages: [] });
          }
        });
      }),
      dispose: vi.fn(),
      getSessionStats: () => NO_USAGE_STATS,
      sessionManager: {
        getEntries: () => [
          {
            type: "custom",
            customType: "opencandle-router",
            data: { output: { workflow: "general_qa" } },
            timestamp: "2026-07-04T00:00:00.000Z",
          },
        ],
      },
    };
    createOpenCandleSessionMock.mockResolvedValue({ session });

    const result = await runOpenCandleSession({
      prompt: "Answer briefly",
      settleGraceMs: 0,
      timeoutMs: 1000,
    });

    expect(result.agentTrace.prompt).toBe("Answer briefly");
    expect(result.agentTrace.prompts).toBeUndefined();
    expect(result.agentTrace.turns[0]?.promptIndex).toBeUndefined();
    expect(result.agentTrace.customEntries?.[0]?.promptIndex).toBeUndefined();
  });

  it("runs multiple prompts sequentially and tags trace entries by prompt index", async () => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const entries: Array<Record<string, unknown>> = [];
    const session = {
      subscribe: vi.fn((listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return () => {};
      }),
      prompt: vi.fn(async (prompt: string) => {
        const promptIndex = session.prompt.mock.calls.length - 1;
        entries.push({
          type: "custom",
          customType: "opencandle-router",
          data: { prompt },
          timestamp: `2026-07-04T00:00:0${promptIndex}.000Z`,
        });
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              type: "tool_execution_start",
              toolCallId: `tool-${promptIndex}`,
              toolName: "get_stock_quote",
              args: { symbol: promptIndex === 0 ? "NVDA" : "AMD" },
            });
            listener({
              type: "tool_execution_end",
              toolCallId: `tool-${promptIndex}`,
              toolName: "get_stock_quote",
              result: { promptIndex },
              isError: false,
            });
            listener({
              type: "message_update",
              assistantMessageEvent: {
                type: "text_delta",
                delta: `answer ${promptIndex}`,
              },
            });
            listener({
              type: "turn_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [{ type: "text", text: "done" }],
              },
              toolResults: [],
            });
            listener({ type: "agent_end", messages: [] });
          }
        });
      }),
      dispose: vi.fn(),
      getSessionStats: () => NO_USAGE_STATS,
      sessionManager: {
        getEntries: () => entries,
      },
    };
    createOpenCandleSessionMock.mockResolvedValue({ session });

    const result = await runOpenCandleSession({
      prompts: ["Tell me about NVDA", "Now compare AMD"],
      settleGraceMs: 0,
      timeoutMs: 1000,
    });

    expect(session.prompt).toHaveBeenCalledTimes(2);
    expect(session.prompt.mock.calls.map((call) => call[0])).toEqual([
      "Tell me about NVDA",
      "Now compare AMD",
    ]);
    expect(result.agentTrace.prompt).toBe("Tell me about NVDA");
    expect(result.agentTrace.prompts).toEqual(["Tell me about NVDA", "Now compare AMD"]);
    expect(result.agentTrace.turns.map((turn) => turn.promptIndex)).toEqual([0, 1]);
    expect(result.agentTrace.turns.map((turn) => turn.toolCalls[0]?.promptIndex)).toEqual([0, 1]);
    expect(result.agentTrace.customEntries?.map((entry) => entry.promptIndex)).toEqual([0, 1]);
    expect(result.evalTrace.customEntries?.map((entry) => entry.promptIndex)).toEqual([0, 1]);
  });
  it("answers ask_user questions from scripted answers in order, then cancels", async () => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    let askUser: AskUserHandler | undefined;
    const handlerResults: Array<{ answer: string | null; cancelled: boolean }> = [];
    const session = {
      subscribe: vi.fn((listener: (event: Record<string, unknown>) => void) => {
        listeners.push(listener);
        return () => {};
      }),
      prompt: vi.fn(async () => {
        if (!askUser) throw new Error("ask_user handler was not wired");
        handlerResults.push(
          await askUser({ question: "How many shares do you own?", questionType: "text" }),
          await askUser({ question: "Which expiry?", questionType: "text" }),
        );
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "Sized for 450 shares." },
            });
            listener({
              type: "turn_end",
              message: {
                role: "assistant",
                stopReason: "stop",
                content: [{ type: "text", text: "Sized for 450 shares." }],
              },
              toolResults: [],
            });
            listener({ type: "agent_end", messages: [] });
          }
        });
      }),
      dispose: vi.fn(),
      getSessionStats: () => NO_USAGE_STATS,
      sessionManager: { getEntries: () => [] },
    };
    createOpenCandleSessionMock.mockImplementation(
      async (options: { askUserHandler: AskUserHandler }) => {
        askUser = options.askUserHandler;
        return { session };
      },
    );

    const result = await runOpenCandleSession({
      prompt: "Which protective put should I buy?",
      scriptedAnswers: ["I own 450 shares"],
      settleGraceMs: 0,
      timeoutMs: 1000,
    });

    expect(handlerResults).toEqual([
      { answer: "I own 450 shares", cancelled: false },
      { answer: null, cancelled: true },
    ]);
    expect(result.evalTrace.askUserTranscript).toEqual([
      { question: "How many shares do you own?", answer: "I own 450 shares" },
      { question: "Which expiry?", answer: null },
    ]);
  });
});
