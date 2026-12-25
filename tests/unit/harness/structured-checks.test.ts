import { describe, expect, it } from "vitest";
import type { PlanningEvidenceRecord } from "../../harness/planning-evidence.js";
import {
  ANSWER_CONTRACT_REGISTRY,
  COMMITMENT_MODE_CONTRACTS,
  evaluateFrameworkFallbackEligibility,
  runStructuredChecks,
} from "../../harness/structured-checks.js";

const tickerEvidence: PlanningEvidenceRecord = {
  id: "ticker_disambiguation:selected_slice",
  evidenceType: "ticker_disambiguation",
  source: { toolName: "planning_ticker_disambiguation" },
  entityScope: { query: "Does XYZQ have earnings tonight?" },
  observedAt: "1970-01-01T00:00:00.000Z",
  providerStatus: "available",
  normalizedFacts: {
    selectedMigrationSlice: "ticker_disambiguation",
    requiresSymbolVerification: true,
  },
  gaps: [
    {
      kind: "capability_gap",
      capabilityGapId: "earnings_event_risk",
      reason: "No richer earnings-event data in V1.",
    },
  ],
  caveats: ["No symbol was verified by this evidence plan."],
};

describe("answer contracts", () => {
  it("defines commitment-mode contracts for every V1 mode", () => {
    expect(Object.keys(COMMITMENT_MODE_CONTRACTS).sort()).toEqual([
      "clarify",
      "compare_tradeoffs",
      "construct",
      "decision",
      "framework",
      "update_state",
    ]);
    expect(COMMITMENT_MODE_CONTRACTS.decision.requiresConcreteCommitment).toBe(true);
    expect(COMMITMENT_MODE_CONTRACTS.framework.requiresConcreteCommitment).toBe(false);
  });
});

