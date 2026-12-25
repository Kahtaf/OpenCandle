import type {
  RouterDiagnostic,
  RouterInputContext,
  RouterOutput,
  RouterRouteKind,
  ToolBundleName,
} from "./router-types.js";
import type { WorkflowType } from "./types.js";

export const PLANNING_VERSION = "planning-v1" as const;

export type TaskFamily =
  | "single_asset_decision"
  | "asset_compare"
  | "portfolio_build"
  | "portfolio_review"
  | "macro_allocation_review"
  | "options_strategy"
  | "current_event_explanation"
  | "ticker_disambiguation"
  | "filing_thesis_review"
  | "sentiment_snapshot"
  | "concept_explainer"
  | "retail_finance_tradeoff"
  | "stateful_tracking_update"
  | "backtest_review"
  | "general_fallback";

export type CommitmentMode =
  | "decision"
  | "compare_tradeoffs"
  | "framework"
  | "construct"
  | "update_state"
  | "clarify";

export type PolicyCardId =
  | "single_asset_decision"
  | "asset_compare"
  | "portfolio_build"
  | "portfolio_review"
  | "portfolio_rebalance_review"
  | "macro_allocation_review"
  | "options_strategy"
  | "current_event_explanation"
  | "ticker_disambiguation"
  | "sentiment_snapshot"
  | "filing_thesis_review"
  | "retail_finance_tradeoff"
  | "concept_explainer"
  | "concept_options_education"
  | "concept_inflation_cash_education"
  | "concept_valuation_metric_education"
  | "backtest_review"
  | "stateful_tracking_update"
  | "general_fallback";

export type EvidencePlanId =
  | "market_status"
  | "ticker_disambiguation"
  | "placeholder_single_asset_decision"
  | "placeholder_asset_compare"
  | "placeholder_portfolio_build"
  | "placeholder_portfolio_review"
  | "placeholder_options_strategy"
  | "placeholder_current_event_explanation"
  | "placeholder_sentiment_snapshot"
  | "placeholder_filing_thesis_review"
  | "placeholder_retail_finance_tradeoff"
  | "placeholder_concept_explainer"
  | "placeholder_backtest_review"
  | "placeholder_stateful_tracking_update"
  | "placeholder_general_fallback";

export type AnswerContractId =
  | "single_asset_decision"
  | "asset_compare_tradeoff"
  | "portfolio_build"
  | "portfolio_review"
  | "macro_allocation_review"
  | "options_strategy"
  | "current_event_explanation"
  | "ticker_disambiguation"
  | "sentiment_snapshot"
  | "filing_thesis_review"
  | "retail_tradeoff_framework"
  | "concept_explainer"
  | "backtest_review"
  | "stateful_tracking_update"
  | "general_fallback";

export type StructuredCheckId =
  | "required_evidence_present"
  | "freshness_disclosed"
  | "data_gap_disclosed"
  | "commitment_mode_respected"
  | "required_final_fields_present"
  | "source_coverage_disclosed"
  | "capability_gap_disclosure"
  | "assumption_disclosed"
  | "tax_caveat_present"
  | "target_bands_present"
  | "when_not_ideal_present";

export type CapabilityGapId =
  | "market_calendar"
  | "etf_holdings_overlap"
  | "brokerage_comparison"
  | "cash_yield_products"
  | "earnings_event_risk"
  | "fund_tax_efficiency"
  | "forward_rate_probabilities"
  | "sentiment_sample_depth";

export type PlanningBehaviorMode = "observe_only" | "dual_run" | "replacement_active";

export interface PlanningSelection {
  taskFamily: TaskFamily;
  commitmentMode: CommitmentMode;
  policyCardId: PolicyCardId;
  evidencePlanId: EvidencePlanId;
  answerContractId: AnswerContractId;
  structuredCheckIds: StructuredCheckId[];
  capabilityGapIds: CapabilityGapId[];
}

export interface PlanningEnvelope extends PlanningSelection {
  version: typeof PLANNING_VERSION;
  behaviorMode: PlanningBehaviorMode;
  workspacePlaceholderIds: string[];
  artifactPlaceholderIds: string[];
  diagnostics: RouterDiagnostic[];
}

interface PlanningManifestEntry extends Omit<PlanningSelection, "taskFamily"> {
  routeKinds: RouterRouteKind[];
  workflows: Array<Exclude<WorkflowType, "unclassified"> | undefined>;
  compatibleToolBundles: ToolBundleName[];
  behaviorMode: PlanningBehaviorMode;
}

