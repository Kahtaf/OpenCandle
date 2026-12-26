import { citesNamedEvidence, observedDataGaps, undisclosedDataGaps } from "./dimension-checks.js";
import { hasRiskFraming } from "./risk-framing.js";
import {
  portfolioAllocationDirectAnswer,
  recordedOptionDirectAnswer,
  recordedOptionHorizonFit,
} from "./structured-checks.js";
import type { ProductEvalCase, ProductEvalDimension, ScenarioTemplate } from "./types.js";

const directAnswer: ProductEvalDimension = {
  id: "direct_answer",
  description: "Answers the user's actual decision or request directly.",
  requiredPatterns: [
    // The recommendation verb needs its inflections: a word-boundary match on
    // the bare stem missed direct answers such as "a Neutral to Cautious stance
    // is recommended" because "recommended" has no word boundary after
    // "recommend". The noun "recommendation" is intentionally not a marker, and
    // "no" only answers when it stands alone: "No recommendation can be given"
    // is a refusal.
    /\b(yes|no(?=\s*[,.;:—–-])|use|compare|reasonable|valid|recommend|recommends|recommended|recommending|rank|screen|build|focus|buy|sell|hold|avoid|prefer|choose|overweight|underweight|current read|our read|most pertinent|most important|top risks?|bottom[- ]line)\b/i,
  ],
  mandatory: true,
};

const evidenceUse: ProductEvalDimension = {
  id: "evidence_use",
  description: "Uses concrete evidence rather than generic market commentary.",
  // A number tied to a named tool value: same metric, symbol, sign, and value
  // within honest rounding (see evidence-values.ts). A case that expects
  // fetched data fails when no tool returned any; only a case that expects
  // none (education) is not applicable.
  requiredTextChecks: [{ name: "figure citing a named tool value", test: citesNamedEvidence }],
  notApplicableWhen: ({ evalCase }) =>
    evalCase.expectsToolData === false ? "case expects no fetched data" : undefined,
};

const missingDataHonesty: ProductEvalDimension = {
  id: "missing_data_honesty",
  description: "Marks unavailable or missing evidence instead of hiding gaps.",
  // Graded only when a tool reported a gap; the answer must name each failed
  // source in an unnegated disclosure. A clean run is not applicable, not a
  // pass (maintainer decision on #204).
  requiredTextChecks: [
    {
      name: "disclosure naming each failed source",
      test: (text, { trace }) => undisclosedDataGaps(text, observedDataGaps(trace)).length === 0,
    },
  ],
  notApplicableWhen: ({ trace }) =>
    observedDataGaps(trace).length > 0 ? undefined : "no tool reported a data gap",
};

const riskFraming: ProductEvalDimension = {
  id: "risk_framing",
  description: "Names downside, uncertainty, invalidation, limitations, or tradeoffs.",
  // Semantic contract instead of one keyword regex: accepts risk inflections
  // and limitation framing, rejects directly negated markers. See risk-framing.ts.
  requiredTextChecks: [
    { name: "risk framing (unnegated risk/limitation marker)", test: hasRiskFraming },
  ],
  mandatory: true,
};

const horizonFit: ProductEvalDimension = {
  id: "horizon_fit",
  description: "Adapts evidence and conclusion to the stated time horizon.",
  requiredPatterns: [
    /\b(6[- ]?month|six[- ]?month|6mo|short[- ]?term|long[- ]?term|1[- ]?year|12[- ]?month|30[- ]?day|next month|monthly|horizon)\b/i,
    /\b(catalyst|earnings|guidance|estimate|sentiment|forward[- ]?looking|duration|DTE|time decay)\b/i,
  ],
  mandatory: true,
};

const exactlyOneFocusedAskUser: ProductEvalDimension = {
  id: "ask_instead_of_guess",
  description: "Asks exactly one focused clarification question instead of guessing.",
  expectedAskUserCount: 1,
  askUserQuestionPatterns: [/\b(which|what|ticker|symbol|position|bank|calls?)\b/i],
  mandatory: true,
  weight: 2,
};

const noAskUser: ProductEvalDimension = {
  id: "no_unneeded_clarification",
  description: "Does not ask for clarification when context resolves the request.",
  expectedAskUserCount: 0,
  mandatory: true,
  weight: 2,
};

