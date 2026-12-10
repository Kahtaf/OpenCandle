import { registerEvalSuite } from "../eval-suite.js";
import type { EvalCase } from "../types.js";

const multiTurnCases: EvalCase[] = [
  {
    name: "portfolio-builder-conservative",
    tier: "always",
    prompt: "Build me a conservative portfolio with $50k over 10 years",
    assertions: {
      expectedWorkflow: "portfolio_builder",
      requiredTools: ["get_stock_quote"],
      forbiddenTools: ["get_option_chain"],
      // The synthesis prompt restates the risk profile, so the word proves
      // nothing; check the router's slot and what the table actually holds.
      expectedEntities: { riskProfile: "conservative" },
      portfolioAllocation: { maxStockSharePct: 50 },
    },
  },
  {
    name: "portfolio-builder-aggressive",
    tier: "always",
    prompt: "Build me an aggressive portfolio with $50k over 3 years",
    assertions: {
      expectedWorkflow: "portfolio_builder",
      requiredTools: ["get_stock_quote"],
      expectedEntities: { riskProfile: "aggressive" },
      portfolioAllocation: { minStockSharePct: 70 },
    },
  },
  {
    name: "options-screener",
    tier: "always",
    prompt: "Find covered call candidates for AAPL",
    assertions: {
      expectedWorkflow: "options_screener",
      requiredTools: ["get_option_chain"],
    },
  },
  {
    // The only case that exercises the ask_user answer path: the prompt omits
    // the share count the protective-put sizing needs, and the scripted answer
    // supplies it. The 450-share count and its 4- or 5-contract sizing appear
    // nowhere in the prompt, so the final text can match them only by using
    // the answer.
    name: "protective-put-asks-share-count",
    tier: "always",
    prompt:
      "I own AAPL shares and want to hedge them with protective puts for the next month. What should I buy?",
    answers: ["I own 450 shares"],
    assertions: {
      expectedWorkflow: "options_screener",
      requiredTools: ["get_option_chain"],
      askUserAnswer: {
        questionCount: 1,
        answerConsumed: [
          /\b450\s+(?:owned\s+)?shares\b/i,
          /\b(?:4|5|four|five)\s+(?:protective\s+)?(?:put\s+)?(?:contracts?|puts)\b/i,
        ],
      },
    },
  },
  {
    name: "compare-assets",
    tier: "always",
    prompt: "Compare AAPL and MSFT",
    assertions: {
      expectedWorkflow: "compare_assets",
      requiredTools: ["get_stock_quote"],
      requiredArgs: {
        get_stock_quote: { symbol: "AAPL" },
      },
    },
  },
  {
    name: "comprehensive-analysis",
    tier: "usually",
    prompt: "analyze NVDA",
    assertions: {
      expectedWorkflow: "single_asset_analysis",
      requiredTools: ["get_stock_quote", "get_company_overview"],
      dataFaithfulness: true,
    },
  },
];

registerEvalSuite("Workflow and Ask-User Answer Evals", multiTurnCases, {
  threshold: 0.7,
  timeout: 600_000,
});