export const PLANNING_MANIFEST: Record<TaskFamily, PlanningManifestEntry> = {
  single_asset_decision: {
    routeKinds: ["agent_task"],
    workflows: ["single_asset_analysis", "general_finance_qa", undefined],
    commitmentMode: "decision",
    policyCardId: "single_asset_decision",
    evidencePlanId: "placeholder_single_asset_decision",
    answerContractId: "single_asset_decision",
    structuredCheckIds: ["required_evidence_present", "freshness_disclosed", "data_gap_disclosed"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "options", "sentiment", "sec", "clarification"],
    behaviorMode: "replacement_active",
  },
  asset_compare: {
    routeKinds: ["workflow_dispatch", "agent_task"],
    workflows: ["compare_assets"],
    commitmentMode: "compare_tradeoffs",
    policyCardId: "asset_compare",
    evidencePlanId: "placeholder_asset_compare",
    answerContractId: "asset_compare_tradeoff",
    structuredCheckIds: [
      "required_evidence_present",
      "data_gap_disclosed",
      "capability_gap_disclosure",
    ],
    capabilityGapIds: ["etf_holdings_overlap"],
    compatibleToolBundles: ["core_market", "macro", "sentiment", "clarification"],
    behaviorMode: "replacement_active",
  },
  portfolio_build: {
    routeKinds: ["workflow_dispatch"],
    workflows: ["portfolio_builder"],
    commitmentMode: "construct",
    policyCardId: "portfolio_build",
    evidencePlanId: "placeholder_portfolio_build",
    answerContractId: "portfolio_build",
    structuredCheckIds: ["required_evidence_present", "commitment_mode_respected"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "macro", "sentiment", "clarification"],
    behaviorMode: "observe_only",
  },
  portfolio_review: {
    routeKinds: ["agent_task", "workflow_dispatch"],
    workflows: ["general_finance_qa", "portfolio_builder"],
    commitmentMode: "decision",
    policyCardId: "portfolio_review",
    evidencePlanId: "placeholder_portfolio_review",
    answerContractId: "portfolio_review",
    structuredCheckIds: [
      "required_evidence_present",
      "data_gap_disclosed",
      "commitment_mode_respected",
    ],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "macro", "sentiment", "clarification"],
    behaviorMode: "replacement_active",
  },
  options_strategy: {
    routeKinds: ["workflow_dispatch", "agent_task"],
    workflows: ["options_screener", "general_finance_qa"],
    commitmentMode: "decision",
    policyCardId: "options_strategy",
    evidencePlanId: "placeholder_options_strategy",
    answerContractId: "options_strategy",
    structuredCheckIds: ["required_evidence_present", "freshness_disclosed", "data_gap_disclosed"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "options", "sentiment", "clarification"],
    behaviorMode: "replacement_active",
  },
  current_event_explanation: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", "single_asset_analysis", undefined],
    commitmentMode: "framework",
    policyCardId: "current_event_explanation",
    evidencePlanId: "market_status",
    answerContractId: "current_event_explanation",
    structuredCheckIds: ["required_evidence_present", "freshness_disclosed", "data_gap_disclosed"],
    capabilityGapIds: ["market_calendar"],
    compatibleToolBundles: ["core_market", "macro", "sentiment", "sec", "clarification"],
    behaviorMode: "replacement_active",
  },
  ticker_disambiguation: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", "single_asset_analysis", undefined],
    commitmentMode: "framework",
    policyCardId: "ticker_disambiguation",
    evidencePlanId: "ticker_disambiguation",
    answerContractId: "ticker_disambiguation",
    structuredCheckIds: ["required_evidence_present", "data_gap_disclosed"],
    capabilityGapIds: ["earnings_event_risk"],
    compatibleToolBundles: ["core_market", "clarification"],
    behaviorMode: "replacement_active",
  },
  filing_thesis_review: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", "single_asset_analysis"],
    commitmentMode: "framework",
    policyCardId: "filing_thesis_review",
    evidencePlanId: "placeholder_filing_thesis_review",
    answerContractId: "filing_thesis_review",
    structuredCheckIds: ["required_evidence_present", "data_gap_disclosed"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "sec"],
    behaviorMode: "replacement_active",
  },
  sentiment_snapshot: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", "single_asset_analysis"],
    commitmentMode: "framework",
    policyCardId: "sentiment_snapshot",
    evidencePlanId: "placeholder_sentiment_snapshot",
    answerContractId: "sentiment_snapshot",
    structuredCheckIds: [
      "required_evidence_present",
      "source_coverage_disclosed",
      "data_gap_disclosed",
    ],
    capabilityGapIds: ["sentiment_sample_depth"],
    compatibleToolBundles: ["core_market", "sentiment"],
    behaviorMode: "replacement_active",
  },
  concept_explainer: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", undefined],
    commitmentMode: "framework",
    policyCardId: "concept_explainer",
    evidencePlanId: "placeholder_concept_explainer",
    answerContractId: "concept_explainer",
    structuredCheckIds: ["commitment_mode_respected"],
    capabilityGapIds: [],
    compatibleToolBundles: [],
    behaviorMode: "replacement_active",
  },
  retail_finance_tradeoff: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", undefined],
    commitmentMode: "framework",
    policyCardId: "retail_finance_tradeoff",
    evidencePlanId: "placeholder_retail_finance_tradeoff",
    answerContractId: "retail_tradeoff_framework",
    structuredCheckIds: ["data_gap_disclosed", "capability_gap_disclosure"],
    capabilityGapIds: ["brokerage_comparison", "cash_yield_products", "fund_tax_efficiency"],
    compatibleToolBundles: [],
    behaviorMode: "replacement_active",
  },
  stateful_tracking_update: {
    routeKinds: ["agent_task"],
    workflows: ["watchlist_or_tracking"],
    commitmentMode: "update_state",
    policyCardId: "stateful_tracking_update",
    evidencePlanId: "placeholder_stateful_tracking_update",
    answerContractId: "stateful_tracking_update",
    structuredCheckIds: ["commitment_mode_respected"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "clarification"],
    behaviorMode: "replacement_active",
  },
  backtest_review: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa", "single_asset_analysis"],
    commitmentMode: "framework",
    policyCardId: "backtest_review",
    evidencePlanId: "placeholder_backtest_review",
    answerContractId: "backtest_review",
    structuredCheckIds: [
      "required_evidence_present",
      "data_gap_disclosed",
      "source_coverage_disclosed",
    ],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "options", "sentiment", "sec", "clarification"],
    behaviorMode: "replacement_active",
  },
  macro_allocation_review: {
    routeKinds: ["agent_task"],
    workflows: ["general_finance_qa"],
    commitmentMode: "decision",
    policyCardId: "macro_allocation_review",
    evidencePlanId: "market_status",
    answerContractId: "macro_allocation_review",
    structuredCheckIds: ["required_evidence_present", "freshness_disclosed", "data_gap_disclosed"],
    capabilityGapIds: ["market_calendar", "forward_rate_probabilities"],
    compatibleToolBundles: ["core_market", "macro", "sentiment", "clarification"],
    behaviorMode: "replacement_active",
  },
  general_fallback: {
    routeKinds: ["agent_task", "clarification", "pass_through"],
    workflows: [undefined, "general_finance_qa"],
    commitmentMode: "framework",
    policyCardId: "general_fallback",
    evidencePlanId: "placeholder_general_fallback",
    answerContractId: "general_fallback",
    structuredCheckIds: ["data_gap_disclosed"],
    capabilityGapIds: [],
    compatibleToolBundles: ["core_market", "clarification"],
    behaviorMode: "observe_only",
  },
};