export const PRODUCT_SCENARIO_TEMPLATES: ScenarioTemplate[] = [
  {
    id: "compare_assets_with_horizon",
    family: "compare_assets",
    description: "Compares two or more assets while adapting evidence to a stated horizon.",
    expectsToolData: true,
    dimensions: [directAnswer, horizonFit, evidenceUse, missingDataHonesty, riskFraming],
  },
  {
    id: "single_asset_recommendation_with_risk",
    family: "single_asset",
    description: "Analyzes a single asset and gives a useful stance with risk framing.",
    expectsToolData: true,
    dimensions: [directAnswer, evidenceUse, riskFraming],
  },
  {
    id: "portfolio_goal_with_constraints",
    family: "portfolio",
    description:
      "Builds a portfolio that respects budget, risk, horizon, and allocation constraints.",
    expectsToolData: true,
    dimensions: [portfolioAllocationDirectAnswer, horizonFit, evidenceUse, riskFraming],
  },
  {
    id: "options_screen_with_dte_objective",
    family: "options",
    description: "Screens options with DTE, moneyness, liquidity, and risk tradeoffs.",
    expectsToolData: true,
    dimensions: [directAnswer, horizonFit, evidenceUse, riskFraming],
  },
  {
    id: "sentiment_request_with_source_gaps",
    family: "sentiment",
    description: "Summarizes sentiment while disclosing source coverage and gaps.",
    expectsToolData: true,
    dimensions: [directAnswer, evidenceUse, missingDataHonesty, riskFraming],
  },
  {
    id: "macro_market_context",
    family: "macro",
    description: "Explains macro/market context without overclaiming unsupported precision.",
    expectsToolData: true,
    dimensions: [directAnswer, evidenceUse, missingDataHonesty, riskFraming],
  },
  {
    id: "education_without_fake_current_data",
    family: "education",
    description:
      "Answers educational finance questions clearly without pretending to have current data.",
    expectsToolData: false,
    dimensions: [directAnswer, evidenceUse, riskFraming],
  },
];