describe("structured checks", () => {
  it("records observe-only failures without activating retry", () => {
    const trace = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.ticker_disambiguation,
      evidenceRecords: [],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: ["framework_or_checklist"],
      },
    });

    expect(trace.mode).toBe("observe_only");
    expect(trace.activeRetryAllowed).toBe(false);
    expect(trace.retryEligibility.eligible).toBe(true);
    expect(trace.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ checkId: "required_evidence_present" }),
        expect.objectContaining({ checkId: "data_gap_disclosed" }),
        expect.objectContaining({ checkId: "capability_gap_disclosure" }),
      ]),
    );
  });

  it("passes selected-slice checks when structured metadata satisfies the contract", () => {
    const trace = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.ticker_disambiguation,
      evidenceRecords: [tickerEvidence],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: [
          "symbol_verification_disclosure",
          "framework_or_checklist",
          "data_gap_disclosure",
          "risk_downside",
        ],
        disclosedCapabilityGapIds: ["earnings_event_risk"],
      },
    });

    expect(trace.failures).toEqual([]);
    expect(trace.results.every((result) => result.observedOnly)).toBe(true);
    expect(trace.retryEligibility.eligible).toBe(false);
  });

  it("enforces sentiment-specific final fields", () => {
    const missing = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.sentiment_snapshot,
      evidenceRecords: [],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: ["framework_or_checklist", "source_coverage", "data_gap_disclosure"],
        sourceCoverage: { sources: ["twitter", "reddit"] },
        disclosedCapabilityGapIds: ["sentiment_sample_depth"],
      },
    });
    const passing = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.sentiment_snapshot,
      evidenceRecords: [],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: [
          "framework_or_checklist",
          "source_coverage",
          "sentiment_rationale",
          "confidence_or_caveats",
          "data_gap_disclosure",
        ],
        sourceCoverage: { sources: ["twitter", "reddit"] },
        disclosedCapabilityGapIds: ["sentiment_sample_depth"],
      },
    });

    expect(missing.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "required_final_fields_present",
          failureReason: expect.stringContaining("sentiment_rationale"),
        }),
      ]),
    );
    expect(passing.failures).toEqual([]);
  });

  it("checks freshness and source coverage from metadata rather than prose headings", () => {
    const trace = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.current_event_explanation,
      evidenceRecords: [
        {
          ...tickerEvidence,
          id: "market_status:deterministic",
          evidenceType: "market_status",
          normalizedFacts: { marketStatus: "closed_weekend" },
        },
      ],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: ["freshness_disclosure", "data_gap_disclosure"],
        disclosedCapabilityGapIds: ["market_calendar"],
      },
    });

    expect(trace.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ checkId: "freshness_disclosed" }),
        expect.objectContaining({ checkId: "source_coverage_disclosed" }),
      ]),
    );
  });

  it("passes current-event checks when freshness, sources, and market-calendar gaps are disclosed", () => {
    const trace = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.current_event_explanation,
      evidenceRecords: [
        {
          ...tickerEvidence,
          id: "market_status:deterministic",
          evidenceType: "market_status",
          normalizedFacts: {
            marketStatus: "after_close",
            lastTradingDay: "2026-05-22",
          },
          gaps: [
            {
              kind: "capability_gap",
              capabilityGapId: "market_calendar",
              reason: "V1 deterministic market calendar.",
            },
          ],
        },
      ],
      finalAnswerMetadata: {
        commitmentMode: "framework",
        finalFields: [
          "framework_or_checklist",
          "freshness_disclosure",
          "source_coverage",
          "data_gap_disclosure",
        ],
        freshness: {
          asOfDate: "2026-05-22",
          marketStatus: "after_close",
          lastTradingDay: "2026-05-22",
        },
        sourceCoverage: {
          sources: ["market_status", "quote", "web_news"],
        },
        disclosedCapabilityGapIds: ["market_calendar"],
      },
    });

    expect(trace.failures).toEqual([]);
    expect(trace.retryEligibility.eligible).toBe(false);
  });

  it("evaluates selected semantic checks against answer text in observe-only mode", () => {
    const missing = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.portfolio_review,
      evidenceRecords: [],
      structuredCheckIds: ["assumption_disclosed", "target_bands_present"],
      finalAnswerMetadata: {
        commitmentMode: "decision",
        finalFields: [
          "clear_commitment",
          "risk_downside",
          "framework_or_checklist",
          "data_gap_disclosure",
          "source_coverage",
        ],
        disclosedCapabilityGapIds: [],
        disclosedProviderStatuses: ["skipped"],
        sourceCoverage: { sources: ["user_allocation"] },
      },
      answerText: "Rebalance gradually and reduce concentration.",
    });
    const passing = runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.portfolio_review,
      evidenceRecords: [],
      structuredCheckIds: ["assumption_disclosed", "target_bands_present"],
      finalAnswerMetadata: {
        commitmentMode: "decision",
        finalFields: [
          "clear_commitment",
          "risk_downside",
          "framework_or_checklist",
          "data_gap_disclosure",
          "source_coverage",
        ],
        disclosedProviderStatuses: ["skipped"],
        sourceCoverage: { sources: ["user_allocation"] },
      },
      answerText:
        "Assuming your stated percentages are current, use 5% target bands before rebalancing.",
    });

    expect(missing.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ checkId: "assumption_disclosed" }),
        expect.objectContaining({ checkId: "target_bands_present" }),
      ]),
    );
    expect(missing.activeRetryAllowed).toBe(false);
    expect(passing.failures.map((failure) => failure.checkId)).not.toContain(
      "assumption_disclosed",
    );
    expect(passing.failures.map((failure) => failure.checkId)).not.toContain(
      "target_bands_present",
    );
  });

  it("keeps framework fallback diagnostic until parity allows activation", () => {
    const fallback = evaluateFrameworkFallbackEligibility({
      contract: ANSWER_CONTRACT_REGISTRY.ticker_disambiguation,
      evidenceRecords: [tickerEvidence],
      parityStatus: "legacy_active",
    });

    expect(fallback.eligible).toBe(true);
    expect(fallback.active).toBe(false);
    expect(fallback.mode).toBe("diagnostic_only");
  });
});

describe("quote freshness data-gap disclosure", () => {
  const staleChain: PlanningEvidenceRecord = {
    id: "tool_result:get_option_chain",
    evidenceType: "tool_result",
    source: { toolName: "get_option_chain" },
    entityScope: { symbols: ["TEST"] },
    observedAt: "2026-05-21T02:05:00.000Z",
    providerStatus: "available",
    normalizedFacts: { quoteStatus: { bidAskState: "last_session_quotes" } },
    gaps: [
      {
        kind: "quote_freshness",
        reason: "Option quotes are last_session_quotes (after_hours), not live.",
      },
    ],
    caveats: [],
  };
  const metadata = {
    commitmentMode: "decision" as const,
    finalFields: ["data_gap_disclosure" as const],
    disclosedProviderStatuses: ["unavailable"],
  };

  function dataGap(answerText: string) {
    return runStructuredChecks({
      contract: ANSWER_CONTRACT_REGISTRY.options_strategy,
      evidenceRecords: [staleChain],
      finalAnswerMetadata: metadata,
      answerText,
    }).results.find((result) => result.checkId === "data_gap_disclosed");
  }

  it("fails when the answer does not disclose non-live option quotes", () => {
    expect(
      dataGap("Buy the call for $4.80. Some data is unavailable; verify with your broker."),
    ).toMatchObject({
      passed: false,
      failureReason: expect.stringContaining("quote"),
    });
  });

  it("passes when the answer discloses last-session quotes", () => {
    expect(
      dataGap("The $4.80 premium is a last-session quote and is not executable now.")?.passed,
    ).toBe(true);
  });
});
