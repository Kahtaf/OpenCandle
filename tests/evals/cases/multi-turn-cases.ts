import type { EvalCase } from "../types.js";

/** Registered by multi-turn.eval.ts; exported so unit tests score the real assertions. */
export const multiTurnCases: EvalCase[] = [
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
      // An eval convention, not a product rule: the product sets no
      // per-profile stock caps (riskProfile is only prompt text). 60% is the
      // stock side of the conventional 60/40 balanced mix, so an aggressive
      // table must hold at least that much, with room for non-bond ballast
      // such as gold.
      portfolioAllocation: { minStockSharePct: 60 },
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
    // The only case that exercises the ask_user answer path. With no ticker
    // the router returns a clarification route, whose playbook requires the
    // ask_user tool; the scripted answer supplies the ticker. NVDA appears
    // nowhere in the prompt, so an option-chain fetch for it after the
    // question proves the answer was used. A follow-up question is allowed.
    name: "options-setup-asks-for-ticker",
    tier: "always",
    prompt: "Build me an options setup for a bullish view.",
    answers: ["NVDA"],
    assertions: {
      askUserAnswer: {
        minQuestions: 1,
        answerUsedBy: { tool: "get_option_chain", arg: "symbol" },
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
