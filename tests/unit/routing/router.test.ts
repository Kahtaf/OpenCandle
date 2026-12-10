import { describe, expect, it } from "vitest";
import { PromptContextBuilder } from "../../../src/prompts/context-builder.js";
import {
  activeToolsForBundles,
  buildResolvedTurnContext,
  ROUTE_CAPABILITY_MANIFEST,
  TOOL_BUNDLE_TOOLS,
} from "../../../src/routing/index.js";
import {
  postProcessRouterOutput,
  route,
  validateRouterOutput,
} from "../../../src/routing/router.js";
import { ASSET_SCOPES, buildRouterPrompt } from "../../../src/routing/router-prompt.js";
import type {
  RouterInputContext,
  RouterLlmClient,
  RouterOutput,
} from "../../../src/routing/router-types.js";

const BASE_INPUT: RouterInputContext = {
  text: "analyze AAPL",
  priorTurns: [],
  profileSnapshot: {},
  recentWorkflowRuns: [],
};

function fixedClient(text: string): RouterLlmClient {
  return {
    async complete() {
      return text;
    },
  };
}

describe("validateRouterOutput", () => {
  it("accepts a minimal valid fallback output", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "agent_task",
        entities: { symbols: ["AAPL"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );
    expect(out.routeKind).toBe("agent_task");
    expect(out.entities.symbols).toEqual(["AAPL"]);
  });

  it("accepts compare metrics emitted by the router", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["BTC", "GLD"], compareMetrics: ["macro_hedge"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );

    expect(out.entities.compareMetrics).toEqual(["macro_hedge"]);
  });

  it("accepts protective-put strategy and share quantity emitted by the router", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "workflow_dispatch",
        workflow: "options_screener",
        entities: {
          symbols: ["NVDA"],
          direction: "bearish",
          optionStrategy: "protective_put",
          shareQuantity: 200,
        },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );

    expect(out.entities.optionStrategy).toBe("protective_put");
    expect(out.entities.shareQuantity).toBe(200);
  });

  it("canonicalizes camelCase slot keys to snake_case", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [] },
        slots: {
          budget: { value: 10000, source: "user", confidence: "high" },
          timeHorizon: { value: "3y", source: "user", confidence: "high" },
          riskProfile: { value: "aggressive", source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );

    expect(out.slots.time_horizon).toEqual({ value: "3y", source: "user", confidence: "high" });
    expect(out.slots.risk_profile?.value).toBe("aggressive");
    expect(out.slots.timeHorizon).toBeUndefined();
    expect(out.slots.riskProfile).toBeUndefined();
  });

  it("canonicalizes a one-element symbols slot to symbol for symbol workflows", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["TSLA"] },
        slots: {
          symbols: { value: ["TSLA"], source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );

    expect(out.slots.symbol).toEqual({ value: "TSLA", source: "user", confidence: "high" });
    expect(out.slots.symbols).toBeUndefined();
  });

  it("keeps multi-element symbols slots intact for symbol workflows", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["TSLA", "F"] },
        slots: {
          symbols: { value: ["TSLA", "F"], source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        reasoning: "x",
      }),
    );

    expect(out.slots.symbols?.value).toEqual(["TSLA", "F"]);
    expect(out.slots.symbol).toBeUndefined();
  });

  it("wraps a scalar symbol slot into symbols for compare workflows", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["KO"] },
        slots: {
          symbol: { value: "KO", source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: ["symbols"],
        reasoning: "x",
      }),
    );

    expect(out.slots.symbols?.value).toEqual(["KO"]);
    expect(out.slots.symbol).toBeUndefined();
  });

  it("rejects an invalid route kind", () => {
    expect(() =>
      validateRouterOutput(
        JSON.stringify({
          routeKind: "direct_tool",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "",
        }),
      ),
    ).toThrow(/invalid routeKind/);
  });

  it("rejects output with no route kind", () => {
    expect(() =>
      validateRouterOutput(
        JSON.stringify({
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "",
        }),
      ),
    ).toThrow(/invalid routeKind/);
  });

  it("rejects workflow_dispatch without a workflow name", () => {
    expect(() =>
      validateRouterOutput(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "",
        }),
      ),
    ).toThrow(/workflow_dispatch requires/);
  });

  it("rejects invalid slot source", () => {
    expect(() =>
      validateRouterOutput(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [] },
          slots: { foo: { value: 1, source: "unknown", confidence: "high" } },
          preference_updates: [],
          missing_required: [],
          reasoning: "",
        }),
      ),
    ).toThrow(/invalid source/);
  });

  it("tolerates ```json fenced payloads", () => {
    const out = validateRouterOutput(
      "```json\n" +
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "",
        }) +
        "\n```",
    );
    expect(out.routeKind).toBe("agent_task");
  });

  it("normalizes omitted preference_updates[].source to 'inferred'", () => {
    const out = validateRouterOutput(
      JSON.stringify({
        routeKind: "agent_task",
        entities: { symbols: [] },
        slots: {},
        preference_updates: [{ key: "risk_profile", value: "aggressive", confidence: "high" }],
        missing_required: [],
        reasoning: "",
      }),
    );
    expect(out.preference_updates[0].source).toBe("inferred");
  });

  it("rejects preference_updates[].source other than 'inferred'", () => {
    expect(() =>
      validateRouterOutput(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [
            { key: "risk_profile", value: "aggressive", confidence: "high", source: "user" },
          ],
          missing_required: [],
          reasoning: "",
        }),
      ),
    ).toThrow(/source must be "inferred"/);
  });
});

