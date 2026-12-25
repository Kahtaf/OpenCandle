import { describe, expect, it } from "vitest";
import {
  getPolicyCard,
  POLICY_CARD_IDS,
  renderPolicyCardForPlanning,
  validatePolicyCardRegistry,
} from "../../../src/prompts/policy-cards.js";
import type { PlanningEnvelope } from "../../../src/routing/planning.js";

function planning(overrides: Partial<PlanningEnvelope> = {}): PlanningEnvelope {
  return {
    version: "planning-v1",
    taskFamily: "ticker_disambiguation",
    commitmentMode: "framework",
    policyCardId: "ticker_disambiguation",
    evidencePlanId: "ticker_disambiguation",
    answerContractId: "ticker_disambiguation",
    structuredCheckIds: ["required_evidence_present"],
    capabilityGapIds: ["earnings_event_risk"],
    behaviorMode: "dual_run",
    workspacePlaceholderIds: [],
    artifactPlaceholderIds: [],
    diagnostics: [],
    ...overrides,
  };
}

describe("policy cards", () => {
  it("declares stable IDs for V1 policy-card candidates", () => {
    expect(POLICY_CARD_IDS).toEqual([
      "ticker_disambiguation",
      "single_asset_decision",
      "current_event_explanation",
      "sentiment_snapshot",
      "filing_thesis_review",
      "asset_compare",
      "portfolio_build",
      "portfolio_review",
      "portfolio_rebalance_review",
      "macro_allocation_review",
      "options_strategy",
      "backtest_review",
      "stateful_tracking_update",
      "retail_finance_tradeoff",
      "concept_explainer",
      "concept_options_education",
      "concept_inflation_cash_education",
      "concept_valuation_metric_education",
      "general_fallback",
    ]);
  });

  it("implements selected policy cards and leaves unrelated cards as placeholders", () => {
    expect(getPolicyCard("ticker_disambiguation").status).toBe("implemented");
    expect(getPolicyCard("single_asset_decision").status).toBe("implemented");
    expect(getPolicyCard("sentiment_snapshot").status).toBe("implemented");
    expect(getPolicyCard("filing_thesis_review").status).toBe("implemented");
    expect(getPolicyCard("retail_finance_tradeoff").status).toBe("implemented");
    expect(getPolicyCard("concept_explainer").status).toBe("implemented");
    expect(getPolicyCard("concept_options_education").status).toBe("implemented");
    expect(getPolicyCard("concept_inflation_cash_education").status).toBe("implemented");
    expect(getPolicyCard("concept_valuation_metric_education").status).toBe("implemented");
    expect(getPolicyCard("asset_compare").status).toBe("implemented");
    expect(getPolicyCard("portfolio_build").status).toBe("placeholder");
    expect(getPolicyCard("portfolio_review").status).toBe("implemented");
    expect(getPolicyCard("portfolio_rebalance_review").status).toBe("implemented");
    expect(getPolicyCard("macro_allocation_review").status).toBe("implemented");
    expect(getPolicyCard("options_strategy").status).toBe("implemented");
    expect(getPolicyCard("backtest_review").status).toBe("implemented");
    expect(getPolicyCard("stateful_tracking_update").status).toBe("implemented");
    expect(getPolicyCard("general_fallback")).toMatchObject({
      id: "general_fallback",
      taskFamily: "general_fallback",
      status: "placeholder",
      content: "",
    });
  });

  it("renders only the selected concept education subtype policy card", () => {
    const rendered = renderPolicyCardForPlanning(
      planning({
        taskFamily: "concept_explainer",
        policyCardId: "concept_options_education",
        evidencePlanId: "placeholder_concept_explainer",
        answerContractId: "concept_explainer",
        structuredCheckIds: ["commitment_mode_respected"],
        capabilityGapIds: [],
        behaviorMode: "replacement_active",
      }),
    );

    expect(rendered).toContain("Options Education Policy");
    expect(rendered).toContain("assignment risk");
    expect(rendered).not.toContain("Inflation and Cash Education Policy");
    expect(rendered).not.toContain("Valuation Metric Education Policy");
    expect(
      renderPolicyCardForPlanning(
        planning({
          taskFamily: "concept_explainer",
          policyCardId: "concept_options_education",
          evidencePlanId: "placeholder_concept_explainer",
          answerContractId: "concept_explainer",
          structuredCheckIds: ["commitment_mode_respected"],
          capabilityGapIds: [],
          behaviorMode: "observe_only",
        }),
      ),
    ).toBe("");
  });

  it("renders implemented policy only for dual-run or replacement-active planning", () => {
    expect(renderPolicyCardForPlanning(planning())).toContain("Ticker Disambiguation Policy");
    expect(renderPolicyCardForPlanning(planning({ behaviorMode: "replacement_active" }))).toContain(
      "Ticker Disambiguation Policy",
    );
    expect(renderPolicyCardForPlanning(planning({ behaviorMode: "observe_only" }))).toBe("");
  });

  it("does not inject unrelated placeholder policy cards", () => {
    const rendered = renderPolicyCardForPlanning(
      planning({
        taskFamily: "portfolio_build",
        policyCardId: "portfolio_build",
        evidencePlanId: "placeholder_portfolio_build",
        answerContractId: "portfolio_build",
        capabilityGapIds: [],
      }),
    );

    expect(rendered).toBe("");
  });

  it("asserts policy cards disclose capability gaps instead of claiming them", () => {
    expect(validatePolicyCardRegistry()).toEqual([]);
  });
});
