import { describe, expect, it } from "vitest";
import quoteFixture from "../../fixtures/yahoo/AAPL-journey-quote.json";
import { runOpenCandleSession } from "../../harness/opencandle-runner.js";
import type {
  ModelChatRequest,
  ModelScriptedReply,
} from "../../helpers/deterministic-model-server.js";
import { SCRIPTED_MODEL, startScriptedModel, yahooRoutes } from "../../helpers/scripted-session.js";
import { tempHome } from "../../support/temp-dir.js";

/**
 * Contract: an eval run reports what its model calls cost, including the
 * router call that runs outside the agent's own messages. Model replies are
 * scripted at the HTTP boundary with provider-reported token counts; the cost
 * comes from the registered per-million prices, so the expected totals below
 * are computed independently of the code under test.
 */

// Dollars per million tokens.
const INPUT_PRICE = 2;
const OUTPUT_PRICE = 10;

const ROUTER_TOKENS = { prompt_tokens: 1_000, completion_tokens: 200 };
const TOOL_CALL_TOKENS = { prompt_tokens: 3_000, completion_tokens: 50 };
const ANSWER_TOKENS = { prompt_tokens: 3_500, completion_tokens: 120 };
const TITLE_TOKENS = { prompt_tokens: 300, completion_tokens: 9 };

const ROUTER_RESPONSE = {
  routeKind: "agent_task",
  workflow: "general_finance_qa",
  entities: { symbols: ["AAPL"] },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market"],
  diagnostics: [],
  reasoning: "Simple quote request.",
};

function cost(tokens: { prompt_tokens: number; completion_tokens: number }): number {
  return (tokens.prompt_tokens * INPUT_PRICE + tokens.completion_tokens * OUTPUT_PRICE) / 1e6;
}

function reply(request: ModelChatRequest): ModelScriptedReply {
  const serialized = JSON.stringify(request.messages);
  if (serialized.includes("routing agent")) {
    return { kind: "text", text: JSON.stringify(ROUTER_RESPONSE), usage: ROUTER_TOKENS };
  }
  // The session title call runs through the router client too; its usage
  // counts toward the session but is not router usage.
  if (serialized.includes("Write a 4-8 word title")) {
    return { kind: "text", text: "AAPL quote", usage: TITLE_TOKENS };
  }
  if (request.messages.some((message) => message.role === "tool")) {
    return { kind: "text", text: "AAPL is trading at $189.42.", usage: ANSWER_TOKENS };
  }
  return {
    kind: "tool_call",
    id: "call-usage-quote",
    name: "get_stock_quote",
    arguments: { symbol: "AAPL" },
    usage: TOOL_CALL_TOKENS,
  };
}

describe("runOpenCandleSession usage", () => {
  it("reports the session's token usage and cost, with the router call broken out", {
    timeout: 30_000,
  }, async () => {
    const { modelRuntime } = await startScriptedModel(reply, {
      routes: [
        { prefix: "https://query1.finance.yahoo.com/v8/finance/chart/AAPL", json: quoteFixture },
        ...yahooRoutes(404),
      ],
      model: { cost: { input: INPUT_PRICE, output: OUTPUT_PRICE, cacheRead: 0, cacheWrite: 0 } },
    });

    const result = await runOpenCandleSession({
      prompt: "What is AAPL trading at?",
      openCandleHome: tempHome(),
      modelRuntime,
      ...SCRIPTED_MODEL,
      settleGraceMs: 1000,
      timeoutMs: 30_000,
    });

    const calls = [ROUTER_TOKENS, TITLE_TOKENS, TOOL_CALL_TOKENS, ANSWER_TOKENS];
    const input = calls.reduce((sum, call) => sum + call.prompt_tokens, 0);
    const output = calls.reduce((sum, call) => sum + call.completion_tokens, 0);
    expect(result.usage.total).toEqual({
      measured: true,
      inputTokens: input,
      outputTokens: output,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input + output,
      costUsd: expect.closeTo(
        calls.reduce((sum, call) => sum + cost(call), 0),
        9,
      ),
    });
    expect(result.usage.router).toEqual({
      measured: true,
      inputTokens: ROUTER_TOKENS.prompt_tokens,
      outputTokens: ROUTER_TOKENS.completion_tokens,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: ROUTER_TOKENS.prompt_tokens + ROUTER_TOKENS.completion_tokens,
      costUsd: expect.closeTo(cost(ROUTER_TOKENS), 9),
    });
  });
});