describe("route()", () => {
  it("keeps a valid LLM route kind authoritative", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "analyze NVDA" },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["NVDA"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "valid llm classification",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBeUndefined();
  });

  it("returns validated output on first successful call", async () => {
    const expected = {
      routeKind: "workflow_dispatch",
      workflow: "single_asset_analysis",
      entities: { symbols: ["AAPL"] },
      slots: { symbol: { value: "AAPL", source: "user", confidence: "high" } },
      preference_updates: [],
      missing_required: [],
      tool_bundles: [],
      diagnostics: [],
      reasoning: "simple",
    } satisfies RouterOutput;
    const client = fixedClient(JSON.stringify(expected));
    const result = await route(BASE_INPUT, client);
    expect(result).toMatchObject({
      routeKind: "agent_task",
      workflow: "single_asset_analysis",
      entities: { symbols: ["AAPL"] },
      slots: expected.slots,
      preference_updates: [],
      missing_required: [],
      reasoning: "simple",
    });
    expect(result.tool_bundles).toContain("core_market");
  });

  it("forwards the abort signal to the router client", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    const client: RouterLlmClient = {
      async complete(_prompt, signal) {
        seen.push(signal);
        return JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "x",
        });
      },
    };
    const controller = new AbortController();

    await route(BASE_INPUT, client, controller.signal);

    expect(seen).toEqual([controller.signal]);
  });

  it("does not issue a router request when the signal is already aborted", async () => {
    let calls = 0;
    const client: RouterLlmClient = {
      async complete() {
        calls += 1;
        throw new Error("router client must not be called for an aborted signal");
      },
    };
    const controller = new AbortController();
    controller.abort();

    await expect(route(BASE_INPUT, client, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(calls).toBe(0);
  });

  it("closes a held router request on abort and does not retry into a new request", async () => {
    const controller = new AbortController();
    let calls = 0;
    const client: RouterLlmClient = {
      complete(_prompt, signal) {
        calls += 1;
        return new Promise<string>((_resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      },
    };

    const pending = route(BASE_INPUT, client, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });

  it("does not retry validation after the router client reports an abort", async () => {
    let calls = 0;
    const client: RouterLlmClient = {
      async complete() {
        calls += 1;
        throw Object.assign(new Error("router request aborted"), { name: "AbortError" });
      },
    };

    await expect(route(BASE_INPUT, client)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
  });

  it("normalizes dispatchable compare workflow emitted as agent_task to workflow_dispatch", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I already own VOO and QQQ. If I add SCHD, am I actually diversifying or just buying more of the same stuff?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "compare_assets",
          entities: { symbols: ["VOO", "QQQ", "SCHD"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "compare assets but wrong route kind",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("compare_assets");
    expect(result.entities.compareMetrics).toEqual(["overlap"]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "dispatchable_workflow_corrected_to_workflow_dispatch",
      }),
    );
  });

  it("merges deterministic overlap focus when router emits a different compare metric", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Does buying QQQ on top of VOO create too much overlap?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["VOO", "QQQ"], compareMetrics: ["sentiment"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "compare assets",
        }),
      ),
    );

    expect(result.entities.compareMetrics).toEqual(["sentiment", "overlap"]);
  });

  it("keeps crypto sizing out of portfolio construction when the user asks allocation range and drawdown", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I have a $75k portfolio and want BTC exposure. What allocation range would you use, and how bad could the drawdown feel?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: ["BTC"], budget: 75_000 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "mistaken portfolio builder",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "crypto_sizing_corrected_to_agent_task",
      }),
    );
  });

  it("preserves portfolio construction when bitcoin is one sleeve in an explicit build request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Build me a $75k portfolio with a small bitcoin allocation.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: ["BTC"], budget: 75_000 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "portfolio build with bitcoin sleeve",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("portfolio_builder");
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({
        code: "crypto_sizing_corrected_to_agent_task",
      }),
    );
  });

  it("retries once on validation failure", async () => {
    const bad = JSON.stringify({ routeKind: "nope" });
    const good = JSON.stringify({
      routeKind: "agent_task",
      entities: { symbols: [] },
      slots: {},
      preference_updates: [],
      missing_required: [],
      reasoning: "",
    });
    let call = 0;
    const client: RouterLlmClient = {
      async complete() {
        call += 1;
        return call === 1 ? bad : good;
      },
    };
    const result = await route({ ...BASE_INPUT, text: "hello" }, client);
    expect(result.routeKind).toBe("agent_task");
    expect(call).toBe(2);
  });

  it("emits minimal fallback after persistent failure", async () => {
    const client: RouterLlmClient = {
      async complete() {
        return "not json at all";
      },
    };
    const result = await route({ ...BASE_INPUT, text: "hello" }, client);
    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual([]);
    expect(result.missing_required).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "router_validation_failed" }),
    );
  });

  it("falls back to a general finance agent task when the router never returns valid JSON", async () => {
    const client: RouterLlmClient = {
      async complete() {
        return "not json at all";
      },
    };
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Analyze the current market structure of the semiconductor industry and predict how emerging technologies like AI could reshape it over the next decade.",
      },
      client,
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual([]);
    expect(result.tool_bundles).toContain("core_market");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "router_validation_failed" }),
    );
  });

  it("enriches omitted compare focus from deterministic extraction", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "For the next 6 months, should I use BTC or GLD as a macro hedge?" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["BTC", "GLD"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "x",
        }),
      ),
    );

    expect(result.entities.timeHorizon).toBe("6mo");
    expect(result.entities.compareMetrics).toEqual(["macro_hedge"]);
  });

  it("keeps a one-off analysis horizon out of persistent preference updates", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Give me entry levels on ASTS for a 6 month horizon" },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["ASTS"], timeHorizon: "6mo" },
          slots: {
            symbol: { value: "ASTS", source: "user", confidence: "high" },
            time_horizon: { value: "6mo", source: "user", confidence: "high" },
          },
          preference_updates: [
            {
              key: "time_horizon",
              value: "6mo",
              confidence: "high",
              source: "inferred",
            },
          ],
          missing_required: [],
          reasoning: "entry analysis",
        }),
      ),
    );

    expect(result.entities.timeHorizon).toBe("6mo");
    expect(result.preference_updates).toEqual([]);
  });

  it("keeps an explicit portfolio horizon authoritative over a widened LLM horizon", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I'm aggressive, give me a 3-year portfolio for $25k" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: {
            symbols: [],
            budget: 25_000,
            timeHorizon: "3y_plus",
            riskProfile: "aggressive",
          },
          slots: {
            budget: { value: 25_000, source: "user", confidence: "high" },
            time_horizon: { value: "3y_plus", source: "user", confidence: "high" },
            risk_profile: { value: "aggressive", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio request",
        }),
      ),
    );

    expect(result.entities.timeHorizon).toBe("3y");
    expect(result.slots.time_horizon?.value).toBe("3y");
  });

  it("drops an unsupported risk profile inferred from diversification language", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "invest $50k diversified" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 50_000, riskProfile: "balanced" },
          slots: {
            budget: { value: 50_000, source: "user", confidence: "high" },
            risk_profile: { value: "balanced", source: "user", confidence: "medium" },
          },
          preference_updates: [
            {
              key: "risk_profile",
              value: "balanced",
              confidence: "medium",
              source: "inferred",
            },
          ],
          missing_required: [],
          reasoning: "diversified portfolio",
        }),
      ),
    );

    expect(result.entities.riskProfile).toBeUndefined();
    expect(result.slots.risk_profile).toBeUndefined();
    expect(result.preference_updates).toEqual([]);
  });

  it("drops a non-canonical asset-scope preference inferred from diversification language", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "invest $50k diversified" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 50_000 },
          slots: { budget: { value: 50_000, source: "user", confidence: "high" } },
          preference_updates: [
            {
              key: "asset_scope",
              value: "diversified",
              confidence: "high",
              source: "inferred",
            },
          ],
          missing_required: [],
          reasoning: "diversified portfolio",
        }),
      ),
    );

    expect(result.preference_updates).toEqual([]);
  });

  it("recovers a complete portfolio build from an unnecessary LLM clarification", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "invest $50k diversified" },
      fixedClient(
        JSON.stringify({
          routeKind: "clarification",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 50_000 },
          slots: { budget: { value: 50_000, source: "user", confidence: "high" } },
          preference_updates: [],
          missing_required: [],
          reasoning: "ask about risk preference",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("portfolio_builder");
    expect(result.missing_required).toEqual([]);
  });

  it("keeps valid LLM agent-task fallback but drops ambiguous concept symbols", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Analyze the current market structure of the semiconductor industry and predict how emerging technologies like AI could reshape it over the next decade.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["AI"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "broad research prompt",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBeUndefined();
    expect(result.entities.symbols).toEqual([]);
  });

  it("asks for a ticker when a market-news request has only an unresolved reference", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "what's the latest news on that one semiconductor stock" },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "general_finance_qa",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "semiconductor news request",
        }),
      ),
    );

    expect(result.routeKind).toBe("clarification");
    expect(result.missing_required).toEqual(["symbol"]);
  });

  it("keeps ambiguous symbols when the user explicitly asks for the ticker", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Analyze AI stock",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["AI"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "single ticker request",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["AI"]);
  });

  it("keeps a cashtag-positive acronym on the generic quote contract", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Get me a quote on $IV" },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["IV"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "quote request with an explicit cashtag",
        }),
      ),
    );

    // $IV is a cashtag-positive signal: IV must survive acronym disambiguation,
    // and a quote-only agent task needs only core_market (the 007 AAPL quote
    // contract). A workflow label would demand the broad single_asset_analysis
    // bundles the router does not select for a quote.
    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBeUndefined();
    expect(result.entities.symbols).toEqual(["IV"]);
    expect(result.tool_bundles).toEqual(["core_market"]);
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "symbol_dropped" }),
    );
  });

  it("drops finance acronyms without a direct ticker signal from LLM output", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Compare these assets: IV, ASTS",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["IV", "ASTS"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "compare requested assets",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["ASTS"]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "symbol_dropped",
        message: expect.stringContaining("IV"),
      }),
    );
  });

  it("removes dropped finance acronyms from router symbol slots before missing-slot checks", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Compare these assets: IV, ASTS",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["IV", "ASTS"] },
          slots: {
            symbols: { value: ["IV", "ASTS"], source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "compare requested assets",
        }),
      ),
    );

    expect(result.routeKind).toBe("clarification");
    expect(result.entities.symbols).toEqual(["ASTS"]);
    expect(result.slots.symbols?.value).toEqual(["ASTS"]);
    expect(result.missing_required).toEqual(["symbols"]);
  });

  it("corrects macro metric comparisons after acronym slot cleanup leaves one ticker", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Show CPI vs SPY YTD",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["CPI", "SPY"] },
          slots: {
            symbols: { value: ["CPI", "SPY"], source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "misread CPI as a ticker",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual(["SPY"]);
    expect(result.slots.symbols).toBeUndefined();
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
  });

  it("drops comparison tickers invented by the model and absent from context", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "compare KO, IV, PEP" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["KO", "IVV", "PEP"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "interpreted IV as IVV",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["KO", "PEP"]);
  });

  it("corrects macro metric comparisons when the model already omits the metric symbol", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Show CPI vs SPY YTD" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["SPY"] },
          slots: {},
          preference_updates: [],
          missing_required: ["symbols"],
          reasoning: "CPI is a metric but comparison needs another ticker",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual(["SPY"]);
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
  });

  it("keeps finance acronym tickers with a direct ticker phrase", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "compare KO, the IV ticker, and PEP",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["KO", "IV", "PEP"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "compare requested assets",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["KO", "IV", "PEP"]);
  });

  it("recovers an explicit multi-asset comparison from an LLM clarification", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "compare KO, the IV ticker, and PEP" },
      fixedClient(
        JSON.stringify({
          routeKind: "clarification",
          entities: { symbols: ["KO", "PEP"] },
          slots: {},
          preference_updates: [],
          missing_required: ["symbols"],
          reasoning: "IV may mean volatility",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("compare_assets");
    expect(result.entities.symbols).toEqual(["KO", "IV", "PEP"]);
    expect(result.missing_required).toEqual([]);
  });

  it("does not carry an incidental prior holding range as an agent-task budget", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "same question for QQQ",
        priorTurns: [
          {
            role: "user",
            text: "I'm holding $500k-$1M in SPY — how's it positioned relative to the broad market?",
          },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: {
            symbols: ["QQQ", "SPY"],
            budget: 750_000,
            heldSymbol: "SPY",
          },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "same analysis with prior holding context",
        }),
      ),
    );

    expect(result.entities.budget).toBeUndefined();
    expect(result.entities.heldSymbol).toBeUndefined();
  });

  it("restores locally marked acronym tickers omitted by the model in text order", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "compare KO, the IV ticker, and PEP",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["KO", "PEP"] },
          slots: {
            symbols: { value: ["KO", "PEP"], source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "missed locally marked IV ticker",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["KO", "IV", "PEP"]);
    expect(result.slots.symbols?.value).toEqual(["KO", "IV", "PEP"]);
    // Every synced symbol appears in the user's text, so user provenance holds.
    expect(result.slots.symbols?.source).toBe("user");
  });

  it("labels synced compare symbol slots prior_context when merged symbols are absent from the text", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "compare those with SPY over the last year",
        priorTurns: [
          { role: "user", text: "I'm deciding between NVDA and AMD for a semiconductor position." },
          { role: "assistant", text: "NVDA and AMD are the two semiconductor names in scope." },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["NVDA", "AMD", "SPY"] },
          slots: {
            symbols: { value: ["SPY"], source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "NVDA and AMD carried from prior turns",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["SPY", "NVDA", "AMD"]);
    expect(result.slots.symbols?.value).toEqual(["SPY", "NVDA", "AMD"]);
    // NVDA/AMD never appear in this turn's text; claiming the user specified
    // them corrupts the Assumptions block and ask-vs-guess provenance.
    expect(result.slots.symbols?.source).toBe("prior_context");
    expect(result.diagnostics.map((d) => d.code)).toContain(
      "symbols_slot_provenance_prior_context",
    );
  });

  it("downgrades user provenance on already-ordered compare slots with prior-turn symbols", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "compare those with SPY over the last year",
        priorTurns: [
          { role: "user", text: "I'm deciding between NVDA and AMD for a semiconductor position." },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["SPY", "NVDA", "AMD"] },
          slots: {
            symbols: { value: ["SPY", "NVDA", "AMD"], source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "already in text order; no sync fires",
        }),
      ),
    );

    expect(result.slots.symbols?.source).toBe("prior_context");
  });

  it("keeps preference-sourced compare slots untouched when symbols are absent from text", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "compare my usual etfs over the last year",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["VOO", "VTI"] },
          slots: {
            symbols: { value: ["VOO", "VTI"], source: "preference", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "symbols from saved preferences",
        }),
      ),
    );

    expect(result.slots.symbols?.source).toBe("preference");
  });

  it("corrects macro data prompts misread as ticker comparisons", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Use get_economic_data to show FRED CPI inflation data",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["FRED", "CPI"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread source and macro acronym as tickers",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "compare_route_corrected_to_macro_task",
      }),
    );
  });

  it("keeps macro tools in scope after router validation fallback", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Use get_economic_data to show FRED CPI inflation data",
      },
      fixedClient("not json"),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.entities.symbols).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "router_validation_failed" }),
    );
  });

  it("keeps macro-risk portfolio discussion as an agent task after router validation fallback", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What macro risks matter most for a balanced portfolio right now?",
      },
      fixedClient("not json"),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.tool_bundles).not.toEqual(["clarification"]);
  });

  it("keeps existing-allocation evaluation as an agent task after router validation fallback", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Critically evaluate a balanced portfolio with 60% equity and 40% fixed income for the next 12-18 months.",
      },
      fixedClient("not json"),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
  });

  it("fills profile-backed portfolio risk slots when the model omits them", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "build me a portfolio for $30k",
        profileSnapshot: { risk_profile: "conservative" },
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 30000 },
          slots: {
            budget: { value: 30000, source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "portfolio budget extracted",
        }),
      ),
    );

    expect(result.slots.risk_profile).toEqual({
      value: "conservative",
      source: "preference",
      confidence: "high",
    });
  });

  it("fills the options dte_target slot from deterministic extraction when the model omits it", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "find me bullish calls on NVDA 30-45 DTE",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
          slots: {
            symbol: { value: "NVDA", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "options screener without the dte slot",
        }),
      ),
    );

    // The DTE horizon is a named historical loss class; when the model drops
    // the slot the deterministic extraction must preserve the user's range.
    expect(result.slots.dte_target).toEqual({
      value: "30_to_45_days",
      source: "user",
      confidence: "high",
    });
    expect(result.diagnostics.map((d) => d.code)).toContain("dte_slot_filled_from_extraction");
  });

  it("overrides a conflicting default DTE slot with the user's explicit maximum horizon", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Sell an AAPL covered call max 2 weeks out.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], dteHint: "month" },
          slots: {
            symbol: { value: "AAPL", source: "user", confidence: "high" },
            dte_target: { value: "25_to_45_days", source: "default", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "covered-call screen with a default monthly horizon",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("0-14 days");
    expect(result.slots.dte_target).toEqual({
      value: "0_to_14_days",
      source: "user",
      confidence: "high",
    });
  });

  it("overrides a conflicting model slot that claims user provenance with the explicit maximum", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Sell an AAPL covered call max 2 weeks out.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], dteHint: "month" },
          slots: {
            symbol: { value: "AAPL", source: "user", confidence: "high" },
            dte_target: { value: "25_to_45_days", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "covered-call screen with a conflicting monthly horizon",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("0-14 days");
    expect(result.slots.dte_target).toEqual({
      value: "0_to_14_days",
      source: "user",
      confidence: "high",
    });
  });

  it("repairs a model DTE range that drops the user's day unit", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Screen bullish AAPL calls 30-45 DTE.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", dteHint: "30-45" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "options screen with a unitless model DTE range",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("30-45 days");
    expect(result.slots.dte_target).toEqual({
      value: "30_to_45_days",
      source: "user",
      confidence: "high",
    });
  });

  it("does not replace a requested monthly horizon with a negated short horizon", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I don't want AAPL options within 14 days; screen calls a month out.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", dteHint: "month" },
          slots: {
            dte_target: { value: "25_to_45_days", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "the user rejected short-dated options and requested a monthly horizon",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("month");
    expect(result.slots.dte_target).toEqual({
      value: "25_to_45_days",
      source: "user",
      confidence: "high",
    });
  });

  it("preserves a user-sourced DTE slot when deterministic cap parsing sees curly negation", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I don’t want AAPL options within 14 days; screen calls a month out.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", dteHint: "month" },
          slots: {
            dte_target: { value: "25_to_45_days", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "the user rejected short-dated options and requested a monthly horizon",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("month");
    expect(result.slots.dte_target).toEqual({
      value: "25_to_45_days",
      source: "user",
      confidence: "high",
    });
  });

  it("keeps the requested month when the live router emits only a DTE hint", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I don’t want AAPL options within 14 days; screen calls a month out.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", dteHint: "month" },
          slots: {
            dte_hint: { value: "month", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["options"],
          diagnostics: [],
          reasoning: "the user rejected short-dated options and requested a monthly horizon",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("month");
    expect(result.slots.dte_target).toEqual({
      value: "25_to_45_days",
      source: "user",
      confidence: "high",
    });
  });

  it("canonicalizes asset_scope vocabulary synonyms in slots and preference updates", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I only want ETFs in my portfolio, budget is $20k",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 20000, assetScopeAppliesTo: "future_requests" },
          slots: {
            budget: { value: 20000, source: "user", confidence: "high" },
            asset_scope: { value: "etf_only", source: "user", confidence: "high" },
          },
          preference_updates: [
            { key: "asset_scope", value: "etf_only", confidence: "high", source: "inferred" },
          ],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "asset scope emitted with synonym vocabulary",
        }),
      ),
    );

    // "etf_only"/"etfs_only" are model-vocabulary synonyms of the canonical
    // asset_scope value; canonicalization keeps saved preferences and slot
    // consumers on one vocabulary.
    expect(result.slots.asset_scope?.value).toBe("etf_focused");
    expect(result.preference_updates).toEqual([
      { key: "asset_scope", value: "etf_focused", confidence: "high", source: "inferred" },
    ]);
  });

  it("suppresses preference updates that restate the saved profile value", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "remember, I only want ETFs, so compare VOO and SCHD",
        profileSnapshot: { asset_scope: "etf_focused" },
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: {
            symbols: ["VOO", "SCHD"],
            assetScope: "etf_focused",
            assetScopeAppliesTo: "future_requests",
          },
          slots: {
            symbols: { value: ["VOO", "SCHD"], source: "user", confidence: "high" },
          },
          preference_updates: [
            { key: "asset_scope", value: "etf_focused", confidence: "high", source: "inferred" },
          ],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "echoed preference written as an update",
        }),
      ),
    );

    // "remember, I only want ETFs" restates the saved preference; a no-op
    // rewrite pollutes preference provenance (the fixture-029 ECHO contract).
    expect(result.preference_updates).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toContain("preference_echo_suppressed");
  });

  it("does not hijack non-finance pass-through chat into a risk preference write", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I'm feeling more aggressive on the tennis court lately",
        priorTurns: [
          { role: "user", text: "my backhand has been improving all summer" },
          { role: "assistant", text: "Great to hear the training is paying off." },
        ],
        profileSnapshot: { risk_profile: "conservative" },
      },
      fixedClient(
        JSON.stringify({
          routeKind: "pass_through",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "non-finance conversation",
        }),
      ),
    );

    // A saved risk_profile alone must not convert non-finance chat into a
    // preference write; finance context must come from the conversation.
    expect(result.routeKind).toBe("pass_through");
    expect(result.preference_updates).toEqual([]);
  });

  it("recovers conversational risk preference updates from prior profile context", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I've been getting more cautious lately, I'm thinking conservative now",
        priorTurns: [
          {
            role: "assistant",
            text: "Got it — based on your profile I've been sizing positions aggressively.",
          },
        ],
        profileSnapshot: { risk_profile: "aggressive" },
      },
      fixedClient(
        JSON.stringify({
          routeKind: "pass_through",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "conversational statement",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.entities.riskProfile).toBe("conservative");
    expect(result.slots.risk_profile).toEqual({
      value: "conservative",
      source: "user",
      confidence: "high",
    });
    expect(result.preference_updates).toEqual([
      {
        key: "risk_profile",
        value: "conservative",
        confidence: "high",
        source: "inferred",
      },
    ]);
    expect(result.tool_bundles).toEqual(["core_market"]);
  });

  it("corrects portfolio-builder output for existing-allocation evaluation prompts", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Evaluate the prospects of a 60/40 portfolio over the next year and suggest one risk mitigation adjustment.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread evaluation as construction",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "portfolio_evaluation_corrected_to_agent_task",
      }),
    );
  });

  it("keeps an explicit funded portfolio construction request on the builder workflow", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Build me a long-term growth portfolio with 10000 USD, moderate risk, and four US stocks.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 10000 },
          slots: {
            budget: { value: 10000, source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "explicit portfolio construction request",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("portfolio_builder");
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "portfolio_evaluation_corrected_to_agent_task" }),
    );
  });

  it("corrects compare-assets output for existing-portfolio crash-risk prompts", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I've got about $50,000 invested, mostly in SPY and a little MSFT. I'm 40 and planning for retirement in 25 years. I'm worried about a big market crash. Does this portfolio look too risky and what's a simple way to protect myself without missing growth?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["SPY", "MSFT"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread portfolio review as asset comparison",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "portfolio_evaluation_corrected_to_agent_task",
      }),
    );
  });

  it("corrects portfolio-builder clarification for existing-allocation rebalance prompts", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text:
          "My portfolio is 45% tech stocks, 25% S&P 500 ETFs, and 30% bonds. " +
          "Should I rebalance to diversify more?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "clarification",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: ["budget"],
          reasoning: "misread rebalance as construction",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "portfolio_evaluation_corrected_to_agent_task",
      }),
    );
  });

  it("corrects portfolio-builder dispatch for saved portfolio exposure reviews", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text:
          "Does my current portfolio look too exposed if rates stay high for another year, " +
          "and what would you change first?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread existing portfolio exposure review as construction",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.missing_required).toEqual([]);
    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "portfolio_evaluation_corrected_to_agent_task",
      }),
    );
  });

  it("corrects portfolio-builder output for explicit multi-ETF tradeoff prompts", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "If I have $5,000 for 10-15 years, should I prioritize VYM or SCHD, or something more growth-oriented like VOO or QQQ? What are the tradeoffs?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: ["VYM", "SCHD", "VOO", "QQQ"], budget: 5000 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread tradeoff as portfolio construction",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("compare_assets");
    expect(result.entities.symbols).toEqual(["VYM", "SCHD", "VOO", "QQQ"]);
    expect(result.missing_required).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "portfolio_tradeoff_corrected_to_compare_assets",
      }),
    );
  });

  it("corrects options output for prose multi-asset swing-trade comparisons", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Compare NVDA and AMD for a 6-month swing trade. Use available market data, call out valuation and downside risks, and end with a cautious action plan.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA", "AMD"], direction: "bullish", dteHint: "month" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread call out as call options",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("compare_assets");
    expect(result.entities.symbols).toEqual(["NVDA", "AMD"]);
    expect(result.entities.direction).toBeUndefined();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "options_comparison_corrected_to_compare_assets",
      }),
    );
  });

  it("corrects portfolio lot mutations away from compare workflow dispatch", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Add 40 shares of ASTS to my portfolio at an average cost of 28 dollars USD.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["ASTS", "USD"], budget: 28 },
          slots: {
            symbols: { value: ["ASTS", "USD"], source: "user", confidence: "high" },
            budget: { value: 28, source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["core_market"],
          diagnostics: [],
          reasoning: "misread a portfolio mutation as comparison",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("watchlist_or_tracking");
    expect(result.entities.symbols).toEqual(["ASTS"]);
    expect(result.missing_required).toEqual([]);
    expect(result.slots.symbols?.value).toEqual(["ASTS"]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "stateful_tracking_corrected_to_agent_task",
      }),
    );
  });

  it("promotes a clarification whose own workflow already has every required slot", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "find me bullish calls on NVDA 30-45 DTE" },
      fixedClient(
        JSON.stringify({
          routeKind: "clarification",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"], direction: "bullish" },
          slots: { symbol: { value: "NVDA", source: "user", confidence: "high" } },
          preference_updates: [],
          missing_required: ["symbol"],
          tool_bundles: ["clarification"],
          diagnostics: [],
          reasoning: "asked for a symbol the turn already supplied",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.missing_required).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "unnecessary_clarification_corrected" }),
    );
  });

  it("leaves a clarification alone when its workflow really is missing a slot", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "screen calls for me" },
      fixedClient(
        JSON.stringify({
          routeKind: "clarification",
          workflow: "options_screener",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: ["symbol"],
          tool_bundles: ["clarification"],
          diagnostics: [],
          reasoning: "no ticker in the turn",
        }),
      ),
    );

    expect(result.routeKind).toBe("clarification");
    expect(result.missing_required).toEqual(["symbol"]);
    expect(result.tool_bundles).toEqual(["clarification"]);
  });

  it("removes live tool bundles for no-symbol conceptual education", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Explain how to use valuation ratios without over relying on them.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "general_finance_qa",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["core_market", "macro"],
          diagnostics: [],
          reasoning: "conceptual education prompt",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.tool_bundles).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "conceptual_education_no_tools",
      }),
    );
  });

  it("keeps macro tools for forward-looking rate impact questions", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "How should falling rates affect growth stocks over the next year?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "general_finance_qa",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["macro"],
          diagnostics: [],
          reasoning: "macro rate context",
        }),
      ),
    );

    expect(result.tool_bundles).toContain("macro");
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({
        code: "conceptual_education_no_tools",
      }),
    );
  });

  it("recovers the macro tool bundle for a current Fear and Greed request when the router omits a workflow", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Show me the current Fear and Greed index",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["core_market"],
          diagnostics: [],
          reasoning: "simple market sentiment request",
        }),
      ),
    );

    expect(result.workflow).toBe("general_finance_qa");
    expect(result.tool_bundles).toContain("macro");
    expect(activeToolsForBundles(result.tool_bundles)).toContain("get_fear_greed");
  });

  it("retains the Fear and Greed tool when the router assigns a non-macro workflow", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Show me the current Fear and Greed index",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "watchlist_or_tracking",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          tool_bundles: ["core_market"],
          diagnostics: [],
          reasoning: "misclassified current index request",
        }),
      ),
    );

    expect(result.tool_bundles).toContain("macro");
    expect(activeToolsForBundles(result.tool_bundles)).toContain("get_fear_greed");
  });

  it("routes missing options symbol to clarification with ask_user bundle", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "build me an options setup" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "options request",
        }),
      ),
    );

    expect(result.routeKind).toBe("clarification");
    expect(result.missing_required).toEqual(["symbol"]);
    expect(result.tool_bundles).toEqual(["clarification"]);
  });

  it("routes missing portfolio budget to clarification", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "build me a diversified portfolio" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio request",
        }),
      ),
    );

    expect(result.routeKind).toBe("clarification");
    expect(result.missing_required).toEqual(["budget"]);
  });

  it("does not clarify when resolved slots supply the required budget", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "build me a portfolio like last time" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {
            budget: { value: 10_000, source: "preference", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "profile supplies budget",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.missing_required).toEqual([]);
    expect(result.slots.budget?.source).toBe("preference");
  });

  it("enriches omitted portfolio constraints from deterministic extraction", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Build a conservative ETF portfolio with $25k for 5 years" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio request but omitted constraints",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("portfolio_builder");
    expect(result.entities.budget).toBe(25_000);
    expect(result.slots.budget).toEqual({
      value: 25_000,
      source: "user",
      confidence: "high",
    });
    expect(result.entities.riskProfile).toBe("conservative");
    expect(result.entities.assetScope).toBe("etf_focused");
    expect(result.entities.timeHorizon).toBe("5y");
  });

  it("does not clarify when prior context supplies the required symbol", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about a call spread?",
        priorTurns: [{ role: "user", text: "Let's look at NVDA" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
          slots: {
            symbol: { value: "NVDA", source: "prior_context", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "prior context supplies symbol",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.missing_required).toEqual([]);
    expect(result.slots.symbol?.source).toBe("prior_context");
  });

  it("enriches omitted option premium caps from deterministic extraction", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "MSFT puts under $500 premium" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["MSFT"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "options request but omitted cap",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.entities.symbols).toEqual(["MSFT"]);
    expect(result.entities.direction).toBe("bearish");
    expect(result.entities.maxPremium).toBe(500);
    expect(result.entities.budget).toBeUndefined();
  });

  it("recovers follow-up symbols only from the nearest prior user turn", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about QQQ?",
        priorTurns: [
          { role: "user", text: "Compare NVDA and AMD" },
          { role: "assistant", text: "NVDA and AMD have different risk profiles." },
          { role: "user", text: "Tell me about SPY" },
          { role: "assistant", text: "SPY tracks large-cap US equities and mentioned IWM." },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "single_asset_analysis",
          entities: { symbols: ["QQQ"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "follow-up",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["QQQ", "SPY"]);
  });

  it("uses the owned underlying instead of a catalyst ticker for covered-call workflows", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "NVDA earnings are today. If I have DRAM, what is the best covered call to sell right now? Cost basis is $51.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread catalyst as underlying",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.entities.symbols).toEqual(["DRAM", "NVDA"]);
    expect(result.entities.heldSymbol).toBe("DRAM");
    expect(result.entities.catalystSymbols).toEqual(["NVDA"]);
    expect(result.entities.costBasis).toBe(51);
    expect(result.entities.dteHint).toBe("event_week");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "covered_call_underlying_corrected",
      }),
    );
  });

  // Historical loss class: "1-2 weeks DTE preservation". The held-symbol
  // correction re-derives dteHint from deterministic extraction; a same-day
  // catalyst mention must not collapse an explicit "1-2 weeks out" request
  // into event_week/0-7 days anywhere in the postprocess.
  it("preserves an explicit 1-2 week DTE through catalyst-driven covered-call correction", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own 100 shares of DRAM at a $51 cost basis. NVDA earnings are today, but I want a covered call 1-2 weeks out. What strike and expiry should I look at?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"], dteHint: "1-2 weeks" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered call on owned DRAM around NVDA catalyst",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.entities.heldSymbol).toBe("DRAM");
    expect(result.entities.dteHint).toBe("1-2 weeks");
    expect(result.slots.dte_target?.value).toBe("7_to_14_days");
  });

  it("keeps covered-call education and suitability prompts out of options workflow dispatch", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own 200 shares of Microsoft (MSFT) and it's been flat. How does selling covered calls work, and is it a good idea?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["MSFT"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread education as a contract screen",
        }),
      ),
    );

    expect(result.routeKind).toBe("agent_task");
    expect(result.workflow).toBe("general_finance_qa");
    expect(result.tool_bundles).toEqual(expect.arrayContaining(["core_market", "options"]));
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "options_workflow_corrected_to_policy_task",
      }),
    );
  });

  it("enriches omitted protective-put hedge context from deterministic extraction", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own 200 shares of NVDA after a big rally. What's a reasonable protective put 30-45 days out that doesn't cost too much?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "options request",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.entities.symbols).toEqual(["NVDA"]);
    expect(result.entities.direction).toBe("bearish");
    expect(result.entities.optionStrategy).toBe("protective_put");
    expect(result.entities.shareQuantity).toBe(200);
    expect(result.entities.heldSymbol).toBe("NVDA");
    expect(result.entities.dteHint).toBe("30-45 days");
  });

  it("keeps an explicit maximum options horizon ahead of a model-normalized hint", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Screen bullish AAPL calls expiring within 60 days.",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", dteHint: "60d" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "options request",
        }),
      ),
    );

    expect(result.entities.dteHint).toBe("0-60 days");
  });

  it("uses the owned underlying instead of a catalyst ticker for protective-put workflows", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "NVDA earnings are today. I own 200 shares of AMD. What protective put should I buy for the next month?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "misread catalyst as underlying",
        }),
      ),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("options_screener");
    expect(result.entities.symbols).toEqual(["AMD", "NVDA"]);
    expect(result.entities.heldSymbol).toBe("AMD");
    expect(result.entities.catalystSymbols).toEqual(["NVDA"]);
    expect(result.entities.optionStrategy).toBe("protective_put");
    expect(result.entities.direction).toBe("bearish");
    expect(result.entities.shareQuantity).toBe(200);
    expect(result.entities.dteHint).toBe("month");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "existing_position_underlying_corrected",
      }),
    );
  });
});

