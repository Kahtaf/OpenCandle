import type { AssistantMessage, Message, ToolCall } from "@earendil-works/pi-ai";
import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";
import type { ChatEvent } from "../../../gui/shared/chat-events.js";
import { createLiveChatEventAdapter } from "../../../gui/shared/live-chat-event-adapter.js";
import { chatRowsFromEvents } from "../../../gui/web/src/features/chat/chat-rows.js";
import { groupToolRuns } from "../../../gui/web/src/features/chat/tool-run-grouper.js";

// Pi's openai-completions adapter turns a missing tool-call id into "", and a
// self-hosted server may number ids per response ("call_0"). Either way the
// same id comes back on every turn, and sometimes twice in one reply. Each
// call must still render as its own card with its own final state, live and
// after a reload.

interface Call {
  id: string;
  symbol: string;
  name?: string;
}

describe("tool cards when a provider repeats tool-call ids", () => {
  for (const id of ["", "call_0"]) {
    it(`gives each turn's call with id ${JSON.stringify(id)} its own completed card on reload`, () => {
      const entries = [
        ...turnEntries(1, [{ id, symbol: "AAPL" }]),
        ...turnEntries(2, [{ id, symbol: "MSFT" }]),
      ];

      expect(reloadSteps(entries)).toEqual([
        { name: "get_stock_quote", symbol: "AAPL", status: "completed", result: "AAPL $101" },
        { name: "get_stock_quote", symbol: "MSFT", status: "completed", result: "MSFT $102" },
      ]);
    });

    it(`gives a live turn's call with id ${JSON.stringify(id)} its own card next to a stored one`, () => {
      const stored = sessionEntriesToChatEvents(turnEntries(1, [{ id, symbol: "AAPL" }]), {
        sessionId: "s1",
      });
      const live = liveTurnEvents(2, [{ id, symbol: "MSFT" }]);

      expect(steps(stored, live)).toEqual([
        { name: "get_stock_quote", symbol: "AAPL", status: "completed", result: "AAPL $101" },
        { name: "get_stock_quote", symbol: "MSFT", status: "completed", result: "MSFT $102" },
      ]);
    });
  }

  it("keeps two calls with the same id in one reply apart, live and on reload", () => {
    const calls = [
      { id: "", symbol: "AAPL" },
      { id: "", symbol: "MSFT" },
    ];
    const expected = [
      { name: "get_stock_quote", symbol: "AAPL", status: "completed", result: "AAPL $101" },
      { name: "get_stock_quote", symbol: "MSFT", status: "completed", result: "MSFT $102" },
    ];

    expect(reloadSteps(turnEntries(1, calls))).toEqual(expected);
    expect(steps([], liveTurnEvents(1, calls))).toEqual(expected);
  });

  it("gives a reused id's result to the newer call when an older call never got one", () => {
    // Turn 1 was interrupted before its tool returned, so Pi wrote no result.
    const interrupted = turnEntries(1, [{ id: "", symbol: "AAPL" }]).slice(0, 2);
    const entries = [...interrupted, ...turnEntries(2, [{ id: "", symbol: "MSFT" }])];

    expect(reloadSteps(entries)).toEqual([
      {
        name: "get_stock_quote",
        symbol: "AAPL",
        status: "error",
        result: expect.stringContaining("did not finish"),
      },
      { name: "get_stock_quote", symbol: "MSFT", status: "completed", result: "MSFT $102" },
    ]);
  });

  it("keeps the provider's ids as card ids when they are unique", () => {
    const entries = [
      ...turnEntries(1, [{ id: "call-a", symbol: "AAPL" }]),
      ...turnEntries(2, [{ id: "call-b", symbol: "MSFT" }]),
    ];
    const events = sessionEntriesToChatEvents(entries, { sessionId: "s1" });

    const runs = groupToolRuns(chatRowsFromEvents(events, [], "s1")).filter(isToolRun);
    expect(runs.flatMap((run) => run.steps.map((step) => step.id))).toEqual(["call-a", "call-b"]);
    expect(reloadSteps(entries).map((step) => step.status)).toEqual(["completed", "completed"]);
  });

  it("gives a card the same id live and after a reload", () => {
    // Live events take sequence numbers after the stored ones, so an id built
    // from a sequence number would change on reload.
    const turns = [1, 2, 3].map((turn) => turnEntries(turn, [{ id: "", symbol: "AAPL" }]));
    const stored = sessionEntriesToChatEvents(turns[0], { sessionId: "s1" });
    const live = [
      ...liveTurnEvents(2, [{ id: "", symbol: "AAPL" }]),
      ...liveTurnEvents(3, [{ id: "", symbol: "AAPL" }]),
    ];
    const liveIds = stepIds(stored, live);
    const reloadIds = stepIds(sessionEntriesToChatEvents(turns.flat(), { sessionId: "s1" }), []);

    expect(liveIds).toEqual(["", "#2", "#3"]);
    expect(reloadIds).toEqual(liveIds);
  });

  it("skips a card id that a provider already used as a raw id", () => {
    // A raw id can look like a numbered one; the next free number is used.
    const turns = [
      turnEntries(1, [{ id: "call#2", symbol: "AAPL" }]),
      turnEntries(2, [{ id: "call", symbol: "MSFT" }]),
      turnEntries(3, [{ id: "call", symbol: "NVDA" }]),
    ];
    const ids = stepIds(sessionEntriesToChatEvents(turns.flat(), { sessionId: "s1" }), []);

    expect(ids).toEqual(["call#2", "call", "call#3"]);
  });

  // Pi runs tools in parallel by default: it emits tool_execution_end in
  // completion order, then the tool-result messages in call order.
  it("never swaps the outputs of same-id calls that finish in reverse order", () => {
    const calls = [
      { id: "", symbol: "AAPL" },
      { id: "", symbol: "MSFT" },
    ];

    expect(steps([], liveTurnEvents(1, calls, { endOrder: [1, 0], stopAfter: "ends" }))).toEqual([
      { name: "get_stock_quote", symbol: "AAPL", status: "pending", result: null },
      { name: "get_stock_quote", symbol: "MSFT", status: "pending", result: null },
    ]);
    expect(steps([], liveTurnEvents(1, calls, { endOrder: [1, 0] }))).toEqual([
      { name: "get_stock_quote", symbol: "AAPL", status: "completed", result: "AAPL $101" },
      { name: "get_stock_quote", symbol: "MSFT", status: "completed", result: "MSFT $102" },
    ]);
  });

  it("pairs a same-id result with its call by tool name as soon as it ends", () => {
    const calls = [
      { id: "", symbol: "AAPL", name: "get_stock_quote" },
      { id: "", symbol: "MSFT", name: "get_financials" },
    ];
    const expected = [
      { name: "get_stock_quote", symbol: "AAPL", status: "completed", result: "AAPL $101" },
      { name: "get_financials", symbol: "MSFT", status: "completed", result: "MSFT $102" },
    ];

    expect(steps([], liveTurnEvents(1, calls, { endOrder: [1, 0], stopAfter: "ends" }))).toEqual(
      expected,
    );
    expect(steps([], liveTurnEvents(1, calls, { endOrder: [1, 0] }))).toEqual(expected);
    expect(reloadSteps(turnEntries(1, calls))).toEqual(expected);
  });
});