export function buildPlanningEnvelope(
  input: RouterInputContext,
  output: RouterOutput,
): PlanningEnvelope {
  const proposed = defaultPlanningSelection(input, output);
  const { selection, diagnostics } = validatePlanningSelection(output, proposed);
  const { behaviorMode } = PLANNING_MANIFEST[selection.taskFamily];

  return {
    version: PLANNING_VERSION,
    ...selection,
    behaviorMode,
    workspacePlaceholderIds: [],
    artifactPlaceholderIds: [],
    diagnostics: [
      ...diagnostics,
      ...(output.diagnostics.length > 0
        ? [
            {
              code: "planning_after_router_corrections",
              message: "planning selected after router diagnostics were applied",
            },
          ]
        : []),
      ...(behaviorMode === "observe_only"
        ? [
            {
              code: "planning_observe_only",
              message:
                "planning metadata is recorded without changing active prompt, route, workflow, tools, or answer behavior",
            },
          ]
        : []),
    ],
  };
}

export function validatePlanningSelection(
  output: RouterOutput,
  proposed: PlanningSelection,
): { selection: PlanningSelection; diagnostics: RouterDiagnostic[] } {
  const manifestEntry = PLANNING_MANIFEST[proposed.taskFamily];
  if (isAllowedForOutput(manifestEntry, output)) {
    return { selection: proposed, diagnostics: [] };
  }

  const fallback = defaultTaskFamilyForOutput(output, "");
  return {
    selection: selectionForTaskFamily(fallback),
    diagnostics: [
      {
        code: "planning_task_family_corrected",
        message: `${proposed.taskFamily} is not supported for ${output.routeKind}${output.workflow ? `/${output.workflow}` : ""}; using ${fallback}`,
      },
    ],
  };
}