describe("buildRouterPrompt", () => {
  it("does NOT contain a tool catalog (zero-tool router)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).not.toMatch(/tool catalog/i);
    expect(prompt).toMatch(/You have NO tools\./);
  });

  it("includes workflow catalog entries", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain("portfolio_builder");
    expect(prompt).toContain("options_screener");
    expect(prompt).toContain("compare_assets");
    expect(prompt).toContain("agent_task");
    expect(prompt).toContain("workflow_dispatch");
  });

  it("offers the router an ETFs-plus-crypto asset scope (#375)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain('"etfs_and_crypto"');
  });

  it("describes the instruments each asset scope holds, not just its name (#375)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    for (const scope of ASSET_SCOPES) {
      expect(prompt).toMatch(new RegExp(`^  - "${scope}": \\S`, "m"));
    }
    expect(prompt).toMatch(
      /"etfs_and_crypto": funds of any kind \(ETFs, index funds, mutual funds\) together with cryptocurrencies; no individual stocks/,
    );
    expect(prompt).toMatch(
      /"stocks_and_crypto": individual stocks together with cryptocurrencies; no funds/,
    );
    expect(prompt).toMatch(/from the kinds of instruments the user asks for, not the words used/);
    expect(prompt).toMatch(/a stock or bond ETF is a fund, not an individual stock/);
  });

  it("asks the router for the split of the portfolio being built, not of other holdings or caps (#374)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain(
      'stockBondSplit?: { stocks: number; bonds: number; describes: "requested_portfolio" | "existing_holdings" }',
    );
    expect(prompt).toMatch(/"requested_portfolio" only for[^\n]*portfolio this turn asks to build/);
    expect(prompt).toMatch(/"existing_holdings" when the ratio describes[^\n]*already has/);
    expect(prompt).toMatch(/caps each position[^\n]*maxSinglePositionPct, not a split/);
  });

  it("tells the router that naming asset classes is not a position count (#374)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toMatch(/positionCount[^\n]*not the number of asset classes/);
  });

  it("tells the router a scope that describes only this request is not a lasting preference (#374)", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toMatch(/changes the one being discussed, scopes only that request/);
  });

  it("asks the router to preserve compare metrics such as macro hedge intent", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain("compareMetrics");
    expect(prompt).toContain("macro_hedge");
  });

  it("tells the router to distinguish covered-call underlyings from catalyst tickers", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain("heldSymbol");
    expect(prompt).toContain("catalystSymbols");
    expect(prompt).toContain("costBasis");
    expect(prompt).toContain("covered call");
    expect(prompt).not.toContain("NVDA earnings are today");
    expect(prompt).not.toContain('symbols=["DRAM","NVDA"]');
  });

  it("describes broad sector and macro research as general finance QA", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain("market structure");
    expect(prompt).toContain("sector");
    expect(prompt).toContain("monetary policy");
    expect(prompt).toContain("emerging markets");
  });

  it("renders profile snapshot and prior turns inline", () => {
    const prompt = buildRouterPrompt({
      ...BASE_INPUT,
      profileSnapshot: { risk_profile: "aggressive" },
      priorTurns: [{ role: "user", text: "hello" }],
    });
    expect(prompt).toContain("risk_profile");
    expect(prompt).toContain("aggressive");
    expect(prompt).toContain("[user] hello");
  });
});