const PRICES: Record<string, number> = { AAPL: 101, MSFT: 102 };

function reloadSteps(entries: SessionEntry[]) {
  return steps(sessionEntriesToChatEvents(entries, { sessionId: "s1" }), []);
}

interface Step {
  id: string;
  name: string;
  args: { symbol?: string };
  status: string;
  result: { content: Array<{ text?: string }> } | null;
}

function isToolRun(row: { type: string }): row is { type: "tool_run"; steps: Step[] } {
  return row.type === "tool_run";
}

function stepIds(stored: ChatEvent[], live: ChatEvent[]) {
  const rows = groupToolRuns(chatRowsFromEvents(stored, live, "s1"));
  return rows.filter(isToolRun).flatMap((run) => run.steps.map((step) => step.id));
}

function steps(stored: ChatEvent[], live: ChatEvent[]) {
  const rows = groupToolRuns(chatRowsFromEvents(stored, live, "s1"));
  return rows.filter(isToolRun).flatMap((run) =>
    run.steps.map((step) => ({
      name: step.name,
      symbol: step.args.symbol,
      status: step.status,
      result: step.result?.content.map((part) => part.text ?? "").join("") ?? null,
    })),
  );
}

// The entries Pi's SessionManager writes for one turn: the user prompt, the
// assistant reply that calls the tools, one toolResult per call in call order,
// then the final answer.
function turnEntries(turn: number, calls: Call[]): SessionEntry[] {
  return [
    entry(`t${turn}-user`, { role: "user", content: `Quote ${turn}`, timestamp: 1 }),
    entry(`t${turn}-call`, toolUseReply(calls)),
    ...calls.map((call, index) => entry(`t${turn}-result-${index}`, toolResult(call))),
    entry(`t${turn}-answer`, answer(calls)),
  ];
}

