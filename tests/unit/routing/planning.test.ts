import { describe, expect, it } from "vitest";
import {
  buildPlanningEnvelope,
  CAPABILITY_GAP_REGISTRY,
  PLANNING_VERSION,
  validatePlanningSelection,
} from "../../../src/routing/planning.js";
import type { RouterInputContext, RouterOutput } from "../../../src/routing/router-types.js";

const input: RouterInputContext = {
  text: "If I have $5,000, should I buy VYM, SCHD, VOO, or QQQ?",
  priorTurns: [],
  profileSnapshot: {},
  recentWorkflowRuns: [],
};

const compareOutput: RouterOutput = {
  routeKind: "workflow_dispatch",
  workflow: "compare_assets",
  entities: { symbols: ["VYM", "SCHD", "VOO", "QQQ"] },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market", "macro", "sentiment"],
  diagnostics: [],
  reasoning: "compare ETFs",
};

// Mirrors the router's minimalFallback output after persistent model validation failure.
function minimalFallbackOutput(symbols: string[]): RouterOutput {
  return {
    routeKind: "agent_task",
    workflow: "general_finance_qa",
    entities: { symbols },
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
}

describe("planning layer", () => {
  it("selects a default task family, policy, evidence plan, contract, and checks", () => {
    const planning = buildPlanningEnvelope(input, compareOutput);

    expect(planning.version).toBe(PLANNING_VERSION);
    expect(planning.taskFamily).toBe("asset_compare");
    expect(planning.commitmentMode).toBe("compare_tradeoffs");
    expect(planning.policyCardId).toBe("asset_compare");
    expect(planning.evidencePlanId).toBe("placeholder_asset_compare");
    expect(planning.answerContractId).toBe("asset_compare_tradeoff");
    expect(planning.structuredCheckIds).toContain("capability_gap_disclosure");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("corrects unsupported route and task-family combinations deterministically", () => {
    const result = validatePlanningSelection(compareOutput, {
      taskFamily: "retail_finance_tradeoff",
      commitmentMode: "framework",
      policyCardId: "retail_finance_tradeoff",
      evidencePlanId: "placeholder_retail_finance_tradeoff",
      answerContractId: "retail_tradeoff_framework",
      structuredCheckIds: ["data_gap_disclosed"],
      capabilityGapIds: ["brokerage_comparison"],
    });

    expect(result.selection.taskFamily).toBe("asset_compare");
    expect(result.selection.commitmentMode).toBe("compare_tradeoffs");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "planning_task_family_corrected",
      }),
    );
  });

  it("keeps non-migrated task families observational", () => {
    const planning = buildPlanningEnvelope(input, {
      ...compareOutput,
      workflow: "portfolio_builder",
      entities: { symbols: ["NVDA"] },
      tool_bundles: ["core_market", "macro", "sentiment", "clarification"],
    });

    expect(planning.behaviorMode).toBe("observe_only");
    expect(planning.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "planning_observe_only",
      }),
    );
  });

  it("runs the selected ticker-disambiguation migration slice in replacement-active mode", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Is ARMH still the right ticker for Arm?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["ARMH"] },
        tool_bundles: ["core_market"],
      },
    );

    expect(planning.taskFamily).toBe("ticker_disambiguation");
    expect(planning.policyCardId).toBe("ticker_disambiguation");
    expect(planning.evidencePlanId).toBe("ticker_disambiguation");
    expect(planning.answerContractId).toBe("ticker_disambiguation");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("keeps unknown ticker earnings-risk prompts out of options strategy routing", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I hold 300 shares of ZZZZ and earnings are tonight. Should I trim, hedge, or hold through it?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["ZZZZ"] },
        tool_bundles: ["core_market", "options"],
      },
    );

    expect(planning.taskFamily).toBe("ticker_disambiguation");
    expect(planning.policyCardId).toBe("ticker_disambiguation");
    expect(planning.capabilityGapIds).toContain("earnings_event_risk");
    expect(planning.commitmentMode).toBe("decision");
  });

  it("runs the current-event migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Why did Boeing move today? I want the actual catalyst.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["BA"] },
        tool_bundles: ["core_market"],
      },
    );

    expect(planning.taskFamily).toBe("current_event_explanation");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("routes add-to-existing-holdings decisions to portfolio review instead of current event", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I'm thinking about buying NVDA because of AI. I already own AAPL and TSLA. My goal is 5+ year growth. Does adding NVDA make sense right now?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["NVDA", "AAPL", "TSLA"] },
        tool_bundles: ["core_market", "macro", "sentiment"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
  });

  it("routes crash-protection questions about an existing portfolio to portfolio review", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I've got about $50,000 invested, mostly in SPY and a little MSFT. I'm 40 and planning for retirement in 25 years. I'm worried about a big market crash. Does this portfolio look too risky and what's a simple way to protect myself without missing growth?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["SPY", "MSFT"] },
        tool_bundles: ["core_market"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
  });

  it("selects valuation-metric education policy for valuation concept prompts", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Explain how to use P/E ratios without over relying on them.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: [],
        diagnostics: [{ code: "conceptual_education_no_tools", message: "no tools needed" }],
      },
    );

    expect(planning.taskFamily).toBe("concept_explainer");
    expect(planning.policyCardId).toBe("concept_valuation_metric_education");
    expect(planning.evidencePlanId).toBe("placeholder_concept_explainer");
    expect(planning.answerContractId).toBe("concept_explainer");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("selects options education policy for no-symbol options concept prompts", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Explain covered calls and assignment risk for a beginner.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: [],
      },
    );

    expect(planning.taskFamily).toBe("concept_explainer");
    expect(planning.policyCardId).toBe("concept_options_education");
    expect(planning.evidencePlanId).toBe("placeholder_concept_explainer");
    expect(planning.answerContractId).toBe("concept_explainer");
    expect(planning.structuredCheckIds).toEqual(
      expect.arrayContaining(["tax_caveat_present", "when_not_ideal_present"]),
    );
  });

  it("selects inflation education policy without converting cash education into macro allocation", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "How does inflation affect cash savings and purchasing power?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: [],
      },
    );

    expect(planning.taskFamily).toBe("concept_explainer");
    expect(planning.policyCardId).toBe("concept_inflation_cash_education");
    expect(planning.evidencePlanId).toBe("placeholder_concept_explainer");
    expect(planning.answerContractId).toBe("concept_explainer");
    expect(planning.structuredCheckIds).toContain("tax_caveat_present");
  });

  it("prefers specific task families over generic single-asset workflow metadata", () => {
    const singleAssetOutput: RouterOutput = {
      ...compareOutput,
      routeKind: "agent_task",
      workflow: "single_asset_analysis",
      entities: { symbols: ["GME"] },
      tool_bundles: ["core_market", "sentiment"],
    };

    expect(
      buildPlanningEnvelope(
        {
          ...input,
          text: "What's the retail mood around GME right now across Reddit, X/Twitter, and recent news?",
        },
        singleAssetOutput,
      ).taskFamily,
    ).toBe("sentiment_snapshot");

    expect(
      buildPlanningEnvelope(
        {
          ...input,
          text: "Look at COIN's latest 10-Q. Separate SEC filing evidence from news.",
        },
        {
          ...singleAssetOutput,
          entities: { symbols: ["COIN"] },
          tool_bundles: ["core_market", "sec"],
        },
      ).taskFamily,
    ).toBe("filing_thesis_review");

    expect(
      buildPlanningEnvelope(
        {
          ...input,
          text: "Why did Boeing move today? I want the actual catalyst.",
        },
        {
          ...singleAssetOutput,
          entities: { symbols: ["BA"] },
        },
      ).taskFamily,
    ).toBe("current_event_explanation");
  });

  it("runs the sentiment snapshot migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "What’s the retail mood around GME right now across Reddit, X/Twitter, and recent news, and is it diverging from price action?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["GME"] },
        tool_bundles: ["core_market", "sentiment"],
      },
    );

    expect(planning.taskFamily).toBe("sentiment_snapshot");
    expect(planning.policyCardId).toBe("sentiment_snapshot");
    expect(planning.evidencePlanId).toBe("placeholder_sentiment_snapshot");
    expect(planning.answerContractId).toBe("sentiment_snapshot");
    expect(planning.capabilityGapIds).toContain("sentiment_sample_depth");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the filing thesis migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Look at COIN's latest 10-Q. Separate SEC filing evidence from news.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["COIN"] },
        tool_bundles: ["core_market", "sec"],
      },
    );

    expect(planning.taskFamily).toBe("filing_thesis_review");
    expect(planning.policyCardId).toBe("filing_thesis_review");
    expect(planning.evidencePlanId).toBe("placeholder_filing_thesis_review");
    expect(planning.answerContractId).toBe("filing_thesis_review");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("sets prompt-specific commitment modes and capability gaps for manifest tradeoffs", () => {
    const retail = buildPlanningEnvelope(
      {
        ...input,
        text: "Where should I keep cash I might need in 6-12 months: HYSA, money-market fund, T-bills, CDs, or a bond ETF?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: [],
      },
    );
    const providerDegradation = buildPlanningEnvelope(
      {
        ...input,
        text: "Use current inflation, Fed funds, and market sentiment data to explain what matters most for a balanced U.S. portfolio right now.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro", "sentiment"],
      },
    );

    expect(retail.taskFamily).toBe("retail_finance_tradeoff");
    expect(retail.commitmentMode).toBe("compare_tradeoffs");
    expect(providerDegradation.taskFamily).toBe("macro_allocation_review");
    expect(providerDegradation.commitmentMode).toBe("framework");
    expect(providerDegradation.capabilityGapIds).toEqual(
      expect.arrayContaining([
        "market_calendar",
        "forward_rate_probabilities",
        "sentiment_sample_depth",
      ]),
    );
  });

  it("runs the retail finance migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Where should I keep cash I might need in 6-12 months: HYSA, money-market fund, T-bills, CDs, or a bond ETF?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: [],
      },
    );

    expect(planning.taskFamily).toBe("retail_finance_tradeoff");
    expect(planning.policyCardId).toBe("retail_finance_tradeoff");
    expect(planning.evidencePlanId).toBe("placeholder_retail_finance_tradeoff");
    expect(planning.answerContractId).toBe("retail_tradeoff_framework");
    expect(planning.capabilityGapIds).toEqual(
      expect.arrayContaining([
        "brokerage_comparison",
        "cash_yield_products",
        "fund_tax_efficiency",
      ]),
    );
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the asset compare migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "If I have $5,000 for 10-15 years, should I prioritize VYM or SCHD, or something more growth-oriented like VOO or QQQ?",
      },
      {
        ...compareOutput,
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["VYM", "SCHD", "VOO", "QQQ"], compareMetrics: ["overlap"] },
        tool_bundles: ["core_market", "macro", "sentiment"],
      },
    );

    expect(planning.taskFamily).toBe("asset_compare");
    expect(planning.policyCardId).toBe("asset_compare");
    expect(planning.evidencePlanId).toBe("placeholder_asset_compare");
    expect(planning.answerContractId).toBe("asset_compare_tradeoff");
    expect(planning.commitmentMode).toBe("compare_tradeoffs");
    expect(planning.capabilityGapIds).toEqual(["etf_holdings_overlap"]);
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the single-asset decision migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Analyze NVDA and tell me whether to buy, wait, or avoid. Include the key risks and entry strategy.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["NVDA"] },
        tool_bundles: ["core_market"],
      },
    );

    expect(planning.taskFamily).toBe("single_asset_decision");
    expect(planning.policyCardId).toBe("single_asset_decision");
    expect(planning.evidencePlanId).toBe("placeholder_single_asset_decision");
    expect(planning.answerContractId).toBe("single_asset_decision");
    expect(planning.commitmentMode).toBe("decision");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("routes owned-share covered-call prompts to the options strategy slice", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I own 200 shares of Microsoft (MSFT) and it's been flat. How does selling covered calls work, and is it a good idea?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["MSFT"] },
        tool_bundles: ["core_market", "options"],
      },
    );

    expect(planning.taskFamily).toBe("options_strategy");
    expect(planning.policyCardId).toBe("options_strategy");
    expect(planning.answerContractId).toBe("options_strategy");
    expect(planning.commitmentMode).toBe("decision");
    expect(planning.behaviorMode).toBe("replacement_active");
    expect(planning.structuredCheckIds).toEqual([
      "required_evidence_present",
      "freshness_disclosed",
      "data_gap_disclosed",
    ]);
  });

  it("keeps covered-call prompts in options strategy even when earnings timing is mentioned", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "NVDA earnings are today. If I have DRAM at a $51 cost basis, what is the best covered call to sell right now?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["NVDA", "DRAM"] },
        tool_bundles: ["core_market", "options"],
      },
    );

    expect(planning.taskFamily).toBe("options_strategy");
    expect(planning.policyCardId).toBe("options_strategy");
  });

  it("keeps explicit put hedge prompts in options strategy", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I own 100 shares of NVDA. Should I hedge with puts next month?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["NVDA"] },
        tool_bundles: ["core_market", "options"],
      },
    );

    expect(planning.taskFamily).toBe("options_strategy");
    expect(planning.policyCardId).toBe("options_strategy");
  });

  it("keeps explicit options hedge prompts in options strategy when the hedge object is named", () => {
    const portfolioOptions = buildPlanningEnvelope(
      {
        ...input,
        text: "How should I hedge my portfolio with options?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "options"],
      },
    );
    const stockPuts = buildPlanningEnvelope(
      {
        ...input,
        text: "Should I use puts to hedge my NVDA position?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["NVDA"] },
        tool_bundles: ["core_market", "options"],
      },
    );

    expect(portfolioOptions.taskFamily).toBe("options_strategy");
    expect(stockPuts.taskFamily).toBe("options_strategy");
  });

  it("routes held-share downside-protection put prompts to options strategy after a minimal fallback route", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "I own 450 shares of AAPL and want downside protection through the next month. " +
          "How many puts should I consider and what tradeoffs matter?",
      },
      minimalFallbackOutput(["AAPL"]),
    );

    expect(planning.taskFamily).toBe("options_strategy");
    expect(planning.policyCardId).toBe("options_strategy");
    expect(planning.answerContractId).toBe("options_strategy");
    expect(planning.commitmentMode).toBe("decision");
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("recognizes held-share put protection across quantities and word order", () => {
    const protectionFirst = buildPlanningEnvelope(
      {
        ...input,
        text: "Downside protection with puts for my 120 shares of TSLA — what should I consider?",
      },
      minimalFallbackOutput(["TSLA"]),
    );
    const putsFirst = buildPlanningEnvelope(
      {
        ...input,
        text: "I have 300 shares of KO and want to know which puts provide protection over the next quarter.",
      },
      minimalFallbackOutput(["KO"]),
    );

    expect(protectionFirst.taskFamily).toBe("options_strategy");
    expect(protectionFirst.policyCardId).toBe("options_strategy");
    expect(putsFirst.taskFamily).toBe("options_strategy");
    expect(putsFirst.policyCardId).toBe("options_strategy");
  });

  it("keeps pure puts education and non-options portfolio protection out of options strategy", () => {
    const education = buildPlanningEnvelope(
      {
        ...input,
        text: "What are puts, and how do they provide downside protection?",
      },
      minimalFallbackOutput([]),
    );
    const conceptualOptions = buildPlanningEnvelope(
      {
        ...input,
        text: "What are protective puts and how do they work as options?",
      },
      minimalFallbackOutput([]),
    );
    const portfolioRisk = buildPlanningEnvelope(
      {
        ...input,
        text: "How should I protect my portfolio from downside risk without options?",
      },
      minimalFallbackOutput([]),
    );
    const verbPut = buildPlanningEnvelope(
      {
        ...input,
        text: "Where should I put my shares for downside protection?",
      },
      minimalFallbackOutput([]),
    );

    expect(education.taskFamily).not.toBe("options_strategy");
    expect(education.policyCardId).not.toBe("options_strategy");
    expect(conceptualOptions.taskFamily).toBe("concept_explainer");
    expect(conceptualOptions.policyCardId).toBe("concept_options_education");
    expect(portfolioRisk.taskFamily).toBe("portfolio_review");
    expect(verbPut.taskFamily).not.toBe("options_strategy");
    expect(verbPut.policyCardId).not.toBe("options_strategy");
  });

  it.each([
    "What are puts, and how do they provide downside protection?",
    "What are calls?",
    "What is a put?",
    "Explain puts",
    "How do puts work?",
  ])("gives the plain options question %j the options education policy", (text) => {
    expect(buildPlanningEnvelope({ ...input, text }, minimalFallbackOutput([]))).toMatchObject({
      taskFamily: "concept_explainer",
      policyCardId: "concept_options_education",
    });
  });

  it("does not read put or call as an option in other explanations", () => {
    for (const text of ["Explain how to put money to work", "What is a margin call?"]) {
      const planning = buildPlanningEnvelope({ ...input, text }, minimalFallbackOutput([]));
      expect(planning.policyCardId).not.toBe("concept_options_education");
    }
  });

  it("does not route generic macro hedge prompts to options strategy", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "For the next 6 months, should I use BTC or GLD as a macro hedge?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["BTC", "GLD"] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("macro_allocation_review");
    expect(planning.policyCardId).toBe("macro_allocation_review");
  });

  it("routes generic portfolio hedge prompts to portfolio review", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "How should I hedge my portfolio without giving up all the upside?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
  });

  it("runs the macro allocation migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Use current inflation, Fed funds, and market sentiment data to explain what matters most for a balanced U.S. portfolio right now.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro", "sentiment"],
      },
    );

    expect(planning.taskFamily).toBe("macro_allocation_review");
    expect(planning.policyCardId).toBe("macro_allocation_review");
    expect(planning.evidencePlanId).toBe("market_status");
    expect(planning.answerContractId).toBe("macro_allocation_review");
    expect(planning.commitmentMode).toBe("framework");
    expect(planning.capabilityGapIds).toEqual(
      expect.arrayContaining([
        "market_calendar",
        "forward_rate_probabilities",
        "sentiment_sample_depth",
      ]),
    );
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the options strategy migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "I own 100 shares of NVDA at a $500 cost basis. Should I sell covered calls around earnings?",
      },
      {
        ...compareOutput,
        routeKind: "workflow_dispatch",
        workflow: "options_screener",
        entities: { symbols: ["NVDA"] },
        tool_bundles: ["core_market", "options", "sentiment", "clarification"],
      },
    );

    expect(planning.taskFamily).toBe("options_strategy");
    expect(planning.policyCardId).toBe("options_strategy");
    expect(planning.evidencePlanId).toBe("placeholder_options_strategy");
    expect(planning.answerContractId).toBe("options_strategy");
    expect(planning.commitmentMode).toBe("decision");
    expect(planning.capabilityGapIds).toEqual([]);
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the portfolio review migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Critically evaluate a 60/40 portfolio for the next year. Do not build a new portfolio; just review the existing allocation.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro", "sentiment", "sec", "clarification"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_review");
    expect(planning.evidencePlanId).toBe("placeholder_portfolio_review");
    expect(planning.answerContractId).toBe("portfolio_review");
    expect(planning.commitmentMode).toBe("decision");
    expect(planning.capabilityGapIds).toEqual([]);
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("selects portfolio rebalance review policy for existing allocation rebalance prompts", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "I have a portfolio that is 55% S&P 500 index, 25% QQQ, 10% bonds, and 10% cash. " +
          "How should I rebalance to reduce concentration and set target bands?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
    expect(planning.evidencePlanId).toBe("placeholder_portfolio_review");
    expect(planning.answerContractId).toBe("portfolio_review");
    expect(planning.structuredCheckIds).toEqual(
      expect.arrayContaining(["assumption_disclosed", "target_bands_present"]),
    );
    expect(planning.capabilityGapIds).toContain("etf_holdings_overlap");
  });

  it("keeps portfolio rebalance ahead of incidental right-now wording", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "My portfolio is heavy on tech right now, about 45% tech, 25% S&P 500 ETFs, and 30% bonds. " +
          "Should I rebalance it?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
  });

  it("selects portfolio rebalance review for saved portfolio rate-exposure prompts", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "Does my current portfolio look too exposed if rates stay high for another year, " +
          "and what would you change first?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
    expect(planning.evidencePlanId).toBe("placeholder_portfolio_review");
  });

  it("keeps broad bond-rate mechanics in macro review instead of portfolio rebalance", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "How would falling rates change bond prices over the next year?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: [] },
        tool_bundles: ["macro"],
      },
    );

    expect(planning.taskFamily).toBe("macro_allocation_review");
    expect(planning.policyCardId).toBe("macro_allocation_review");
  });

  it("selects portfolio rebalance review for existing allocation growth-adjustment prompts", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "I have $50,000 in my Roth IRA. Currently, it's 70% VOO and 30% BND. " +
          "I'm 35 and want to be a bit more aggressive. What are good ways to adjust this for higher growth without going crazy on risk?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["VOO", "BND"] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_rebalance_review");
    expect(planning.answerContractId).toBe("portfolio_review");
  });

  it("reviews existing retirement target-date fund allocations before proposing replacements", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text:
          "I'm 40 and have about $150,000 in my 401k, mostly in a target-date fund. " +
          "I'm worried about inflation eating away at it. Should I look at other options to diversify or boost returns without taking crazy risks?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        route: "portfolio",
        workflow: "portfolio_builder",
        entities: { budget: 150000, riskProfile: "balanced", symbols: [] },
        tool_bundles: ["core_market", "macro"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.policyCardId).toBe("portfolio_review");
    expect(planning.answerContractId).toBe("portfolio_review");
  });

  it.each(["401k", "401(k)"])("reviews an existing retirement account written as %s", (account) => {
    const plan = (text: string, workflow: "portfolio_builder" | "general_finance_qa") =>
      buildPlanningEnvelope(
        { ...input, text },
        {
          ...compareOutput,
          routeKind: "agent_task",
          workflow,
          entities: { symbols: [] },
          tool_bundles: ["core_market"],
        },
      );

    expect(
      plan(
        `I have about $150,000 in my ${account}, mostly in index funds. I'm worried about inflation. Should I diversify?`,
        "portfolio_builder",
      ),
    ).toMatchObject({ taskFamily: "portfolio_review", behaviorMode: "replacement_active" });
    expect(plan(`Is my ${account} too risky?`, "general_finance_qa")).toMatchObject({
      taskFamily: "portfolio_review",
      policyCardId: "portfolio_rebalance_review",
    });
  });

  it("keeps explicit portfolio construction prompts on portfolio_build", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Build me a diversified $50k portfolio for a 5 year horizon.",
      },
      {
        ...compareOutput,
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [] },
        tool_bundles: ["core_market", "macro", "sentiment"],
      },
    );

    expect(planning.taskFamily).toBe("portfolio_build");
    expect(planning.policyCardId).toBe("portfolio_build");
  });

  it("runs the backtest review migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Backtest a simple moving average crossover on SPY over 1 year. What was the total return, max drawdown, and is the edge practical after costs?",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["SPY"] },
        tool_bundles: ["core_market", "options", "sentiment", "sec", "clarification"],
      },
    );

    expect(planning.taskFamily).toBe("backtest_review");
    expect(planning.policyCardId).toBe("backtest_review");
    expect(planning.evidencePlanId).toBe("placeholder_backtest_review");
    expect(planning.answerContractId).toBe("backtest_review");
    expect(planning.commitmentMode).toBe("framework");
    expect(planning.capabilityGapIds).toEqual([]);
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("runs the stateful tracking migration slice in replacement-active mode by default", () => {
    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Add AAPL to my watchlist with a $248 target.",
      },
      {
        ...compareOutput,
        routeKind: "agent_task",
        workflow: "watchlist_or_tracking",
        entities: { symbols: ["AAPL"] },
        tool_bundles: ["core_market", "clarification"],
      },
    );

    expect(planning.taskFamily).toBe("stateful_tracking_update");
    expect(planning.policyCardId).toBe("stateful_tracking_update");
    expect(planning.evidencePlanId).toBe("placeholder_stateful_tracking_update");
    expect(planning.answerContractId).toBe("stateful_tracking_update");
    expect(planning.commitmentMode).toBe("update_state");
    expect(planning.capabilityGapIds).toEqual([]);
    expect(planning.behaviorMode).toBe("replacement_active");
  });

  it("enriches deterministic router corrections without overriding them", () => {
    const corrected: RouterOutput = {
      ...compareOutput,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      tool_bundles: ["core_market", "macro"],
      diagnostics: [
        {
          code: "portfolio_evaluation_corrected_to_agent_task",
          message: "existing allocation review",
        },
      ],
    };

    const planning = buildPlanningEnvelope(
      {
        ...input,
        text: "Critically evaluate a 60/40 portfolio for the next year.",
      },
      corrected,
    );

    expect(planning.taskFamily).toBe("portfolio_review");
    expect(planning.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "planning_after_router_corrections",
      }),
    );
    expect(corrected.routeKind).toBe("agent_task");
    expect(corrected.workflow).toBe("general_finance_qa");
  });

  it("registers V1 capability gaps with stable descriptions", () => {
    expect(Object.keys(CAPABILITY_GAP_REGISTRY).sort()).toEqual([
      "brokerage_comparison",
      "cash_yield_products",
      "earnings_event_risk",
      "etf_holdings_overlap",
      "forward_rate_probabilities",
      "fund_tax_efficiency",
      "market_calendar",
      "sentiment_sample_depth",
    ]);
    expect(CAPABILITY_GAP_REGISTRY.market_calendar.v1Status).toBe("classified_gap");
    expect(CAPABILITY_GAP_REGISTRY.cash_yield_products.specialistCompetitive).toBe(false);
  });
});