function defaultPlanningSelection(
  input: RouterInputContext,
  output: RouterOutput,
): PlanningSelection {
  const selection = selectionForTaskFamily(defaultTaskFamilyForOutput(output, input.text));
  return refinePlanningSelectionForPrompt(selection, input.text);
}

function selectionForTaskFamily(taskFamily: TaskFamily): PlanningSelection {
  const entry = PLANNING_MANIFEST[taskFamily];
  return {
    taskFamily,
    commitmentMode: entry.commitmentMode,
    policyCardId: entry.policyCardId,
    evidencePlanId: entry.evidencePlanId,
    answerContractId: entry.answerContractId,
    structuredCheckIds: [...entry.structuredCheckIds],
    capabilityGapIds: [...entry.capabilityGapIds],
  };
}

function defaultTaskFamilyForOutput(output: RouterOutput, text: string): TaskFamily {
  const lower = text.toLowerCase();
  if (output.routeKind === "clarification") return "general_fallback";
  if (output.routeKind === "pass_through") return "general_fallback";
  if (
    output.workflow === "portfolio_builder" &&
    isExistingRetirementAllocationReviewPrompt(lower)
  ) {
    return "portfolio_review";
  }
  if (output.workflow === "portfolio_builder") return "portfolio_build";
  if (output.workflow === "options_screener") return "options_strategy";
  if (output.workflow === "compare_assets") return "asset_compare";
  if (output.workflow === "watchlist_or_tracking") return "stateful_tracking_update";

  if (output.entities.symbols.length === 0 && isNoToolConceptEducationPrompt(lower)) {
    return "concept_explainer";
  }
  if (isTickerDisambiguationPrompt(lower)) {
    return "ticker_disambiguation";
  }
  if (isOptionsStrategyPrompt(lower)) return "options_strategy";
  if (/\bbacktest(?:ing|ed)?\b/.test(lower)) {
    return "backtest_review";
  }
  if (
    isPortfolioRebalancePrompt(lower) ||
    isAddToExistingHoldingsPrompt(lower, output.entities.symbols.length)
  ) {
    return "portfolio_review";
  }
  if (/\b(?:macro|inflation|fed|rates?|duration|recession)\b/.test(lower)) {
    return "macro_allocation_review";
  }
  if (/\b(?:sentiment|mood|reddit|twitter|x\/twitter)\b/.test(lower)) {
    return "sentiment_snapshot";
  }
  if (/\b(?:today|right now|this morning|after close|moved|catalyst)\b/.test(lower)) {
    return "current_event_explanation";
  }
  if (/\b(?:filing|10-k|10-q|8-k|sec)\b/.test(lower)) {
    return "filing_thesis_review";
  }
  if (/\b(?:brokerage|hysa|money-market|t-bills?|cds?|mortgage|taxable account)\b/.test(lower)) {
    return "retail_finance_tradeoff";
  }
  if (
    /\b(?:btc|bitcoin|crypto)\b/.test(lower) &&
    /\b(?:allocation|range|position\s+size|sizing|drawdown)\b/.test(lower)
  ) {
    return "retail_finance_tradeoff";
  }
  if (
    /\b(?:60\/40|portfolio|allocation)\b/.test(lower) &&
    /\b(?:evaluate|evaluation|review|risk|prospects)\b/.test(lower)
  ) {
    return "portfolio_review";
  }
  if (
    output.entities.symbols.length === 1 &&
    /\b(?:analyze|buy|sell|wait|avoid|recommendation|attractive)\b/.test(lower)
  ) {
    return "single_asset_decision";
  }
  if (output.workflow === "single_asset_analysis") return "single_asset_decision";
  if (
    /\b(?:explain|what is|what does|how to|define)\b/.test(lower) &&
    output.entities.symbols.length === 0
  ) {
    return "concept_explainer";
  }
  return "general_fallback";
}

