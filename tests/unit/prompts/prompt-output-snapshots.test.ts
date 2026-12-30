import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PromptContextBuilder } from "../../../src/prompts/context-builder.js";
import {
  buildAssumptionsBlockFromRouter,
  buildCompareAssetsPrompt,
  buildDisclosureBlock,
  buildOptionsScreenerPrompt,
  buildPortfolioPrompt,
} from "../../../src/prompts/workflow-prompts.js";
import type { PlanningEnvelope } from "../../../src/routing/planning.js";
import {
  compareResolution,
  optionsResolution,
  portfolioResolution,
  turnContext,
} from "../../support/routing.js";

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-13T12:00:00Z"));
});

afterAll(() => {
  vi.useRealTimers();
});

const ASSET_COMPARE_PLANNING: PlanningEnvelope = {
  version: "planning-v1",
  taskFamily: "asset_compare",
  commitmentMode: "framework",
  policyCardId: "asset_compare",
  evidencePlanId: "placeholder_general_fallback",
  answerContractId: "general_fallback",
  structuredCheckIds: ["required_evidence_present"],
  capabilityGapIds: ["etf_holdings_overlap"],
  behaviorMode: "replacement_active",
  workspacePlaceholderIds: [],
  artifactPlaceholderIds: [],
  diagnostics: [],
};

describe("prompt output snapshots", () => {
  it("pins workflow prompt builders with representative inputs", () => {
    expect({
      disclosure: buildDisclosureBlock(
        { symbols: "VOO, QQQ", timeHorizon: "12mo", metrics: "overlap" },
        { symbols: "user", timeHorizon: "default", metrics: "user" },
        ["provider-backed holdings overlap required"],
      ),
      assumptionsFromRouter: buildAssumptionsBlockFromRouter({
        budget: { value: 10_000, source: "user" },
        riskProfile: { value: "balanced", source: "default" },
      }),
      portfolioEtf: buildPortfolioPrompt(portfolioResolution()),
      portfolioStocks: buildPortfolioPrompt(
        portfolioResolution({ assetScope: "large_cap_equities" }, { assetScope: "user" }),
      ),
      optionsBalanced: buildOptionsScreenerPrompt(optionsResolution()),
      optionsCoveredCall: buildOptionsScreenerPrompt(
        optionsResolution(
          {
            symbol: "NVDA",
            optionStrategy: "covered_call",
            costBasis: 95,
            shareQuantity: 100,
            catalystSymbols: ["AMD"],
            maxPremium: 500,
          },
          {
            symbol: "user",
            optionStrategy: "user",
            costBasis: "user",
            shareQuantity: "user",
            catalystSymbols: "user",
            maxPremium: "user",
          },
        ),
      ),
      compareBasic: buildCompareAssetsPrompt(compareResolution({ symbols: ["VOO", "QQQ"] })),
      compareOverlap: buildCompareAssetsPrompt(
        compareResolution(
          { symbols: ["VOO", "QQQ", "SCHD"], metrics: ["overlap"], timeHorizon: "5y" },
          { metrics: "user", timeHorizon: "user" },
        ),
      ),
    }).toMatchSnapshot();
  });

  it("pins representative context-builder assemblies", () => {
    const contexts = {
      workflowDispatch: new PromptContextBuilder()
        .populateFromOptions({
          resolvedTurnContext: turnContext(["VOO", "SCHD"], {
            routeKind: "workflow_dispatch",
            workflow: "compare_assets",
            entities: { symbols: ["VOO", "SCHD"], compareMetrics: ["overlap"] },
            toolBundles: ["core_market", "macro", "sentiment"],
            activeToolNames: ["get_stock_quote", "compare_companies", "analyze_correlation"],
            planning: ASSET_COMPARE_PLANNING,
          }),
          memoryContext: "risk_profile: balanced",
        })
        .build(),
      clarification: new PromptContextBuilder()
        .populateFromOptions({
          resolvedTurnContext: turnContext(["AAPL"], {
            routeKind: "clarification",
            missingRequired: ["symbol"],
            toolBundles: ["clarification"],
            activeToolNames: ["ask_user"],
          }),
        })
        .build(),
      passThrough: new PromptContextBuilder()
        .populateFromOptions({
          resolvedTurnContext: turnContext([], {
            routeKind: "pass_through",
            workflow: undefined,
          }),
        })
        .build(),
    };

    // One assembly is pinned in full. In the others, a section identical to one
    // of its sections is reduced to its first line.
    const sections = (prompt: string) => prompt.split(/\n\n(?=## )/);
    const full = new Set(sections(contexts.workflowDispatch));
    const differences = (prompt: string) =>
      sections(prompt).map((section) => (full.has(section) ? section.split("\n")[0] : section));

    expect({
      workflowDispatch: contexts.workflowDispatch,
      clarification: differences(contexts.clarification),
      passThrough: differences(contexts.passThrough),
    }).toMatchSnapshot();
  });
});