describe("Fallback playbook rendering — missing_required assertion (task 9.2)", () => {
  it("renders a fallback playbook with an ask_user directive when missing_required is non-empty", () => {
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({
      fallbackContext: {
        assumptionsBlock: "Assumptions (reproduce exactly): (none)",
        missingRequired: ["symbol"],
      },
    });
    const prompt = builder.build();
    expect(prompt).toContain("Missing Required Information");
    expect(prompt).toContain("symbol");
    expect(prompt).toContain("ask_user");
  });

  it("omits the missing-info section when missing_required is empty", () => {
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({
      fallbackContext: {
        assumptionsBlock: "Assumptions: (none)",
        missingRequired: [],
      },
    });
    const prompt = builder.build();
    expect(prompt).not.toContain("Missing Required Information");
  });
});

describe("Router LLM client isolation", () => {
  it("does not import any AgentTool registration code paths", async () => {
    // We can't statically prove absence, but importing router should not
    // pull in tool-adapter or the pi extension module.
    const mod = await import("../../../src/routing/router.js");
    expect(typeof mod.route).toBe("function");
  });
});

describe("live-router deterministic context recovery", () => {
  it("carries prior symbols for an explicit same-question follow-up", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "same question for QQQ",
        priorTurns: [
          { role: "user", text: "I'm holding $500k-$1M in SPY — how is it positioned?" },
          { role: "assistant", text: "SPY tracks the S&P 500." },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["QQQ"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "follow-up",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["QQQ", "SPY"]);
    expect(result.entities.budget).toBeUndefined();
  });

  it("recovers saved portfolio symbols and risk profile for an exposure review", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "does my current portfolio look too exposed if rates stay high?",
        profileSnapshot: {
          risk_profile: "moderate",
        },
        portfolioPositions: [
          { symbol: "SPY", quantity: 100 },
          { symbol: "TLT", quantity: 100 },
          { symbol: "AMD", quantity: 100 },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          workflow: "general_finance_qa",
          entities: { symbols: [], compareMetrics: ["interest_rates"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio exposure review",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["SPY", "TLT", "AMD"]);
    expect(result.entities.riskProfile).toBe("moderate");
    expect(result.slots.risk_profile).toMatchObject({
      value: "moderate",
      source: "preference",
    });
  });

  it("recovers covered-call strategy and owned share quantity from profile context", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "should I sell calls against my AMD shares for the next 1-2 weeks?",
        portfolioPositions: [
          { symbol: "AMD", quantity: 40, costBasis: 40 },
          { symbol: "AMD", quantity: 60, costBasis: 60 },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AMD"], heldSymbol: "AMD", direction: "bullish" },
          slots: {
            symbol: { value: "AMD", source: "user", confidence: "high" },
            time_horizon: { value: "1-2 weeks", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "sell calls",
        }),
      ),
    );

    expect(result.entities.optionStrategy).toBe("covered_call");
    expect(result.entities.shareQuantity).toBe(100);
    expect(result.entities.costBasis).toBe(52);
    expect(result.slots.strategy).toMatchObject({ value: "covered_call", source: "user" });
  });

  it("does not average saved cost bases across currencies", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "should I sell calls against my AMD shares for the next 1-2 weeks?",
        portfolioPositions: [
          { symbol: "AMD", quantity: 50, costBasis: 40, currency: "USD" },
          { symbol: "AMD", quantity: 50, costBasis: 60, currency: "CAD" },
        ],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AMD"], heldSymbol: "AMD" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "sell calls",
        }),
      ),
    );

    expect(result.entities.shareQuantity).toBe(100);
    expect(result.entities.costBasis).toBeUndefined();
  });

  it("prefers canonical saved position values over model-only financial numbers", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "should I sell calls against my AMD shares for the next 1-2 weeks?",
        portfolioPositions: [{ symbol: "AMD", quantity: 100, costBasis: 52, currency: "USD" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: {
            symbols: ["AMD"],
            heldSymbol: "AMD",
            shareQuantity: 900,
            costBasis: 999,
          },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "sell calls",
        }),
      ),
    );

    expect(result.entities.shareQuantity).toBe(100);
    expect(result.entities.costBasis).toBe(52);
  });

  it("drops model-only catalyst symbols from an existing-position request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "should I sell calls against my AMD shares for the next 1-2 weeks?",
        portfolioPositions: [{ symbol: "AMD", quantity: 100, currency: "USD" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AMD", "NVDA"], heldSymbol: "AMD" },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "sell calls",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["AMD"]);
    expect(result.entities.catalystSymbols).toBeUndefined();
  });

  it("clears an unsupported model catalyst from a single-symbol position request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What protective put should I buy for my AMD shares next month?",
        portfolioPositions: [{ symbol: "AMD", quantity: 200 }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: {
            symbols: ["AMD"],
            heldSymbol: "AMD",
            catalystSymbols: ["NVDA"],
            optionStrategy: "protective_put",
            direction: "bearish",
          },
          slots: { symbol: { value: "AMD", source: "user", confidence: "high" } },
          preference_updates: [],
          missing_required: [],
          reasoning: "protective put",
        }),
      ),
    );

    expect(result.entities.symbols).toEqual(["AMD"]);
    expect(result.entities.catalystSymbols).toBeUndefined();
  });
});