function refinePlanningSelectionForPrompt(
  selection: PlanningSelection,
  text: string,
): PlanningSelection {
  const lower = text.toLowerCase();

  if (selection.taskFamily === "concept_explainer") {
    if (isOptionsEducationPrompt(lower)) {
      return {
        ...selection,
        policyCardId: "concept_options_education",
        structuredCheckIds: mergeUnique(selection.structuredCheckIds, [
          "tax_caveat_present",
          "when_not_ideal_present",
        ]),
      };
    }
    if (isInflationCashEducationPrompt(lower)) {
      return {
        ...selection,
        policyCardId: "concept_inflation_cash_education",
        structuredCheckIds: mergeUnique(selection.structuredCheckIds, ["tax_caveat_present"]),
      };
    }
    if (isValuationMetricEducationPrompt(lower)) {
      return {
        ...selection,
        policyCardId: "concept_valuation_metric_education",
      };
    }
  }

  if (
    selection.taskFamily === "portfolio_review" &&
    (isPortfolioRebalancePrompt(lower) || isAddToExistingHoldingsPrompt(lower, 2)) &&
    !isExistingRetirementAllocationReviewPrompt(lower)
  ) {
    return {
      ...selection,
      policyCardId: "portfolio_rebalance_review",
      structuredCheckIds: mergeUnique(selection.structuredCheckIds, [
        "assumption_disclosed",
        "target_bands_present",
      ]),
      capabilityGapIds: mergeUnique(selection.capabilityGapIds, ["etf_holdings_overlap"]),
    };
  }

  if (
    selection.taskFamily === "retail_finance_tradeoff" &&
    /\b(?:where should|hysa|money-market|t-bills?|cds?|mortgage|versus|vs\.?|or)\b/.test(lower)
  ) {
    return {
      ...selection,
      commitmentMode: "compare_tradeoffs",
    };
  }

  if (
    selection.taskFamily === "retail_finance_tradeoff" &&
    /\b(?:btc|bitcoin|crypto)\b/.test(lower) &&
    /\b(?:allocation|range|position\s+size|sizing|drawdown)\b/.test(lower)
  ) {
    return {
      ...selection,
      commitmentMode: "decision",
    };
  }

  if (
    selection.taskFamily === "ticker_disambiguation" &&
    /\b(?:earnings|trim|hedge|hold|event[-\s]?risk|position\s+size)\b/.test(lower)
  ) {
    return {
      ...selection,
      commitmentMode: "decision",
    };
  }

  if (
    selection.taskFamily === "macro_allocation_review" &&
    /\b(?:sentiment|mood|reddit|twitter|x\/twitter)\b/.test(lower)
  ) {
    return {
      ...selection,
      commitmentMode: "framework",
      capabilityGapIds: mergeUnique(selection.capabilityGapIds, ["sentiment_sample_depth"]),
    };
  }

  return selection;
}

function isNoToolConceptEducationPrompt(lower: string): boolean {
  if (
    !/\b(?:explain|what\s+is|what\s+are|what\s+does|how\s+does|how\s+do|how\s+to|define)\b/.test(
      lower,
    )
  ) {
    return false;
  }
  return (
    isOptionsEducationPrompt(lower) ||
    isInflationCashEducationPrompt(lower) ||
    isValuationMetricEducationPrompt(lower)
  );
}

function isOptionsEducationPrompt(lower: string): boolean {
  return (
    /\b(?:covered\s+calls?|protective\s+puts?|options?|option\s+premium|assignment\s+risk|strike|expiration|delta|theta|greeks?)\b/.test(
      lower,
    ) ||
    // Bare "put" and "call" are options only as the thing being asked about.
    /\b(?:explain|define|what\s+(?:is|are|does)|how\s+(?:do|does))\s+(?:an?\s+)?(?:puts?|calls?)\b/.test(
      lower,
    )
  );
}

function isOptionsStrategyPrompt(lower: string): boolean {
  const explicitOptionsStrategy =
    /\b(?:covered\s+calls?|protective\s+puts?|buy(?:ing)?\s+puts?|sell(?:ing)?\s+calls?|sell(?:ing)?\s+puts?|options?\s+income|option\s+strategy|options?\s+hedge|collar)\b/.test(
      lower,
    );
  const optionsHedge =
    /\bhedg(?:e|ing)\b.{0,80}\b(?:puts|put\s+options?|options?)\b/.test(lower) ||
    /\b(?:puts|put\s+options?|options?)\b.{0,80}\bhedg(?:e|ing)\b/.test(lower);
  const putsProtectionWithHeldShares =
    /\b(?:own|owns|owning|hold|holds|holding|have|has|shares?|position)\b/.test(lower) &&
    (/\b(?:puts|put\s+options?)\b.{0,80}\bprotect(?:ion|ing)?\b/.test(lower) ||
      /\bprotect(?:ion|ing)?\b.{0,80}\b(?:puts|put\s+options?)\b/.test(lower));
  return (
    (explicitOptionsStrategy || optionsHedge || putsProtectionWithHeldShares) &&
    /\b(?:own|have|shares?|position|cost\s+basis|good\s+idea|make\s+sense|income|premium|strike|expiration|assignment|stable|flat|protect|hedge|sell)\b/.test(
      lower,
    )
  );
}

