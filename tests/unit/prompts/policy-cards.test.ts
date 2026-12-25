import { describe, expect, it } from "vitest";
import { POLICY_CARDS, renderPolicyCardForPlanning } from "../../../src/prompts/policy-cards.js";
import { PLANNING_MANIFEST, type PlanningEnvelope } from "../../../src/routing/planning.js";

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
  it("leaves only the build and fallback families without a policy card", () => {
    const empty = Object.entries(POLICY_CARDS).filter(([, content]) => content.trim() === "");
    expect(empty.map(([id]) => id).sort()).toEqual(["general_fallback", "portfolio_build"]);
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

  it("asserts policy cards disclose capability gaps instead of claiming them", () => {
    const entries = Object.values(PLANNING_MANIFEST).filter(
      (entry) => entry.capabilityGapIds.length > 0,
    );
    expect(entries.length).toBeGreaterThan(0);
    for (const { policyCardId } of entries) {
      expect(POLICY_CARDS[policyCardId], policyCardId).toMatch(/disclose|unavailable/i);
    }
  });
});