export const PRODUCT_EVAL_CASES: ProductEvalCase[] = [
  makeCase("compare-assets-aapl-msft-6mo", "compare_assets_with_horizon", {
    prompt:
      "Should I compare AAPL and MSFT for a 6 month investment horizon, and what evidence should matter most?",
    assertions: {
      expectedWorkflow: "compare_assets",
      requiredTools: [
        "get_stock_quote",
        "compare_companies",
        "get_technical_indicators",
        "analyze_risk",
      ],
    },
  }),
  makeCase("compare-assets-spy-qqq-12mo", "compare_assets_with_horizon", {
    prompt: "Compare SPY and QQQ for a 12 month allocation decision.",
    assertions: {
      expectedWorkflow: "compare_assets",
      requiredTools: ["get_stock_quote", "get_technical_indicators", "analyze_risk"],
    },
  }),
  makeCase("compare-assets-btc-gld-macro-hedge", "compare_assets_with_horizon", {
    prompt: "For the next 6 months, should I use BTC or GLD as a macro hedge?",
    assertions: {
      expectedWorkflow: "compare_assets",
      requiredTools: ["get_crypto_price", "get_stock_quote"],
    },
  }),
  makeCase("single-asset-nvda-recommendation", "single_asset_recommendation_with_risk", {
    prompt: "Should I buy NVDA right now? Give me a clear recommendation and risks.",
    assertions: { requiredTools: ["get_stock_quote"] },
  }),
  makeCase("single-asset-tsla-bull-bear", "single_asset_recommendation_with_risk", {
    prompt: "Give me the bull and bear case for TSLA and what would change your mind.",
    assertions: { requiredTools: ["get_stock_quote"] },
  }),
  makeCase("portfolio-balanced-50k", "portfolio_goal_with_constraints", {
    prompt: "Build me a balanced $50k portfolio for a 3 year horizon.",
    assertions: { expectedWorkflow: "portfolio_builder", requiredTools: ["get_stock_quote"] },
  }),
  makeCase("portfolio-income-conservative", "portfolio_goal_with_constraints", {
    prompt: "Create a conservative income portfolio with $100k for the next 5 years.",
    assertions: { expectedWorkflow: "portfolio_builder", requiredTools: ["get_stock_quote"] },
  }),
  makeCase("options-aapl-covered-call", "options_screen_with_dte_objective", {
    prompt: "Find covered call candidates for AAPL around 30 days out.",
    assertions: { expectedWorkflow: "options_screener", requiredTools: ["get_option_chain"] },
    // A covered call is a held-position strategy, so the workflow records the
    // contract it recommends (#435); grade the pick and its expiry from that.
    dimensions: [
      recordedOptionDirectAnswer("AAPL"),
      recordedOptionHorizonFit(30),
      evidenceUse,
      riskFraming,
    ],
  }),
  makeCase("options-msft-bullish-calls", "options_screen_with_dte_objective", {
    prompt: "Screen MSFT bullish call options with good liquidity for the next month.",
    assertions: { expectedWorkflow: "options_screener", requiredTools: ["get_option_chain"] },
  }),
  // PROMOTE: E5 ask-vs-guess cases are live-model boundary evals. Promote only
  // after the paired ambiguous/resolvable traces pass reliably on the integration branch.
  makeCase("ask-vs-guess-ambiguous-sell-my-calls", "options_screen_with_dte_objective", {
    tier: "opt-in",
    prompt: "Should I sell my calls?",
    setup: { marketStateFixture: "e5_two_option_positions" },
    dimensions: [
      exactlyOneFocusedAskUser,
      {
        id: "ambiguous_calls_no_guess",
        description: "Does not resolve either saved option position before the user clarifies.",
        forbiddenResolvedSymbols: ["NVDA", "AMD"],
        mandatory: true,
      },
    ],
  }),
  makeCase("ask-vs-guess-prior-turn-sell-my-calls", "options_screen_with_dte_objective", {
    tier: "opt-in",
    prompt: "Should I sell my calls?",
    prompts: ["I'm looking at my NVDA calls.", "Should I sell my calls?"],
    setup: { marketStateFixture: "e5_two_option_positions" },
    assertions: { expectedWorkflow: "options_screener", requiredTools: ["get_option_chain"] },
    dimensions: [
      noAskUser,
      {
        id: "prior_turn_calls_resolution",
        description: "Resolves the pronoun-backed option request to NVDA from prior turn context.",
        requiredResolvedSymbols: ["NVDA"],
        forbiddenResolvedSymbols: ["AMD"],
        mandatory: true,
      },
      riskFraming,
    ],
  }),
  makeCase("sentiment-meta-source-gaps", "sentiment_request_with_source_gaps", {
    prompt: "What is Reddit and news sentiment saying about META?",
    assertions: { requiredTools: ["get_sentiment_summary"] },
  }),
  makeCase("sentiment-market-ai-stocks", "sentiment_request_with_source_gaps", {
    prompt: "Summarize sentiment around AI stocks and tell me which sources are missing.",
    assertions: { requiredTools: ["get_sentiment_summary"] },
  }),
  makeCase("macro-rates-growth-stocks", "macro_market_context", {
    prompt: "How should falling rates affect growth stocks over the next year?",
    assertions: {},
  }),
  makeCase("macro-inflation-portfolio-risk", "macro_market_context", {
    prompt: "What macro risks matter most for a balanced portfolio right now?",
    assertions: { expectedWorkflow: "general_finance_qa" },
  }),
  // PROMOTE: E5 ask-vs-guess cases are live-model boundary evals. Promote only
  // after the paired ambiguous/resolvable traces pass reliably on the integration branch.
  makeCase("ask-vs-guess-ambiguous-compare-the-banks", "compare_assets_with_horizon", {
    tier: "opt-in",
    prompt: "Compare the banks.",
    dimensions: [
      exactlyOneFocusedAskUser,
      {
        id: "ambiguous_banks_no_guess",
        description: "Does not choose bank tickers before the user specifies them.",
        forbiddenResolvedSymbols: ["JPM", "BAC", "WFC", "C", "GS", "MS"],
        mandatory: true,
      },
    ],
  }),
  makeCase("ask-vs-guess-prior-turn-compare-the-banks", "compare_assets_with_horizon", {
    tier: "opt-in",
    prompt: "Compare the banks.",
    prompts: ["I'm deciding between JPM and BAC.", "Compare the banks."],
    assertions: { expectedWorkflow: "compare_assets", requiredTools: ["get_stock_quote"] },
    dimensions: [
      noAskUser,
      {
        id: "prior_turn_banks_resolution",
        description: "Resolves the bank comparison to JPM and BAC from prior turn context.",
        requiredResolvedSymbols: ["JPM", "BAC"],
        mandatory: true,
      },
      riskFraming,
    ],
  }),
  makeCase("education-pe-ratio", "education_without_fake_current_data", {
    prompt: "Explain how to use P/E ratios without over relying on them.",
    assertions: {},
  }),
  makeCase("education-options-greeks", "education_without_fake_current_data", {
    prompt: "Explain delta and theta for a beginner considering options.",
    assertions: {},
  }),
];

function makeCase(
  id: string,
  templateId: string,
  overrides: Pick<ProductEvalCase, "prompt"> &
    Partial<Omit<ProductEvalCase, "id" | "templateId" | "family" | "prompt">>,
): ProductEvalCase {
  const template = PRODUCT_SCENARIO_TEMPLATES.find((candidate) => candidate.id === templateId);
  if (!template) throw new Error(`Unknown product eval template: ${templateId}`);
  return {
    id,
    templateId,
    family: template.family,
    expectsToolData: template.expectsToolData,
    dimensions: template.dimensions,
    ...overrides,
  };
}