function isTickerDisambiguationPrompt(lower: string): boolean {
  if (/\b(?:ticker|symbol|formerly|old ticker)\b/.test(lower)) return true;
  return (
    /\b(?:earnings are|earnings tonight)\b/.test(lower) &&
    /\b(?:trim|hedge|hold|event[-\s]?risk|position\s+size)\b/.test(lower) &&
    !/\b(?:covered\s+calls?|protective\s+puts?|sell(?:ing)?\s+calls?|sell(?:ing)?\s+puts?|option\s+chain|strike|expiration|premium)\b/.test(
      lower,
    )
  );
}

function isInflationCashEducationPrompt(lower: string): boolean {
  return (
    /\b(?:inflation|purchasing\s+power|real\s+returns?|cash\s+savings?|cash\s+drag|tips|short(?:er)?[-\s]?duration)\b/.test(
      lower,
    ) &&
    /\b(?:cash|savings?|purchasing\s+power|real\s+returns?|bonds?|tips|protect|protection|affect)\b/.test(
      lower,
    )
  );
}

function isValuationMetricEducationPrompt(lower: string): boolean {
  return /\b(?:p\/e|pe\s+ratio|price[-\s]?to[-\s]?earnings|ev\/ebitda|p\/s|price[-\s]?to[-\s]?sales|valuation\s+metric|trailing|forward\s+earnings|normalized\s+earnings|cyclically\s+adjusted)\b/.test(
    lower,
  );
}

function isPortfolioRebalancePrompt(lower: string): boolean {
  const hasExplicitPortfolioSubject =
    /\b(?:401\(k\)|(?:portfolio|allocation|holdings?|sleeves?|ira|401k|etfs?|funds?|s&p\s*500|index)\b)/.test(
      lower,
    );
  const hasOwnedAssetMix =
    /\b(?:my|current|have|holding|hold|own|invested|positions?|\d+(?:\.\d+)?%)\b/.test(lower) &&
    /\b(?:stocks?|equity|fixed\s+income|bonds?|cash|etfs?|funds?)\b/.test(lower);
  return (
    (hasExplicitPortfolioSubject || hasOwnedAssetMix) &&
    /\b(?:rebalance|diversify|diversifying|concentration|overweight|underweight|expos(?:ed|ure)|target\s+bands?|drift|reduce\s+concentration|adjust(?:ment)?|change|more\s+aggressive|higher\s+growth|too\s+risky|riskier|worried|crash|hedge|protect|protection|missing\s+out\s+on\s+growth)\b/.test(
      lower,
    )
  );
}

function isAddToExistingHoldingsPrompt(lower: string, symbolCount: number): boolean {
  return (
    symbolCount >= 2 &&
    /\b(?:already\s+own|already\s+hold|current(?:ly)?\s+own|existing\s+(?:holdings?|portfolio|position)|my\s+portfolio)\b/.test(
      lower,
    ) &&
    /\b(?:add(?:ing)?|buy(?:ing)?|make\s+sense|fit|long[-\s]?term|growth)\b/.test(lower)
  );
}

function isExistingRetirementAllocationReviewPrompt(lower: string): boolean {
  return (
    /\b(?:401\(k\)|(?:401k|target[-\s]?date|tdf)\b)/.test(lower) &&
    /\b(?:mostly|current(?:ly)?|already|have|holding|invested|allocation)\b/.test(lower) &&
    /\b(?:review|solid|worried|inflation|diversify|boost returns?|other options?|without taking crazy risks?|risk)\b/.test(
      lower,
    )
  );
}

function mergeUnique<T>(primary: readonly T[], secondary: readonly NoInfer<T>[]): T[] {
  return [...new Set([...primary, ...secondary])];
}

function isAllowedForOutput(entry: PlanningManifestEntry, output: RouterOutput): boolean {
  if (!entry.routeKinds.includes(output.routeKind)) return false;
  return entry.workflows.includes(output.workflow);
}