describe("router cost-basis context guard", () => {
  function outputFor(entities: Record<string, unknown>): RouterLlmClient {
    return fixedClient(
      JSON.stringify({
        routeKind: "agent_task",
        entities,
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "test",
      }),
    );
  }

  it("drops a model cost basis invented from a bare follow-up price", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about at $500?",
        priorTurns: [
          { role: "user", text: "tell me about NVDA" },
          { role: "assistant", text: "NVDA is trading around $450, up 1.2% today." },
        ],
      },
      outputFor({ symbols: ["NVDA"], costBasis: 500 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a model cost basis for a different ticker and amount", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about MSFT at $250?",
        priorTurns: [
          { role: "user", text: "tell me about NVDA" },
          { role: "assistant", text: "NVDA is trading around $450." },
        ],
      },
      outputFor({ symbols: ["MSFT"], costBasis: 250 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not take an assistant quote as cost-basis support", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about it?",
        priorTurns: [{ role: "assistant", text: "NVDA is trading around $450." }],
      },
      outputFor({ symbols: ["NVDA"], costBasis: 450 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps the amount the user gives in reply to an assistant cost-basis question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not take an unrelated assistant question as cost-basis support", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What is AAPL's P/E ratio?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("rejects a cost-basis question reply for a different holding", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["MSFT"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps a cost-basis question reply when the question omits the symbol", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What was your purchase price?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a cost-basis question reply when the model omits symbols", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: [], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a reply to a per-share purchase question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "How much did you pay per share for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a reply to a plain personal pay question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "How much did you pay?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a reply to a plain personal basis question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "What is your basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a reply to a price-before-verb purchase question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "At what price had you bought AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a reply to an active pay question with a bounded modifier", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$150",
        priorTurns: [{ role: "assistant", text: "How much did you originally pay for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not treat a passive dividend-received question as a cost-basis request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$1",
        priorTurns: [{ role: "assistant", text: "How much were you paid in AAPL dividends?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 1 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not treat a target-price question as a cost-basis request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "$200",
        priorTurns: [
          {
            role: "assistant",
            text: "What is your target price for AAPL shares bought yesterday?",
          },
        ],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not treat a dividend question as a cost-basis request", async () => {
    const plain = await route(
      {
        ...BASE_INPUT,
        text: "$1",
        priorTurns: [{ role: "assistant", text: "How much does AAPL pay in dividends?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 1 }),
    );
    const perShare = await route(
      {
        ...BASE_INPUT,
        text: "$1",
        priorTurns: [{ role: "assistant", text: "How much does AAPL pay per share in dividends?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 1 }),
    );

    expect(plain.entities.costBasis).toBeUndefined();
    expect(perShare.entities.costBasis).toBeUndefined();
  });

  it("does not treat a quantity holding question as a cost-basis request", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "100",
        priorTurns: [{ role: "assistant", text: "How many shares of AAPL do you own?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps the basis from an earlier question-and-answer turn in a later follow-up", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What about AAPL at 180?",
        priorTurns: [
          { role: "assistant", text: "What is your cost basis for AAPL?" },
          { role: "user", text: "$150" },
          { role: "assistant", text: "Got it." },
        ],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a model basis in a later follow-up when the earlier basis reply gave no value", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What about AAPL at 180?",
        priorTurns: [
          { role: "assistant", text: "What is your cost basis for AAPL?" },
          { role: "user", text: "I don't know" },
          { role: "assistant", text: "No problem." },
        ],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 180 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a later follow-up basis when the earlier basis reply gave holding context without a value", async () => {
    // Holding context establishes a basis role but states no basis amount, so
    // the model's 150 does not trace to any user-stated number.
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What about AAPL at 180?",
        priorTurns: [
          { role: "assistant", text: "What is your cost basis for AAPL?" },
          { role: "user", text: "I bought 100 shares last year" },
          { role: "assistant", text: "Thanks." },
        ],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps a derived basis from a purchase total", async () => {
    // The user states quantity and total, not a per-share price: the model's
    // basis traces to the stated total divided by the stated quantity.
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 shares of AVGO for $15,000. What covered call should I sell?",
      },
      outputFor({ symbols: ["AVGO"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a model basis when the user only states that they own the holding", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own AAPL, covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a model basis when the user states only a share count for the holding", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own 300 AAPL. What covered calls should I sell?" },
      outputFor({ symbols: ["AAPL"], costBasis: 330 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a model basis in a holding-only reply to a basis question", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 shares last year",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("never grounds a basis in a stated share count", async () => {
    const shares = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 shares last year",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );
    const tickerCount = await route(
      { ...BASE_INPUT, text: "I own 300 AAPL. What covered calls should I sell?" },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );

    expect(shares.entities.costBasis).toBeUndefined();
    expect(tickerCount.entities.costBasis).toBeUndefined();
  });

  it("keeps a basis stated with ownership-at wording without the word shares", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own 100 AAPL at $150. What covered call should I sell?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a basis derived from a stated total and quantity, including a k suffix", async () => {
    const paid = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 shares of AAPL. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const scaled = await route(
      { ...BASE_INPUT, text: "I paid 15k for 100 shares of AAPL. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(paid.entities.costBasis).toBe(150);
    expect(scaled.entities.costBasis).toBe(150);
  });

  it("treats a hyphenated share count as a quantity when deriving a basis", async () => {
    const derived = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for my 100-share AAPL position. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const shareCount = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for my 100-share AAPL position. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );

    expect(derived.entities.costBasis).toBe(150);
    expect(shareCount.entities.costBasis).toBeUndefined();
  });

  it("never takes a stated purchase total as the per-share basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 shares of AAPL. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps a per-share basis stated alongside a share count", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid $150 per share for 100 shares of AAPL. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not treat a currency code after an amount as a share count", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL at 150 USD. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in a premium, strike, or target amount", async () => {
    const premium = await route(
      { ...BASE_INPUT, text: "I own AAPL and want at least $2 premium. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );
    const strike = await route(
      { ...BASE_INPUT, text: "I own AAPL. Covered calls with a strike above $340?" },
      outputFor({ symbols: ["AAPL"], costBasis: 340 }),
    );

    expect(premium.entities.costBasis).toBeUndefined();
    expect(strike.entities.costBasis).toBeUndefined();
  });

  it("treats any ISO currency code after an amount as a currency, not a ticker", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL at 150 INR. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in an amount stated for a different holding", async () => {
    const other = await route(
      { ...BASE_INPUT, text: "I own MSFT at $300 and also own AAPL. Covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );
    const own = await route(
      { ...BASE_INPUT, text: "I own MSFT at $300 and AAPL at $150. Covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(other.entities.costBasis).toBeUndefined();
    expect(own.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in a current quote or market value", async () => {
    const quote = await route(
      { ...BASE_INPUT, text: "I own AAPL; its current market price is $200. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );
    const trading = await route(
      { ...BASE_INPUT, text: "I own AAPL and it is trading at $200. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );
    const marketValue = await route(
      { ...BASE_INPUT, text: "I own 100 shares of AAPL worth $30,000. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );

    expect(quote.entities.costBasis).toBeUndefined();
    expect(trading.entities.costBasis).toBeUndefined();
    expect(marketValue.entities.costBasis).toBeUndefined();
  });

  it("scopes basis clauses to the held symbol when a catalyst is named first", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "NVDA earnings are next week. I own 100 shares of AMD at $150, covered call ideas?",
      },
      outputFor({ symbols: ["NVDA", "AMD"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not split clauses inside comma-grouped or decimal numbers", async () => {
    const grouped = await route(
      { ...BASE_INPUT, text: "I bought 1,000 AAPL at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const decimal = await route(
      { ...BASE_INPUT, text: "I bought 1,000 AAPL at $150.25. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150.25 }),
    );

    expect(grouped.entities.costBasis).toBe(150);
    expect(decimal.entities.costBasis).toBe(150.25);
  });

  it("grounds a saved basis only for the held symbol", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "NVDA earnings are next week; I own AMD, covered call ideas?",
        portfolioPositions: [
          { symbol: "NVDA", quantity: 100, costBasis: 50, currency: "USD" },
          { symbol: "AMD", quantity: 100, currency: "USD" },
        ],
      },
      outputFor({ symbols: ["AMD", "NVDA"], heldSymbol: "AMD", costBasis: 50 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not ground a basis in a quote given in a basis-question reply", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I don't know; it is trading at $200",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("scopes quote wording to its own amount within a clause", async () => {
    const stated = await route(
      { ...BASE_INPUT, text: "I own AAPL at $150 currently trading at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const quoted = await route(
      { ...BASE_INPUT, text: "I bought AAPL at $150 currently trading at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(stated.entities.costBasis).toBe(150);
    expect(quoted.entities.costBasis).toBeUndefined();
  });

  it("does not ground a basis in a prospective purchase or sale price", async () => {
    const buyMore = await route(
      { ...BASE_INPUT, text: "I own AAPL and plan to buy more at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const sellAt = await route(
      { ...BASE_INPUT, text: "I own AAPL and would sell at $350. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 350 }),
    );

    expect(buyMore.entities.costBasis).toBeUndefined();
    expect(sellAt.entities.costBasis).toBeUndefined();
  });

  it("keeps a same-day purchase price as a stated basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL today at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in a transaction fee", async () => {
    const commission = await route(
      {
        ...BASE_INPUT,
        text: "I bought AAPL at $150 and paid a $2 commission. Covered call ideas?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );
    const feeOf = await route(
      { ...BASE_INPUT, text: "I bought AAPL at $150 with fees of $5. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 5 }),
    );

    expect(commission.entities.costBasis).toBeUndefined();
    expect(feeOf.entities.costBasis).toBeUndefined();
  });

  it("treats a lowercase ticker after a number as a quantity", async () => {
    const derived = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 aapl shares. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const total = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 aapl shares. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );

    expect(derived.entities.costBasis).toBe(150);
    expect(total.entities.costBasis).toBeUndefined();
  });

  it("divides only purchase totals, never per-share prices, by a quantity", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought 100 AAPL at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 1.5 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not ground a basis in a purchase year or date", async () => {
    const year = await route(
      { ...BASE_INPUT, text: "I bought AAPL in 2020. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 2020 }),
    );
    const dateDay = await route(
      { ...BASE_INPUT, text: "I bought AAPL on 3/15 at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15 }),
    );
    const monthDay = await route(
      { ...BASE_INPUT, text: "I bought AAPL on March 15 at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15 }),
    );
    const stated = await route(
      { ...BASE_INPUT, text: "I bought AAPL on 3/15 at $150. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(year.entities.costBasis).toBeUndefined();
    expect(dateDay.entities.costBasis).toBeUndefined();
    expect(monthDay.entities.costBasis).toBeUndefined();
    expect(stated.entities.costBasis).toBe(150);
  });

  it("pairs a purchase total only with the share count in its own clause", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I paid $15,000 for 100 AAPL shares and later sold 50 shares. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("admits only answer-shaped amounts from a basis-question reply", async () => {
    const performance = await route(
      {
        ...BASE_INPUT,
        text: "I don't know; the shares are up $20 today",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 20 }),
    );
    const approximate = await route(
      {
        ...BASE_INPUT,
        text: "about $150 per share",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(performance.entities.costBasis).toBeUndefined();
    expect(approximate.entities.costBasis).toBe(150);
  });

  it("recognizes 'for each' as per-share wording", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid $150 for each of my 100 shares of AAPL. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in per-share income", async () => {
    const dividends = await route(
      { ...BASE_INPUT, text: "I own AAPL and received $2 per share in dividends. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );
    const labeled = await route(
      { ...BASE_INPUT, text: "I own 100 AAPL at $2 per share dividend. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );

    expect(dividends.entities.costBasis).toBeUndefined();
    expect(labeled.entities.costBasis).toBeUndefined();
  });

  it("reads currency words before a per-share marker as per-share", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I paid 150 dollars per share for 100 shares of AAPL. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("reads any currency code before a per-share marker as per-share", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid 150 EUR per share for 100 shares of SAP. Covered calls?" },
      outputFor({ symbols: ["SAP"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in a completed sale price", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL at $150 then sold some at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("treats scaled share counts as quantities", async () => {
    const derived = await route(
      { ...BASE_INPUT, text: "I paid $150k for 1k AAPL shares. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const count = await route(
      { ...BASE_INPUT, text: "I paid $150k for 1k AAPL shares. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 1000 }),
    );

    expect(derived.entities.costBasis).toBe(150);
    expect(count.entities.costBasis).toBeUndefined();
  });

  it("keeps completed purchases with time or holding modifiers", async () => {
    const lastYear = await route(
      { ...BASE_INPUT, text: "I bought AAPL last year at $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const currentPosition = await route(
      { ...BASE_INPUT, text: "I bought my current AAPL position at $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const currentlyHold = await route(
      { ...BASE_INPUT, text: "I currently hold 100 AAPL at $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const lastPrice = await route(
      { ...BASE_INPUT, text: "I own AAPL, last price $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(lastYear.entities.costBasis).toBe(150);
    expect(currentPosition.entities.costBasis).toBe(150);
    expect(currentlyHold.entities.costBasis).toBe(150);
    expect(lastPrice.entities.costBasis).toBeUndefined();
  });

  it("targets the extracted held symbol for an existing-position option request", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "NVDA earnings are next week; I own AMD at $150, covered calls?" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"], costBasis: 150 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered calls",
        }),
      ),
    );

    expect(result.entities.symbols[0]).toBe("AMD");
    expect(result.entities.costBasis).toBe(150);
  });

  it("treats bare 'is at' price wording as a quote", async () => {
    const pronoun = await route(
      { ...BASE_INPUT, text: "I own AAPL and it is at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );
    const ticker = await route(
      { ...BASE_INPUT, text: "I own AAPL and AAPL is at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );
    const basisIsAt = await route(
      { ...BASE_INPUT, text: "I own AAPL and my cost basis is at $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(pronoun.entities.costBasis).toBeUndefined();
    expect(ticker.entities.costBasis).toBeUndefined();
    expect(basisIsAt.entities.costBasis).toBe(150);
  });

  it("treats a position cost after a share count as a purchase total", async () => {
    const total = await route(
      { ...BASE_INPUT, text: "I bought 100 AAPL shares that cost $15,000. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );
    const derived = await route(
      { ...BASE_INPUT, text: "I bought 100 AAPL shares that cost $15,000. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    const average = await route(
      { ...BASE_INPUT, text: "I own 100 AAPL shares with avg cost $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(total.entities.costBasis).toBeUndefined();
    expect(derived.entities.costBasis).toBe(150);
    expect(average.entities.costBasis).toBe(150);
  });

  it("attaches an amount to the nearest preceding holding in a mixed clause", async () => {
    const other = await route(
      { ...BASE_INPUT, text: "I own AAPL alongside MSFT at $300; covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL", "MSFT"], costBasis: 300 }),
    );
    const own = await route(
      { ...BASE_INPUT, text: "I own AAPL at $150 alongside MSFT; covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL", "MSFT"], costBasis: 150 }),
    );

    expect(other.entities.costBasis).toBeUndefined();
    expect(own.entities.costBasis).toBe(150);
  });

  it("never reads a model-listed currency code as a share-count ticker", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL at 150 INR. Covered call ideas?" },
      outputFor({ symbols: ["AAPL", "INR"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not synthesize a weighted average across purchase lots", async () => {
    // Out of the approved grounding sources (stated amount, total over
    // quantity, saved position): a multi-lot average falls back to the
    // missing-basis disclosure.
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 AAPL at $150 and another 100 at $200. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 175 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("divides only amounts classified as purchase totals", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought 100 AAPL with a unit cost of $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 1.5 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("pairs each purchase total with its nearest share count", async () => {
    const crossed = await route(
      {
        ...BASE_INPUT,
        text: "I paid $15,000 for 100 AAPL shares plus $10,000 for 50 AAPL shares. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );
    const paired = await route(
      {
        ...BASE_INPUT,
        text: "I paid $15,000 for 100 AAPL shares plus $10,000 for 50 AAPL shares. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );

    expect(crossed.entities.costBasis).toBeUndefined();
    expect(paired.entities.costBasis).toBe(200);
  });

  it("treats closing and other price-move wording as a quote", async () => {
    const closed = await route(
      { ...BASE_INPUT, text: "I own AAPL and it closed at $200. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 200 }),
    );
    const rose = await route(
      { ...BASE_INPUT, text: "I own AAPL and it rose to $210. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 210 }),
    );

    expect(closed.entities.costBasis).toBeUndefined();
    expect(rose.entities.costBasis).toBeUndefined();
  });

  it("attaches a price before a ticker to the following holding", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I paid $150 for AAPL alongside my MSFT position; covered calls on MSFT?",
      },
      outputFor({ symbols: ["MSFT", "AAPL"], heldSymbol: "MSFT", costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("lets an explicit basis label override quote wording", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is now $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("treats a bought-worth amount as a purchase total", async () => {
    const total = await route(
      {
        ...BASE_INPUT,
        text: "I bought $15,000 worth of AAPL representing 100 shares. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );
    const derived = await route(
      {
        ...BASE_INPUT,
        text: "I bought $15,000 worth of AAPL representing 100 shares. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(total.entities.costBasis).toBeUndefined();
    expect(derived.entities.costBasis).toBe(150);
  });

  it("accepts a currency word in a bare basis reply", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "150 dollars",
        priorTurns: [{ role: "assistant", text: "What is your cost basis for AAPL?" }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("recognizes average price as explicit basis wording", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own AAPL; my average price is $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps an approximate price in a completed purchase", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL shares at about $150 per share. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("targets the extracted holding when the model lists only a catalyst", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "NVDA earnings are next week; I own AMD at $150, covered calls?" },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"], heldSymbol: "NVDA", costBasis: 150 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered calls",
        }),
      ),
    );

    expect(result.entities.heldSymbol).toBe("AMD");
    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a stock basis in an option-leg price", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own AAPL and bought a put for $2 per share; suggest covered calls too",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("masks another holding whose ticker is also a currency code", async () => {
    const other = await route(
      { ...BASE_INPUT, text: "I own AMD at $120 and also own AAPL. Covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL"], costBasis: 120 }),
    );
    const quantity = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 AMD. Covered calls?" },
      outputFor({ symbols: ["AMD"], costBasis: 150 }),
    );

    expect(other.entities.costBasis).toBeUndefined();
    expect(quantity.entities.costBasis).toBe(150);
  });

  it("does not ground a basis in a negated amount", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is not $100. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("never divides a purchase total by an option contract count", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own AAPL and paid $300 for 2 contracts; covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("honors negation before the acquisition verb", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I never bought AAPL at $150; I inherited it. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("attaches each amount to its genuinely nearest ticker", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid $150 for AAPL plus $300 for MSFT; covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL", "MSFT"], costBasis: 300 }),
    );
    const own = await route(
      { ...BASE_INPUT, text: "I paid $150 for AAPL plus $300 for MSFT; covered calls on AAPL?" },
      outputFor({ symbols: ["AAPL", "MSFT"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
    expect(own.entities.costBasis).toBe(150);
  });

  it("honors a same-turn correction to a stated basis", async () => {
    const corrected = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is $100, but actually $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(corrected.entities.costBasis).toBe(150);
  });

  it("rejects the superseded amount of a same-turn correction", async () => {
    const texts = [
      "My AAPL cost basis is $100, but actually $150. Covered calls?",
      "My AAPL cost basis is $100. Actually, it is $150. Covered calls?",
    ];
    for (const text of texts) {
      const superseded = await route(
        { ...BASE_INPUT, text },
        outputFor({ symbols: ["AAPL"], costBasis: 100 }),
      );
      const corrected = await route(
        { ...BASE_INPUT, text },
        outputFor({ symbols: ["AAPL"], costBasis: 150 }),
      );

      expect(superseded.entities.costBasis).not.toBe(100);
      expect(corrected.entities.costBasis).toBe(150);
    }
  });

  it("prefers a basis stated in the current turn over a superseded earlier basis", async () => {
    const priorTurns: RouterInputContext["priorTurns"] = [
      { role: "user", text: "My AAPL cost basis is $100." },
      { role: "assistant", text: "Got it." },
    ];
    const stale = await route(
      {
        ...BASE_INPUT,
        text: "My AAPL cost basis is now $150. Covered calls on AAPL?",
        priorTurns,
      },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );
    const staleSaved = await route(
      {
        ...BASE_INPUT,
        text: "My AAPL cost basis is now $150. Covered calls on AAPL?",
        portfolioPositions: [{ symbol: "AAPL", quantity: 100, costBasis: 100 }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );
    const carried = await route(
      { ...BASE_INPUT, text: "Covered calls on my AAPL?", priorTurns },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );
    const savedWithQuote = await route(
      {
        ...BASE_INPUT,
        text: "AAPL is trading at $180. Covered calls on my AAPL?",
        portfolioPositions: [{ symbol: "AAPL", quantity: 100, costBasis: 100 }],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );

    const current = await route(
      {
        ...BASE_INPUT,
        text: "My AAPL cost basis is now $150. Covered calls on AAPL?",
        priorTurns,
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    // The superseded basis is never used; the current one is kept.
    expect(stale.entities.costBasis).not.toBe(100);
    expect(staleSaved.entities.costBasis).not.toBe(100);
    expect(current.entities.costBasis).toBe(150);
    expect(carried.entities.costBasis).toBe(100);
    expect(savedWithQuote.entities.costBasis).toBe(100);
  });

  it("treats 'for a total cost of' as a purchase total", async () => {
    const total = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 AAPL shares for a total cost of $15,000. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );
    const derived = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 AAPL shares for a total cost of $15,000. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(total.entities.costBasis).toBeUndefined();
    expect(derived.entities.costBasis).toBe(150);
  });

  it("scopes negation to the claim it modifies", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I did not pay commission when I bought AAPL at $150. Covered calls?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("carries a plain contrast correction onto the replacement amount", async () => {
    const replacement = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is not $100 but $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const rejected = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is not $100 but $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 100 }),
    );

    expect(replacement.entities.costBasis).toBe(150);
    expect(rejected.entities.costBasis).toBeUndefined();
  });

  it("grounds a prior-turn basis for the extracted underlying", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "NVDA earnings next week; I own AMD, covered calls?",
        priorTurns: [{ role: "user", text: "I bought AMD at $150." }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["NVDA"], costBasis: 150 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered calls",
        }),
      ),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("pairs a total with a share count in a comma appositive", async () => {
    const total = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for AAPL, representing 100 shares. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 15000 }),
    );
    const derived = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for AAPL, representing 100 shares. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );
    const sold = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for AAPL and later sold 50 shares. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );

    expect(total.entities.costBasis).toBeUndefined();
    expect(derived.entities.costBasis).toBe(150);
    expect(sold.entities.costBasis).toBeUndefined();
  });

  it("does not ground a basis in an unrealized gain or loss", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own AAPL and am down $50 per share. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 50 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("does not ground a basis in a split ratio", async () => {
    const four = await route(
      { ...BASE_INPUT, text: "I bought AAPL at $150 after a 4-for-1 split. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 4 }),
    );
    const one = await route(
      { ...BASE_INPUT, text: "I bought AAPL at $150 after a 4-for-1 split. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 1 }),
    );

    expect(four.entities.costBasis).toBeUndefined();
    expect(one.entities.costBasis).toBeUndefined();
  });

  it("recognizes completed entry wording in the basis role gate", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I got in AAPL at $150; covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a corrected basis through the existing-position rewrite", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own AAPL; my cost basis is $100, but actually $150; covered calls?",
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], heldSymbol: "AAPL", costBasis: 150 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered calls",
        }),
      ),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("carries a sentence-separated correction to the replacement basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "My AAPL cost basis is $100. Actually, it is $150. Covered calls?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("does not ground a stock basis in a trailing option-leg label", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I own AAPL and bought a $2 put; suggest covered calls too" },
      outputFor({ symbols: ["AAPL"], costBasis: 2 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("scopes basis clauses to lowercase tickers", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own 100 shares of msft at $300 and also own 100 shares of aapl. Covered calls on aapl?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 300 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a derived basis that misses the stated total over quantity by more than 0.5%", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "I paid $15,000 for 100 shares of AAPL. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 149 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a spelled-out basis so the missing-basis path applies", async () => {
    // Only numerals ground a basis. A spelled-out amount falls back to the
    // deterministic extractor, which finds none, so no basis is presented as
    // a user-stated number and the prompt discloses the missing basis instead.
    const result = await route(
      { ...BASE_INPUT, text: "I bought AAPL at one-fifty. Covered call ideas?" },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("prefers the extracted basis over an ungrounded model basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Sell a covered call on DRAM; cost basis is $51." },
      outputFor({ symbols: ["DRAM"], costBasis: 510 }),
    );

    expect(result.entities.costBasis).toBe(51);
  });

  it("does not use another holding's prior question as basis context", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "What about AAPL at 180?",
        priorTurns: [
          { role: "assistant", text: "What is your cost basis for MSFT?" },
          { role: "user", text: "$150" },
        ],
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps an explicitly stated cost basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Sell a covered call on DRAM; cost basis is $51." },
      outputFor({ symbols: ["DRAM"], costBasis: 51 }),
    );

    expect(result.entities.costBasis).toBe(51);
  });

  it("keeps a natural purchase wording basis", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I bought 100 shares of DRAM at $51. What covered call should I sell?",
      },
      outputFor({ symbols: ["DRAM"], costBasis: 51 }),
    );

    expect(result.entities.costBasis).toBe(51);
  });

  it("keeps a model basis corroborated by ownership-at wording", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own 100 shares of AAPL at $150. What covered call should I sell?",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a model basis corroborated by a recognized held position", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I have 100 shares of AAPL at $150. Suggest covered calls.",
      },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.heldSymbol).toBe("AAPL");
    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a basis established by an earlier user turn for the same symbol", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "what about at $500?",
        priorTurns: [{ role: "user", text: "I bought 100 shares of NVDA at $400." }],
      },
      outputFor({ symbols: ["NVDA"], costBasis: 400 }),
    );

    expect(result.entities.costBasis).toBe(400);
  });

  it("revalidates the model basis after follow-up symbol recovery", async () => {
    // The model returns no symbols, so the basis only becomes attributable once
    // the follow-up recovery restores NVDA from the prior user turn.
    const recovered = await route(
      {
        ...BASE_INPUT,
        text: "what about at $500?",
        priorTurns: [{ role: "user", text: "I bought 100 shares of NVDA at $400." }],
      },
      outputFor({ symbols: [], costBasis: 400 }),
    );
    const noBasisContext = await route(
      {
        ...BASE_INPUT,
        text: "what about at $500?",
        priorTurns: [
          { role: "user", text: "tell me about NVDA" },
          { role: "assistant", text: "NVDA is trading around $450." },
        ],
      },
      outputFor({ symbols: [], costBasis: 500 }),
    );

    expect(recovered.entities.symbols).toEqual(["NVDA"]);
    expect(recovered.entities.costBasis).toBe(400);
    expect(noBasisContext.entities.costBasis).toBeUndefined();
  });

  it("keeps a model cost basis corroborated by the saved position", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "should I add to my AMD position?",
        portfolioPositions: [{ symbol: "AMD", quantity: 100, costBasis: 52, currency: "USD" }],
      },
      outputFor({ symbols: ["AMD"], costBasis: 52 }),
    );

    expect(result.entities.costBasis).toBe(52);
  });

  it("keeps an explicit hypothetical/scenario basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "What if I bought AAPL at $220? What covered call should I sell?" },
      outputFor({ symbols: ["AAPL"], costBasis: 220 }),
    );

    expect(result.entities.costBasis).toBe(220);
  });

  it("keeps a politely phrased purchase basis", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Could you suggest covered calls on AAPL? I bought at $150." },
      outputFor({ symbols: ["AAPL"], costBasis: 150 }),
    );

    expect(result.entities.costBasis).toBe(150);
  });
});

describe("route capability manifest", () => {
  it("declares all canonical route kinds", () => {
    expect(Object.keys(ROUTE_CAPABILITY_MANIFEST).sort()).toEqual([
      "agent_task",
      "clarification",
      "pass_through",
      "workflow_dispatch",
    ]);
  });

  it("resolves active tools from selected bundles", () => {
    const tools = activeToolsForBundles(
      ["core_market", "clarification"],
      [
        "get_stock_quote",
        "screen_stocks",
        "ask_user",
        "get_option_chain",
        "manage_alerts",
        "daily_watchlist_report",
        "manage_notifications",
      ],
    );

    expect(tools).toEqual([
      "get_stock_quote",
      "screen_stocks",
      "manage_alerts",
      "daily_watchlist_report",
      "manage_notifications",
      "ask_user",
    ]);
    expect(TOOL_BUNDLE_TOOLS.options).toContain("get_option_chain");
  });

  it("exposes stock screening only through the core market bundle", () => {
    expect(TOOL_BUNDLE_TOOLS.core_market).toContain("screen_stocks");
    expect(activeToolsForBundles(["macro"])).not.toContain("screen_stocks");
    expect(activeToolsForBundles(["sentiment"])).not.toContain("screen_stocks");
    expect(activeToolsForBundles(["sec"])).not.toContain("screen_stocks");
  });

  it("keeps macro tools for interest-rate comparisons", async () => {
    const output = await route(
      BASE_INPUT,
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "compare_assets",
          entities: { symbols: ["SPY", "QQQ"], compareMetrics: ["interest_rates"] },
          slots: {},
          preference_updates: [],
          missing_required: [],
          diagnostics: [],
          reasoning: "rate-sensitive comparison",
        }),
      ),
    );
    const context = buildResolvedTurnContext(BASE_INPUT, output, {
      availableToolNames: ["get_stock_quote", "get_economic_data"],
    });

    expect(context.toolBundles).toContain("macro");
    expect(context.activeToolNames).toContain("get_economic_data");
  });
});

describe("ResolvedTurnContext", () => {
  it("records route, tool, memory, and diagnostic provenance", async () => {
    const output = await route(
      BASE_INPUT,
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: ["AAPL"] },
          slots: {
            symbol: { value: "AAPL", source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          diagnostics: [{ code: "example", message: "corrected" }],
          reasoning: "x",
        }),
      ),
    );
    const context = buildResolvedTurnContext(BASE_INPUT, output, {
      availableToolNames: ["get_stock_quote", "search_ticker", "ask_user"],
    });

    expect(context.routeKind).toBe("agent_task");
    expect(context.toolBundles).toContain("core_market");
    expect(context.activeToolNames).toContain("get_stock_quote");
    expect(context.memoryQueryPlan.categories).toContain("investor_profile");
    expect(context.diagnostics[0]?.code).toBe("example");
    expect(context.planning.version).toBe("planning-v1");
    expect(context.planning.taskFamily).toBe("single_asset_decision");
  });
});

describe("portfolio asset scope from the router classification", () => {
  function portfolioRoute(text: string, entities: Record<string, unknown>) {
    return route(
      { ...BASE_INPUT, text },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities,
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio request",
        }),
      ),
    );
  }

  it("scopes a crypto-only portfolio request to crypto", async () => {
    const result = await portfolioRoute("Put $8k into a portfolio of SOL, ADA and DOT", {
      symbols: ["SOL", "ADA", "DOT"],
      budget: 8000,
      assetScope: "crypto_only",
    });

    expect(result.entities.assetScope).toBe("crypto_only");
  });

  it("scopes a mixed stock and crypto portfolio request to stocks and crypto", async () => {
    const result = await portfolioRoute("Build a $20k portfolio from NVDA, COST and SOL", {
      symbols: ["NVDA", "COST", "SOL"],
      budget: 20000,
      assetScope: "stocks_and_crypto",
    });

    expect(result.entities.assetScope).toBe("stocks_and_crypto");
  });

  it("keeps the router's ETFs-plus-crypto scope (#375)", async () => {
    const result = await portfolioRoute("Build me a $10k portfolio of ETFs and crypto", {
      symbols: [],
      budget: 10000,
      assetScope: "etfs_and_crypto",
    });

    expect(result.entities.assetScope).toBe("etfs_and_crypto");
  });

  it.each(["Build me a $10k portfolio of ETFs and crypto", "Put $5k into crypto + ETFs"])(
    "fills an ETFs-plus-crypto scope when the router names none: %s (#375)",
    async (text) => {
      const result = await portfolioRoute(text, { symbols: [], budget: 10000 });

      expect(result.entities.assetScope).toBe("etfs_and_crypto");
    },
  );

  it("scopes a stock-only portfolio request to stocks", async () => {
    const result = await portfolioRoute("Build a $15k portfolio of MSFT, JNJ and KO", {
      symbols: ["MSFT", "JNJ", "KO"],
      budget: 15000,
      assetScope: "stocks_only",
    });

    expect(result.entities.assetScope).toBe("stocks_only");
  });

  it("drops a scope outside the known vocabulary so the default applies", async () => {
    const result = await portfolioRoute("Build me a $10k portfolio", {
      symbols: [],
      budget: 10000,
      assetScope: "diversified_mix",
    });

    expect(result.entities.assetScope).toBeUndefined();
  });

  it.each([
    ["Build me a $10k crypto-only portfolio, no ETFs", "crypto_only"],
    ["Build a $10k portfolio of stocks only, no crypto", "stocks_only"],
    ["Build a $10k portfolio of ETFs but no crypto", "etf_focused"],
    ["Build a $10k portfolio, no individual stocks, just ETFs", "etf_focused"],
    ["Build a $10k portfolio with three stock ETFs", "etf_focused"],
    ["Build a $10k portfolio of three stock index funds", "fund_focused"],
    ["Build me an 80/20 stocks and bonds portfolio for $50k", "etf_focused"],
    ["Build me a $50k 60/40 stock and bond portfolio", "etf_focused"],
    ["Build a $10k portfolio of five stocks and two ETFs", "stocks_and_etfs"],
    ["Build a $10k portfolio of two bond ETFs and some cash", "etf_focused"],
    ["Build a $10k portfolio of five crypto stocks", "stocks_only"],
    ["Build a $10k portfolio of four dividend stock ETFs", "etf_focused"],
  ])("keeps the router scope, which reads the whole sentence: %s", async (text, scope) => {
    const result = await portfolioRoute(text, { symbols: [], budget: 10000, assetScope: scope });

    expect(result.entities.assetScope).toBe(scope);
  });

  it("carries the stock/bond split the router reads for the portfolio being built (#374)", async () => {
    const result = await portfolioRoute("Build me a $50k 60/40 stock and bond portfolio", {
      symbols: [],
      budget: 50000,
      assetScope: "stocks_and_etfs",
      stockBondSplit: { stocks: 60, bonds: 40, describes: "requested_portfolio" },
    });

    expect(result.entities.stockBondSplit).toEqual({ stocks: 60, bonds: 40 });
  });

  it.each([
    "My 401k is 70/30 stocks and bonds, build me a $20k taxable portfolio",
    "Build me a $20k portfolio with no more than 10% in any stock, 90% bonds",
  ])(
    "takes no split from the text when the router reads none for the portfolio being built: %s (#374)",
    async (text) => {
      const result = await portfolioRoute(text, { symbols: [], budget: 20000 });

      expect(result.entities.stockBondSplit).toBeUndefined();
    },
  );

  it("drops a split the router says describes holdings the user already has (#374)", async () => {
    const result = await portfolioRoute(
      "My 401k is 70/30 stocks and bonds, build me a $20k taxable portfolio",
      {
        symbols: [],
        budget: 20000,
        stockBondSplit: { stocks: 70, bonds: 30, describes: "existing_holdings" },
      },
    );

    expect(result.entities.stockBondSplit).toBeUndefined();
  });

  it.each([
    [{ stocks: 70, bonds: 20, describes: "requested_portfolio" }],
    [{ stocks: -10, bonds: 110, describes: "requested_portfolio" }],
    [{ stocks: "60", bonds: "40", describes: "requested_portfolio" }],
    [{ stocks: 60, describes: "requested_portfolio" }],
    [{ stocks: 60, bonds: 40 }],
    ["60/40"],
  ])("drops a router split that is not two shares summing to 100%%: %j (#374)", async (split) => {
    const result = await portfolioRoute("Build me a $50k 60/40 stock and bond portfolio", {
      symbols: [],
      budget: 50000,
      stockBondSplit: split,
    });

    expect(result.entities.stockBondSplit).toBeUndefined();
  });

  it.each([
    ["Build a $30k 60/40 portfolio of three stock ETFs and two bond ETFs", 5],
    ["Build me a $50k 60/40 stock and bond portfolio of a dozen funds", 12],
  ])(
    "keeps the router's count on a split request that states it in words: %s (#374)",
    async (text, routerCount) => {
      const result = await portfolioRoute(text, {
        symbols: [],
        budget: 30000,
        positionCount: routerCount,
        stockBondSplit: { stocks: 60, bonds: 40, describes: "requested_portfolio" },
      });

      expect(result.entities.positionCount).toBe(routerCount);
    },
  );

  it("keeps a count the router carries from an earlier turn into a split request (#374)", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Make it 60/40 stocks and bonds",
        priorTurns: [{ role: "user", text: "Build me a $50k portfolio of 5 ETFs" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: {
            symbols: [],
            budget: 50000,
            positionCount: 5,
            stockBondSplit: { stocks: 60, bonds: 40, describes: "requested_portfolio" },
          },
          slots: {
            position_count: { value: 5, source: "prior_context", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio follow-up",
        }),
      ),
    );

    expect(result.entities.positionCount).toBe(5);
  });

  it("keeps a count of two the router carries from an earlier turn (#374)", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Make it 60/40 stocks and bonds",
        priorTurns: [{ role: "user", text: "Build me a $50k portfolio of a pair of ETFs" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: {
            symbols: [],
            budget: 50000,
            positionCount: 2,
            stockBondSplit: { stocks: 60, bonds: 40, describes: "requested_portfolio" },
          },
          slots: {
            position_count: { value: 2, source: "prior_context", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio follow-up",
        }),
      ),
    );

    expect(result.entities.positionCount).toBe(2);
  });

  it.each([
    ["Build me a $50k 60/40 stock and bond portfolio", [], 2],
    ["Build me an 80/20 stocks and bonds portfolio for $30k", [], 2],
  ])(
    "drops a position count the request never states: %s (#374)",
    async (text, symbols, routerCount) => {
      const result = await portfolioRoute(text, {
        symbols,
        budget: 50000,
        positionCount: routerCount,
      });

      expect(result.entities.positionCount).toBeUndefined();
    },
  );

  it.each([
    ["Build a $10k portfolio with three stock ETFs", [], 3],
    ["Build a $100k portfolio, 8 positions, max 15% per position", [], 8],
    ["Put $15k into JNJ, KO and PG", ["JNJ", "KO", "PG"], 3],
  ])("keeps a position count the request states: %s", async (text, symbols, routerCount) => {
    const result = await portfolioRoute(text, {
      symbols,
      budget: 10000,
      positionCount: routerCount,
    });

    expect(result.entities.positionCount).toBe(routerCount);
  });

  it.each([
    ["Build me a $30k portfolio with three ETFs and two bonds", 5],
    ["Build me a 5-stock portfolio of three ETFs and two bonds", 5],
    ["Build me a $50k portfolio of a dozen stocks", 12],
    ["Build me a $50k portfolio of twenty stocks", 20],
  ])(
    "keeps the router's count for a request that names no stock/bond split: %s (#374)",
    async (text, routerCount) => {
      const result = await portfolioRoute(text, {
        symbols: [],
        budget: 30000,
        positionCount: routerCount,
      });

      expect(result.entities.positionCount).toBe(routerCount);
    },
  );

  it("keeps a position count the router carries from an earlier turn (#374)", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "Same thing but with $80k",
        priorTurns: [{ role: "user", text: "Build me a $50k portfolio of 5 stocks" }],
      },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: { symbols: [], budget: 80000, positionCount: 5 },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio follow-up",
        }),
      ),
    );

    expect(result.entities.positionCount).toBe(5);
  });

  it("drops a count the router read from a stock and bond class pair with no split (#374)", async () => {
    const result = await portfolioRoute("Build me a $40k stock and bond portfolio", {
      symbols: [],
      budget: 40000,
      positionCount: 2,
    });

    expect(result.entities.positionCount).toBeUndefined();
  });

  it.each([
    ["Build a $10k portfolio of stocks + ETFs", "stocks_and_etfs"],
    ["Build me a $10k portfolio of ETFs for retirement", "etf_focused"],
    ["Give me a $10k portfolio of individual stocks", "stocks_only"],
    ["Put $10k in index funds for retirement", "fund_focused"],
  ])(
    "fills the scope from the asset class the user named when the router names none: %s",
    async (text, scope) => {
      const result = await portfolioRoute(text, { symbols: [], budget: 10000 });

      expect(result.entities.assetScope).toBe(scope);
    },
  );

  it.each([
    ["Build me a $10k crypto-only portfolio, no ETFs", "crypto_only"],
    ["Build a $10k portfolio of ETFs but no crypto", "etf_focused"],
    ["Give me a $10k portfolio of individual stocks", "stocks_only"],
    ["Put $10k in index funds for retirement", "fund_focused"],
  ])(
    "does not save the asset scope of a one-off request as a preference: %s (#374)",
    async (text, scope) => {
      const result = await route(
        { ...BASE_INPUT, text },
        fixedClient(
          JSON.stringify({
            routeKind: "workflow_dispatch",
            workflow: "portfolio_builder",
            entities: { symbols: [], budget: 10000, assetScope: scope },
            slots: {},
            preference_updates: [
              { key: "asset_scope", value: scope, confidence: "high", source: "inferred" },
            ],
            missing_required: [],
            reasoning: "one-off scoped portfolio",
          }),
        ),
      );

      expect(result.entities.assetScope).toBe(scope);
      expect(result.preference_updates).toEqual([]);
    },
  );

  it.each([
    ["I prefer ETFs", "etf_focused"],
    ["I like ETFs", "etf_focused"],
    ["I only want ETFs", "etf_focused"],
    ["I mostly invest in index funds", "fund_focused"],
    ["I only want crypto in my portfolios", "crypto_only"],
    ["I prefer individual stocks over funds", "stocks_only"],
  ])("saves an asset scope preference the user states: %s", async (text, scope) => {
    const update = { key: "asset_scope", value: scope, confidence: "high", source: "inferred" };
    const result = await route(
      { ...BASE_INPUT, text },
      fixedClient(
        JSON.stringify({
          routeKind: "pass_through",
          entities: { symbols: [], assetScope: scope, assetScopeAppliesTo: "future_requests" },
          slots: {},
          preference_updates: [update],
          missing_required: [],
          reasoning: "stated asset scope preference",
        }),
      ),
    );

    expect(result.preference_updates).toEqual([update]);
  });
});

describe("router JSON parsing boundary (#374 verifier)", () => {
  const ENTITIES_WITH_UNDEFINED = `{
  "routeKind": "workflow_dispatch",
  "workflow": "portfolio_builder",
  "entities": {
    "symbols": [],
    "budget": 10000,
    "timeHorizon": undefined,
    "stockBondSplit": { "stocks": 60, "bonds": 40, "describes": "requested_portfolio" },
    "riskProfile": undefined
  },
  "slots": { "budget": { "value": 10000, "source": "user", "confidence": "high" } },
  "preference_updates": [],
  "missing_required": [],
  "tool_bundles": ["core_market"],
  "diagnostics": undefined,
  "reasoning": "timeHorizon: undefined in the text stays as written"
}`;

  it("reads a bare undefined value as an absent field instead of failing the parse", () => {
    const out = validateRouterOutput(ENTITIES_WITH_UNDEFINED);

    expect(out.workflow).toBe("portfolio_builder");
    expect(out.entities.budget).toBe(10000);
    expect(out.entities.timeHorizon).toBeUndefined();
    expect(out.entities.riskProfile).toBeUndefined();
    expect(out.entities.stockBondSplit).toEqual({ stocks: 60, bonds: 40 });
    expect(out.tool_bundles).toEqual(["core_market"]);
    expect(out.reasoning).toBe("timeHorizon: undefined in the text stays as written");
  });

  it("routes the turn instead of falling back when the model writes undefined", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "Build me a $10k 60/40 stock and bond portfolio" },
      fixedClient(ENTITIES_WITH_UNDEFINED),
    );

    expect(result.routeKind).toBe("workflow_dispatch");
    expect(result.workflow).toBe("portfolio_builder");
  });

  it("still rejects text that is not JSON for other reasons", () => {
    expect(() => validateRouterOutput('{"routeKind": agent_task}')).toThrow(/not valid JSON/);
  });

  it("tells the router to omit optional fields it has no value for", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toMatch(/omit[^\n]*optional field/i);
    expect(prompt).toMatch(/never write undefined/i);
  });
});

describe("lasting asset-scope and horizon preferences from the router (#374 verifier)", () => {
  function preferenceRoute(text: string, entities: Record<string, unknown>, updates: unknown[]) {
    return route(
      { ...BASE_INPUT, text },
      fixedClient(
        JSON.stringify({
          routeKind: "agent_task",
          entities: { symbols: [], ...entities },
          slots: {},
          preference_updates: updates,
          missing_required: [],
          reasoning: "preference turn",
        }),
      ),
    );
  }
  const scopeUpdate = (value: string) => ({
    key: "asset_scope",
    value,
    confidence: "high",
    source: "inferred",
  });

  it.each([
    "from now on only ETFs",
    "From now on, only use ETFs when you build my portfolios",
    "Going forward I want ETF-only portfolios",
  ])("saves an asset scope the router marks as lasting: %s", async (text) => {
    const result = await preferenceRoute(
      text,
      { assetScope: "etf_focused", assetScopeAppliesTo: "future_requests" },
      [scopeUpdate("etf_focused")],
    );

    expect(result.preference_updates).toEqual([scopeUpdate("etf_focused")]);
  });

  it.each([
    "from now on only ETFs",
    'My friend said "from now on only buy crypto" — is that good advice?',
  ])(
    "saves no scope the router emitted no update for, even when it marks it lasting: %s",
    async (text) => {
      const result = await preferenceRoute(
        text,
        { assetScope: "crypto_only", assetScopeAppliesTo: "future_requests" },
        [],
      );

      expect(result.preference_updates).toEqual([]);
    },
  );

  it("saves no horizon the router emitted no update for, even when it marks it lasting", async () => {
    const result = await preferenceRoute(
      "Going forward, assume I invest for ten years",
      { timeHorizon: "10y", timeHorizonAppliesTo: "future_requests" },
      [],
    );

    expect(result.preference_updates).toEqual([]);
  });

  it.each([
    "I like this, but make it crypto-only",
    "I love crypto. Build me a $5k crypto-only portfolio",
    "I prefer a crypto-only portfolio for this one",
  ])("does not save a scope the router marks as this request only: %s", async (text) => {
    const result = await preferenceRoute(
      text,
      { assetScope: "crypto_only", assetScopeAppliesTo: "this_request" },
      [scopeUpdate("crypto_only")],
    );

    expect(result.entities.assetScope).toBe("crypto_only");
    expect(result.preference_updates).toEqual([]);
  });

  it("does not save an asset scope update when the router does not say it is lasting", async () => {
    const result = await preferenceRoute("I prefer ETFs", { assetScope: "etf_focused" }, [
      scopeUpdate("etf_focused"),
    ]);

    expect(result.preference_updates).toEqual([]);
  });

  it.each([
    ["future_requests", "10y"],
    ["this_request", "6mo"],
    ["this_request", "6 months"],
  ])(
    "keeps a horizon update that differs from this request's horizon (marked %s, entity %s)",
    async (appliesTo, entityHorizon) => {
      const update = { key: "time_horizon", value: "10y", confidence: "high", source: "inferred" };
      const result = await preferenceRoute(
        "From now on my horizon is 10 years, but this one is for 6 months",
        { timeHorizon: entityHorizon, timeHorizonAppliesTo: appliesTo },
        [update],
      );

      expect(result.entities.timeHorizon).not.toBe("10y");
      expect(result.preference_updates).toEqual([update]);
    },
  );

  it("drops an unmarked horizon update when this request states no horizon", async () => {
    const update = { key: "time_horizon", value: "10y", confidence: "high", source: "inferred" };
    const result = await preferenceRoute("What horizon do you have saved for me?", {}, [update]);

    expect(result.preference_updates).toEqual([]);
  });

  it("does not keep a this-request horizon update written in other units", async () => {
    const update = {
      key: "time_horizon",
      value: "3 years",
      confidence: "high",
      source: "inferred",
    };
    const result = await preferenceRoute(
      "Build me a $10k portfolio for a 3 year horizon",
      { timeHorizon: "3y", timeHorizonAppliesTo: "this_request" },
      [update],
    );

    expect(result.preference_updates).toEqual([]);
  });

  it("saves a time horizon the router marks as lasting", async () => {
    const update = { key: "time_horizon", value: "10y", confidence: "high", source: "inferred" };
    const result = await preferenceRoute(
      "Going forward, assume I invest for ten years",
      { timeHorizon: "10y", timeHorizonAppliesTo: "future_requests" },
      [update],
    );

    expect(result.preference_updates).toEqual([update]);
  });

  it("does not save a time horizon the router marks as this request only", async () => {
    const update = { key: "time_horizon", value: "6mo", confidence: "high", source: "inferred" };
    const result = await preferenceRoute(
      "I usually hold for years, but price this trade for six months",
      { timeHorizon: "6mo", timeHorizonAppliesTo: "this_request" },
      [update],
    );

    expect(result.preference_updates).toEqual([]);
  });

  it("asks the router whether a scope or horizon is a lasting preference", () => {
    const prompt = buildRouterPrompt(BASE_INPUT);
    expect(prompt).toContain('assetScopeAppliesTo?: "this_request" | "future_requests"');
    expect(prompt).toContain('timeHorizonAppliesTo?: "this_request" | "future_requests"');
    expect(prompt).toMatch(/asset_scope only when assetScopeAppliesTo is "future_requests"/);
    expect(prompt).toMatch(/time_horizon only when timeHorizonAppliesTo is "future_requests"/);
  });
});

describe("router split grounding in the user's words (#374 verifier)", () => {
  function splitRoute(
    text: string,
    split: { stocks: number; bonds: number },
    priorTurns: RouterInputContext["priorTurns"] = [],
  ) {
    return route(
      { ...BASE_INPUT, text, priorTurns },
      fixedClient(
        JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "portfolio_builder",
          entities: {
            symbols: [],
            budget: 40000,
            stockBondSplit: { ...split, describes: "requested_portfolio" },
          },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "portfolio request",
        }),
      ),
    );
  }

  it.each([
    ["Build me a $40k stock and bond portfolio with a dozen funds", { stocks: 50, bonds: 50 }],
    ["Build me a $40k stock and bond portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k 70/30 stock and bond portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k portfolio, 60% stocks", { stocks: 60, bonds: 40 }],
    [
      "Build a $10k stock and bond portfolio, and also explain a 60/40 put spread",
      { stocks: 60, bonds: 40 },
    ],
    ["Build me a $40k 40/60 stocks/bonds portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k portfolio, 40% stocks and 60% bonds", { stocks: 60, bonds: 40 }],
    ["Build me a $40k 60/40 portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k stock/bond portfolio, 70/30", { stocks: 60, bonds: 40 }],
    ["Build me a $40k 60/40 stocks/equities portfolio", { stocks: 60, bonds: 40 }],
    [
      "Build me a $40k portfolio with no more than 10% in any stock, 90% bonds",
      { stocks: 10, bonds: 90 },
    ],
  ])("drops a split whose numbers the user did not state: %s", async (text, split) => {
    const result = await splitRoute(text, split);

    expect(result.entities.stockBondSplit).toBeUndefined();
    expect(result.diagnostics.map((d) => d.code)).toContain("stock_bond_split_not_stated");
  });

  it.each([
    ["Build me a $40k 60/40 stock and bond portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k bond/stock portfolio, 40/60", { stocks: 60, bonds: 40 }],
    ["Build me a $40k 60-40 stocks and bonds portfolio", { stocks: 60, bonds: 40 }],
    ["I want a $40k portfolio, 70% stocks and 30% bonds", { stocks: 70, bonds: 30 }],
    ["$40k: 75 percent equities, 25 percent fixed income", { stocks: 75, bonds: 25 }],
    ["Build me a $40k sixty/forty stock and bond portfolio", { stocks: 60, bonds: 40 }],
    ["Build me a $40k portfolio, half stocks and half bonds", { stocks: 50, bonds: 50 }],
    ["Build me a $40k 40/60 stocks/bonds portfolio", { stocks: 40, bonds: 60 }],
    [
      "Build me a $40k portfolio, eighty-five percent stocks and fifteen percent bonds",
      { stocks: 85, bonds: 15 },
    ],
    ["Build me a $40k 60/40 portfolio of stocks and bonds", { stocks: 60, bonds: 40 }],
    ["Build me a $40k portfolio split evenly between stocks and bonds", { stocks: 50, bonds: 50 }],
  ])("keeps a split the user stated: %s", async (text, split) => {
    const result = await splitRoute(text, split);

    expect(result.entities.stockBondSplit).toEqual(split);
  });

  it("keeps a split stated in an earlier user turn about the same portfolio", async () => {
    const result = await splitRoute(
      "Same thing but with three stock ETFs and two bond ETFs",
      { stocks: 60, bonds: 40 },
      [
        { role: "user", text: "Build me a $40k 60/40 stock and bond portfolio" },
        { role: "assistant", text: "Here is the portfolio." },
      ],
    );

    expect(result.entities.stockBondSplit).toEqual({ stocks: 60, bonds: 40 });
  });

  it("grounds a split in this turn's words when there is no conversation context", () => {
    const output = validateRouterOutput(
      JSON.stringify({
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: {
          symbols: [],
          stockBondSplit: { stocks: 60, bonds: 40, describes: "requested_portfolio" },
        },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "portfolio request",
      }),
    );

    expect(
      postProcessRouterOutput("Build a 60/40 stock and bond portfolio", output).entities
        .stockBondSplit,
    ).toEqual({ stocks: 60, bonds: 40 });
  });

  it("does not ground a split in numbers only the assistant wrote", async () => {
    const result = await splitRoute(
      "Same thing but with a dozen funds",
      { stocks: 60, bonds: 40 },
      [
        { role: "user", text: "Build me a $40k stock and bond portfolio" },
        { role: "assistant", text: "This draft is roughly 60/40 stocks and bonds." },
      ],
    );

    expect(result.entities.stockBondSplit).toBeUndefined();
  });
});
