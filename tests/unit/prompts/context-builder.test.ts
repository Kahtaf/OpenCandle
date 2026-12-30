import { describe, expect, it } from "vitest";
import {
  buildAgentTaskPlaybook,
  buildRoutePlaybook,
  PromptContextBuilder,
} from "../../../src/prompts/context-builder.js";
import { truncateTobudget } from "../../../src/prompts/sections.js";
import { buildPlanningEnvelope } from "../../../src/routing/planning.js";
import type { RouterOutput } from "../../../src/routing/router-types.js";
import type { ResolvedTurnContext } from "../../../src/routing/turn-context.js";
import { planningEnvelope, turnContext } from "../../support/routing.js";

describe("truncateTobudget", () => {
  it("returns content unchanged when within budget", () => {
    expect(truncateTobudget("short", 100)).toBe("short");
  });

  it("truncates and adds marker when over budget", () => {
    const long = "a".repeat(200);
    const result = truncateTobudget(long, 50);
    expect(result.length).toBeLessThanOrEqual(50);
    expect(result).toContain("[...truncated]");
  });

  it("tries to cut at line boundary", () => {
    const content = "line1\nline2\nline3\nline4\nline5";
    const result = truncateTobudget(content, 25);
    expect(result).toContain("[...truncated]");
    // Should cut at a newline, not mid-word
    expect(result).not.toMatch(/\bline\d[^\n]/);
  });
});

function promptFor(resolvedTurnContext: ResolvedTurnContext): string {
  const builder = new PromptContextBuilder();
  builder.populateFromOptions({ resolvedTurnContext });
  return builder.build();
}