// The AgentSessionEvents Pi emits for the same turn, through the live adapter.
function liveTurnEvents(
  turn: number,
  calls: Call[],
  options: { endOrder?: number[]; stopAfter?: "ends" } = {},
): ChatEvent[] {
  const events: ChatEvent[] = [];
  const adapter = createLiveChatEventAdapter({
    runId: `run-${turn}`,
    sessionId: "s1",
    startSeq: 1,
    emit: (event) => events.push(event),
  });
  const user: Message = { role: "user", content: `Quote ${turn}`, timestamp: 1 };
  const reply = toolUseReply(calls);
  const handle = (event: AgentSessionEvent) => adapter.handle(event);
  handle({ type: "message_start", message: user });
  handle({ type: "message_end", message: user });
  handle({ type: "message_start", message: reply });
  handle({ type: "message_end", message: reply });
  for (const call of calls) {
    handle({
      type: "tool_execution_start",
      toolCallId: call.id,
      toolName: toolName(call),
      args: { symbol: call.symbol },
    });
  }
  for (const index of options.endOrder ?? calls.map((_, index) => index)) {
    const call = calls[index];
    const result = toolResult(call);
    handle({
      type: "tool_execution_end",
      toolCallId: call.id,
      toolName: toolName(call),
      result: { content: result.content, details: result.details },
      isError: false,
    });
  }
  if (options.stopAfter === "ends") return events;
  for (const call of calls) {
    const result = toolResult(call);
    handle({ type: "message_start", message: result });
    handle({ type: "message_end", message: result });
  }
  const final = answer(calls);
  handle({ type: "message_start", message: final });
  handle({ type: "message_end", message: final });
  return events;
}

function toolName(call: Call): string {
  return call.name ?? "get_stock_quote";
}

function toolUseReply(calls: Call[]): AssistantMessage {
  return assistant(
    calls.map(
      (call): ToolCall => ({
        type: "toolCall",
        id: call.id,
        name: toolName(call),
        arguments: { symbol: call.symbol },
      }),
    ),
    "toolUse",
  );
}

function answer(calls: Call[]): AssistantMessage {
  const text = calls.map((call) => `${call.symbol} is $${PRICES[call.symbol]}.`).join(" ");
  return assistant([{ type: "text", text }], "stop");
}

function toolResult(call: Call): Extract<Message, { role: "toolResult" }> {
  return {
    role: "toolResult",
    toolCallId: call.id,
    toolName: toolName(call),
    content: [{ type: "text", text: `${call.symbol} $${PRICES[call.symbol]}` }],
    details: { symbol: call.symbol, price: PRICES[call.symbol] },
    isError: false,
    timestamp: 1,
  };
}

function assistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "self-hosted",
    model: "local-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}

function entry(id: string, message: Message): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-12-08T00:00:00.000Z",
    message,
  } as SessionEntry;
}
