import { describe, expect, it } from "vitest";
import type { PromptContextOptions } from "../../../src/prompts/context-builder.js";
import { PromptContextBuilder } from "../../../src/prompts/context-builder.js";
import { turnContext } from "../../support/routing.js";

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
      resolvedTurnContext: turnContext(["VOO", "SCHD"], {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        toolBundles: ["core_market", "macro", "sentiment"],
        activeToolNames: ["get_stock_quote", "search_ticker"],
      }),
    },
  },
  {
    name: "clarification",
    options: {
      resolvedTurnContext: turnContext(["AAPL"], {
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
      resolvedTurnContext: turnContext([], {
        routeKind: "pass_through",
        workflow: undefined,
      }),
    },
  },
  {
    name: "no-tool",
    options: {
      resolvedTurnContext: turnContext([], {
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