describe("PromptContextBuilder", () => {
  it("always carries the provider-tag data-gap guidance", () => {
    // Tools emit [OPENCANDLE_*] tags on every route, so the handling rules
    // must reach the model on every turn, not only workflow-dispatch ones.
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({});
    const prompt = builder.build();

    expect(prompt).toContain("## Data Gaps and Skipped Sources");
    expect(prompt).toContain("[OPENCANDLE_SOFT_DEGRADED ...]");
    expect(prompt).toContain("**Data gaps**");
    expect(prompt).toContain("(silenced)");
    expect(prompt).toContain("Never echo a raw bracket tag to the user.");
  });

  it("assembles sections in defined order", () => {
    const builder = new PromptContextBuilder();
    builder.setSection("output-format", "Format here");
    builder.setSection("base-role", "Role here");

    const result = builder.build();
    const roleIndex = result.indexOf("Role here");
    const formatIndex = result.indexOf("Format here");
    expect(roleIndex).toBeLessThan(formatIndex);
  });

  it("skips empty sections", () => {
    const builder = new PromptContextBuilder();
    builder.setSection("base-role", "Role here");
    // memory-context is left empty

    const result = builder.build();
    expect(result).toContain("Role here");
    expect(result).not.toContain("memory-context");
  });

  it("truncates a section that exceeds its budget", () => {
    const builder = new PromptContextBuilder({ "base-role": 50 });
    builder.setSection("base-role", "x".repeat(200));

    const prompt = builder.build();

    expect(prompt).toContain("[...truncated]");
    expect(prompt).toHaveLength(50);
  });

  it("populateFromOptions sets all standard sections", () => {
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({
      memoryContext: "risk_profile: aggressive",
    });

    const result = builder.build();
    expect(result).toContain("OpenCandle");
    expect(result).toContain("Available Tools");
    expect(result).toContain("risk_profile: aggressive");
    // Output format section still assembles (analyst stance replaces the old
    // Disclaimer block).
    expect(result).toContain("Analytical Framework");
  });

  it("includes add-on tools in tool catalog", () => {
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({
      addonToolDescriptions: ["my_custom_tool: Does something cool"],
    });

    const result = builder.build();
    expect(result).toContain("Add-on Tools");
    expect(result).toContain("my_custom_tool");
  });

  it("hides finance tool catalog when resolved route has no active tools", () => {
    const result = promptFor(
      turnContext([], {
        diagnostics: [{ code: "conceptual_education_no_tools", message: "no tools needed" }],
      }),
    );
    expect(result).toContain("No finance tools are needed for this turn");
    expect(result).not.toContain("compare_companies");
    expect(result).not.toContain("compute_dcf");
  });

  it("injects a replacement-active policy card without migrated legacy global clauses", () => {
    const result = promptFor(
      turnContext(["ARMH"], {
        toolBundles: ["core_market"],
        activeToolNames: ["search_ticker"],
        planning: planningEnvelope("ticker_disambiguation", {
          commitmentMode: "framework",
          evidencePlanId: "ticker_disambiguation",
          structuredCheckIds: ["required_evidence_present"],
          capabilityGapIds: ["earnings_event_risk"],
        }),
      }),
    );
    expect(result).toContain("Ticker Disambiguation Policy");
    expect(result).toContain("distinguish the current primary ticker from a legacy ticker");
    expect(result).toContain("risk-first trim/hedge/hold framework that stays conditional");
    expect(result).not.toContain("Sentiment Snapshot Policy");
    expect(result).not.toContain("Asset Compare Policy");
  });

  it("uses the options strategy policy without deleting workflow dispatch context", () => {
    const result = promptFor(
      turnContext(["SPY"], {
        routeKind: "workflow_dispatch",
        workflow: "options_screener",
        toolBundles: ["core_market", "options", "sentiment"],
        activeToolNames: ["get_stock_quote", "get_option_chain"],
        planning: planningEnvelope("options_strategy", {
          structuredCheckIds: ["required_evidence_present", "freshness_disclosed"],
        }),
      }),
    );
    expect(result).toContain("Workflow Dispatch Context");
    expect(result).toContain("Options Strategy Policy");
    expect(result).toContain("option-chain underlying");
    expect(result).toContain("protective put");
    expect(result).toContain("owned underlying");
    expect(result).toContain("premium received");
  });

  it("injects the options strategy card when a held-share protection prompt falls back to general finance QA", () => {
    const userInput =
      "I own 450 shares of AAPL and want downside protection through the next month. " +
      "How many puts should I consider and what tradeoffs matter?";
    const fallbackOutput: RouterOutput = {
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      entities: { symbols: ["AAPL"] },
      slots: {},
      preference_updates: [],
      missing_required: [],
      tool_bundles: [],
      diagnostics: [
        {
          code: "router_validation_failed",
          message: "router validation failed persistently; emitted minimal fallback",
        },
      ],
      reasoning: "router validation failed; emitted minimal fallback",
    };
    const planning = buildPlanningEnvelope(
      { text: userInput, priorTurns: [], profileSnapshot: {}, recentWorkflowRuns: [] },
      fallbackOutput,
    );

    expect(planning.policyCardId).toBe("options_strategy");
    const renderedPrompt = promptFor(
      turnContext(["AAPL"], {
        toolBundles: ["core_market", "options"],
        activeToolNames: ["get_stock_quote", "get_option_chain"],
        planning,
      }),
    );
    expect(renderedPrompt).toContain("Options Strategy Policy");
    // The fallback path still injects the real floor contract for covered shares.
    expect(renderedPrompt).toContain("right to sell");
    expect(renderedPrompt).toContain("strike minus the premium");
    expect(renderedPrompt).toContain("remain fully exposed");
    // Mismatched coverage must not be collapsed into one per-owned-share floor.
    expect(renderedPrompt).toContain("do not quote a single numerical per-owned-share floor");
  });

  it("uses the stateful tracking policy without deleting agent-task context", () => {
    const result = promptFor(
      turnContext(["AAPL"], {
        workflow: "watchlist_or_tracking",
        toolBundles: ["core_market", "clarification"],
        activeToolNames: ["manage_watchlist"],
        planning: planningEnvelope("stateful_tracking_update", {
          commitmentMode: "update_state",
          structuredCheckIds: ["commitment_mode_respected"],
        }),
      }),
    );
    expect(result).toContain("Route kind: agent_task");
    expect(result).toContain("Tool bundles: core_market, clarification");
    expect(result).toContain("Stateful Tracking Update Policy");
    expect(result).toContain("manage_watchlist");
    expect(result).toContain("Confirm the persisted state update");
    expect(result).not.toContain("Portfolio Review Policy");
    expect(result).not.toContain("Single Asset Decision Policy");
  });

  it("uses the single-asset decision policy", () => {
    const result = promptFor(
      turnContext(["NVDA"], {
        workflow: "single_asset_analysis",
        toolBundles: ["core_market"],
        activeToolNames: ["get_stock_quote", "get_financials", "analyze_risk"],
        planning: planningEnvelope("single_asset_decision", {
          structuredCheckIds: [
            "required_evidence_present",
            "freshness_disclosed",
            "data_gap_disclosed",
          ],
        }),
      }),
    );
    expect(result).toContain("Single Asset Decision Policy");
    expect(result).toContain("quote or tool-output date");
    expect(result).toContain("market-closed");
    expect(result).toContain("If DCF, fundamentals");
    expect(result).toContain(
      "For single-security buy, sell, wait, avoid, trim, add, size, or entry prompts",
    );
    expect(result).toContain("state the quote or tool-output date");
  });

  it("uses the macro allocation policy", () => {
    const result = promptFor(
      turnContext([], {
        toolBundles: ["core_market", "macro", "sentiment"],
        activeToolNames: ["get_economic_data", "get_fear_greed"],
        planning: planningEnvelope("macro_allocation_review", {
          evidencePlanId: "market_status",
          structuredCheckIds: [
            "required_evidence_present",
            "freshness_disclosed",
            "data_gap_disclosed",
          ],
          capabilityGapIds: ["market_calendar", "forward_rate_probabilities"],
        }),
      }),
    );
    expect(result).toContain("Macro Allocation Review Policy");
    expect(result).not.toContain(
      "For prompts that ask to critically evaluate an existing portfolio or allocation",
    );
    expect(result).toContain("If web search returns no results");
    expect(result).toContain("Current macro evidence");
    expect(result).toContain("Sleeve-by-sleeve implications");
    expect(result).toContain("Watchlist and invalidation");
    expect(result).toContain(
      "For macro outlook, inflation, Fed, rates, recession, or balanced-portfolio prompts",
    );
    expect(result).toContain("Explain the mechanism from policy shift");
    expect(result).toContain(
      "Preserve the portfolio review shape when the user asks about allocation",
    );
  });

  it("uses the portfolio-review policy alongside agent-task context", () => {
    const result = promptFor(
      turnContext([], {
        toolBundles: ["core_market", "macro", "sentiment"],
        activeToolNames: ["get_economic_data", "analyze_risk"],
        planning: planningEnvelope("portfolio_review", {
          structuredCheckIds: [
            "required_evidence_present",
            "data_gap_disclosed",
            "commitment_mode_respected",
          ],
        }),
      }),
    );
    expect(result).toContain("Portfolio Review Policy");
    expect(result).toContain("Do not build a new portfolio");
    expect(result).toContain("rebalance");

    expect(result).toContain("Fallback Playbook");
    expect(result).toContain("existing allocation");
    expect(result).toContain("Structural allocation read");
  });

  it("uses the backtest policy alongside agent-task context", () => {
    const result = promptFor(
      turnContext(["SPY"], {
        workflow: "single_asset_analysis",
        toolBundles: ["core_market", "options", "sentiment", "sec", "clarification"],
        activeToolNames: ["backtest_strategy"],
        planning: planningEnvelope("backtest_review", {
          commitmentMode: "framework",
          structuredCheckIds: [
            "required_evidence_present",
            "data_gap_disclosed",
            "source_coverage_disclosed",
          ],
        }),
      }),
    );
    expect(result).toContain("Route kind: agent_task");
    expect(result).toContain("Backtest Review Policy");
    expect(result).toContain("buy-and-hold return");
    expect(result).toContain("Sharpe or Sortino");
    expect(result).toContain("Fallback Playbook");
    expect(result).toContain("strategy return");
    expect(result).toContain("costs and slippage");
  });

  it("keeps the fallback playbook generic so competitive fixes do not recreate a broad mega prompt", () => {
    const result = buildAgentTaskPlaybook({
      assumptionsBlock: "No assumptions.",
      missingRequired: [],
    });

    expect(result.length).toBeLessThanOrEqual(4_500);
    expect(result).toContain("Tool-first");
    expect(result).toContain("Label data gaps");
    expect(result).toContain("Do not add task-specific instructions here");
    expect(result).not.toContain("For brokerage, account");
    expect(result).not.toContain("For SEC filing");
    expect(result).not.toContain("For conceptual or educational finance prompts");
  });

  it("uses the current-event policy", () => {
    const result = promptFor(
      turnContext(["BA"], {
        toolBundles: ["core_market"],
        activeToolNames: ["get_stock_quote", "search_web"],
        planning: planningEnvelope("current_event_explanation", {
          commitmentMode: "framework",
          evidencePlanId: "market_status",
          structuredCheckIds: ["required_evidence_present", "freshness_disclosed"],
          capabilityGapIds: ["market_calendar"],
        }),
      }),
    );
    expect(result).toContain("Current Event Explanation Policy");
    expect(result).toContain("market-status evidence");
  });

  it("uses the concept explainer policy", () => {
    const result = promptFor(
      turnContext([], {
        diagnostics: [{ code: "conceptual_education_no_tools", message: "no tools needed" }],
        planning: planningEnvelope("concept_explainer", {
          commitmentMode: "framework",
          structuredCheckIds: ["commitment_mode_respected"],
        }),
      }),
    );
    expect(result).toContain("Concept Explainer Policy");
    expect(result).toContain("Bottom line");
    expect(result).toContain("Core mental model");
  });

  it("uses the sentiment policy without copying it into the fallback playbook", () => {
    const result = promptFor(
      turnContext(["GME"], {
        toolBundles: ["core_market", "sentiment"],
        activeToolNames: ["get_stock_quote", "get_sentiment_summary"],
        planning: planningEnvelope("sentiment_snapshot", {
          commitmentMode: "framework",
          structuredCheckIds: [
            "required_evidence_present",
            "source_coverage_disclosed",
            "data_gap_disclosed",
          ],
          capabilityGapIds: ["sentiment_sample_depth"],
          artifactPlaceholderIds: ["artifact_source_coverage_placeholder"],
        }),
      }),
    );
    expect(result).toContain("Sentiment Snapshot Policy");
    expect(result).toContain("source-coverage risk");
    expect(result).toContain("diverges from price action");
    expect(result).toContain("For sentiment-only prompts, include");
    expect(result).toContain("key positive and negative drivers");
    expect(result).toContain("whether sentiment diverges from price action");
    expect(result).toContain("price-action divergence could not be evaluated");
    expect(
      buildAgentTaskPlaybook({
        assumptionsBlock: "No assumptions.",
        missingRequired: [],
      }),
    ).not.toContain("For ticker-specific sentiment prompts, call get_stock_quote");
  });

  it("uses the filing thesis review policy", () => {
    const result = promptFor(
      turnContext(["COIN"], {
        workflow: "single_asset_analysis",
        toolBundles: ["core_market", "sec"],
        activeToolNames: ["get_sec_filings", "search_web"],
        planning: planningEnvelope("filing_thesis_review", {
          commitmentMode: "framework",
          structuredCheckIds: ["required_evidence_present", "data_gap_disclosed"],
          artifactPlaceholderIds: ["artifact_filing_change_placeholder"],
        }),
      }),
    );
    expect(result).toContain("Filing Thesis Review Policy");
    expect(result).toContain("filing metadata");
    expect(result).toContain("filing-section summaries");
    expect(result).toContain("For SEC filing or thesis-change prompts");
    expect(result).toContain("Do not treat search_web or news results as SEC filing evidence");
  });

  it("uses the retail finance tradeoff policy", () => {
    const result = promptFor(
      turnContext([], {
        planning: planningEnvelope("retail_finance_tradeoff", {
          commitmentMode: "compare_tradeoffs",
          answerContractId: "retail_tradeoff_framework",
          structuredCheckIds: ["data_gap_disclosed", "capability_gap_disclosure"],
          capabilityGapIds: ["brokerage_comparison", "cash_yield_products", "fund_tax_efficiency"],
          artifactPlaceholderIds: ["artifact_comparison_table_placeholder"],
        }),
      }),
    );
    expect(result).toContain("Retail Finance Tradeoff Policy");
    expect(result).toContain("current yield facts");
    expect(result).toContain("FDIC/SIPC/Treasury");
    expect(result).toContain(
      "brokerage, account, cash-parking, mortgage-vs-investing, robo-advisor",
    );
    expect(result).toContain("Do not punt just because no dedicated live-data provider exists");
  });

  it("renders clarification playbook from resolved route context", () => {
    const result = buildRoutePlaybook(
      turnContext([], {
        routeKind: "clarification",
        workflow: "options_screener",
        missingRequired: ["symbol"],
        toolBundles: ["clarification"],
        activeToolNames: ["ask_user"],
      }),
    );

    expect(result).toContain("Clarification Playbook");
    expect(result).toContain("symbol");
    expect(result).toContain("ask_user");
  });

  it("renders pass-through playbook without finance tool instructions", () => {
    const result = buildRoutePlaybook(
      turnContext([], {
        workflow: undefined,
        routeKind: "pass_through",
        memoryQueryPlan: {
          routeKind: "pass_through",
          categories: [],
          symbols: [],
          slotKeys: [],
        },
      }),
    );

    expect(result).toContain("Pass-Through Playbook");
    expect(result).toContain("without invoking finance tools");
  });

  it("assembled prompt keeps the analyst stance and contains no refusal / fiduciary-advisor vocabulary", () => {
    const builder = new PromptContextBuilder();
    builder.populateFromOptions({
      memoryContext: "risk_profile: aggressive",
    });
    const result = builder.build();
    expect(result.toLowerCase()).toContain("analyst");
    expect(result.toLowerCase()).toContain("invalidation");
    expect(result).not.toMatch(/\bfinancial advice\b/i);
    expect(result).not.toMatch(/\bnot financial advice\b/i);
    expect(result).not.toMatch(/\bconsult (?:a )?qualified (?:financial )?advisor/i);
    expect(result).not.toMatch(/\bstandard disclaimer\b/i);
  });
});
