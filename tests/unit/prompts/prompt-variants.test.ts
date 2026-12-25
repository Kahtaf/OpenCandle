import { describe, expect, it } from "vitest";
import type { PromptContextOptions } from "../../../src/prompts/context-builder.js";
import { PromptContextBuilder } from "../../../src/prompts/context-builder.js";
import type { ResolvedTurnContext } from "../../../src/routing/turn-context.js";

function context(overrides: Partial<ResolvedTurnContext>): ResolvedTurnContext {
  return {
    priorTurns: [],
    routeKind: "agent_task",
    workflow: "general_finance_qa",
    entities: { symbols: ["AAPL"] },
    slots: {},
    missingRequired: [],
    toolBundles: ["core_market"],
    activeToolNames: ["get_stock_quote", "search_ticker"],
    memoryQueryPlan: {
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      categories: ["investor_profile", "workflow_history"],
      symbols: ["AAPL"],
      slotKeys: [],
    },
    memoryProvenance: [],
    promptPlaybook: "agent_task",
    diagnostics: [],
    ...overrides,
  };
}

const promptVariants: Array<{ name: string; options: PromptContextOptions }> = [
  { name: "standard", options: {} },
  {
    name: "fallback",
    options: {
      fallbackContext: {
        assumptionsBlock: "Assumptions Context:\n  symbol: AAPL (user)",
        missingRequired: [],
        extraContext: "Router-extracted symbols: AAPL. Route kind: agent_task.",
      },
    },
  },
  {
    name: "workflow dispatch",
    options: {
      resolvedTurnContext: context({
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["VOO", "SCHD"] },
        toolBundles: ["core_market", "macro", "sentiment"],
      }),
    },
  },
  {
    name: "clarification",
    options: {
      resolvedTurnContext: context({
        routeKind: "clarification",
        missingRequired: ["symbol"],
        toolBundles: ["clarification"],
        activeToolNames: ["ask_user"],
      }),
    },
  },
  {
    name: "pass-through",
    options: {
      resolvedTurnContext: context({
        routeKind: "pass_through",
        workflow: undefined,
        entities: { symbols: [] },
        toolBundles: [],
        activeToolNames: [],
      }),
    },
  },
  {
    name: "no-tool",
    options: {
      resolvedTurnContext: context({
        entities: { symbols: [] },
        toolBundles: [],
        activeToolNames: [],
        diagnostics: [{ code: "conceptual_education_no_tools", message: "no tools needed" }],
      }),
    },
  },
];

describe("production prompt variants", () => {
  it("does not truncate active non-memory sections", () => {
    for (const { name, options } of promptVariants) {
      const prompt = new PromptContextBuilder().populateFromOptions(options).build();

      expect(prompt, `${name} active sections should not truncate`).not.toContain("[...truncated]");
    }
  });
});
