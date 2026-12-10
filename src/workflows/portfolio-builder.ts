import { buildPortfolioPrompt } from "../prompts/workflow-prompts.js";
import { riskLookbackInstruction } from "../routing/horizon.js";
import { portfolioUniverse } from "../routing/portfolio-universe.js";
import type { PortfolioSlots, SlotResolution } from "../routing/types.js";
import type { WorkflowDefinition } from "../runtime/prompt-step.js";
import { promptStep } from "../runtime/prompt-step.js";
import {
  createPortfolioEvidenceValidation,
  createPortfolioOutputValidation,
  stockBondSplitConstraint,
} from "./portfolio-output-validation.js";

export function buildPortfolioWorkflowDefinition(
  resolution: SlotResolution<PortfolioSlots>,
): WorkflowDefinition {
  const s = resolution.resolved;
  const allocationConstraintsAreCompatible = s.positionCount * s.maxSinglePositionPct >= 100;
  const split = s.stockBondSplit ? stockBondSplitConstraint(s.stockBondSplit) : undefined;
  const cryptoDisclosure = holdsCrypto(s.assetScope)
    ? "\n- If the table holds any cryptocurrency, put a crypto risk disclosure above the allocation table, right after the Bottom line, in one sentence: the crypto share of the portfolio and the drawdown or volatility the tools returned for the coins."
    : "";
  const riskReviewPrompt = `Now review the risk and diversification of the selected candidates, then propose a risk-appropriate draft allocation:
${riskReviewSteps(s)}
5. Preserve the hard asset scope "${s.assetScope}" for every replacement.
6. Propose a draft allocation with exactly ${s.positionCount} positions, keep every allocation at or below ${s.maxSinglePositionPct}%,${split ? ` hold ${split},` : ""} and make the allocations sum to 100%.
7. Confirm the draft allocation fits a ${s.riskProfile} risk profile for a ${s.timeHorizon} investment horizon.`;

  return {
    workflowType: "portfolio_builder",
    steps: [
      promptStep(
        "fetch_candidates",
        "Fetch market data and select candidates",
        buildPortfolioPrompt(resolution),
        {
          requiredInputs: ["symbols"],
          expectedOutputs: ["candidate_positions"],
          outputValidation: createPortfolioEvidenceValidation({
            step: "fetch_candidates",
            assetScope: s.assetScope,
          }),
        },
      ),
      promptStep("risk_review", "Review risk and diversification", riskReviewPrompt, {
        // Non-skippable so a failed evidence guard fails the run instead of
        // silently advancing to synthesis without any risk evidence.
        skippable: false,
        requiredInputs: ["candidate_positions"],
        expectedOutputs: ["risk_assessment"],
        outputValidation: createPortfolioEvidenceValidation({
          step: "risk_review",
          assetScope: s.assetScope,
        }),
      }),
      promptStep(
        "synthesize",
        "Present final portfolio draft",
        `Present the final portfolio draft as a structured summary:
- Start with "Bottom line:" and directly state the portfolio you would build for the user.
- State all assumptions at the top, naming the budget ($${s.budget.toLocaleString("en-US")}), risk profile (${s.riskProfile}), time horizon (${s.timeHorizon}), position count (${s.positionCount}), and asset scope (${s.assetScope}), and which parameters were defaults vs user-specified vs saved preferences. Preserve the source attribution established in the earlier assumptions disclosure (user-specified, saved preference, prior context, or default) for each named parameter; do not relabel sources.
- Treat these as hard final constraints: asset scope "${s.assetScope}", exactly ${s.positionCount} positions, no position above ${s.maxSinglePositionPct}%,${split ? ` ${split},` : ""} and allocations summing to 100%.
- If those constraints are mathematically incompatible, say so explicitly instead of violating one. Otherwise, verify the final table satisfies each constraint before presenting it.
- Commit to the allocation: concrete percentages per position, not ranges.
- Present an allocation table: symbol, allocation %, dollar amount ($${s.budget.toLocaleString("en-US")} total), current price used, estimated shares, role, and one-line analyst rationale per position.
- Add a brief "Why this fits the horizon" summary explaining the growth/stability tradeoff for the ${s.timeHorizon} horizon.
- Include overall portfolio risk summary: the volatility and drawdown the risk tools returned for the holdings (state no portfolio-level figure the tools did not return), diversification quality, largest single risk. State an invalidation condition for the draft.${cryptoDisclosure}
- Include implementation notes: rebalance cadence, low-cost/liquid implementation, and tax/account caveats where relevant.
- Suggest what to change for more growth or more safety.

Length constraints:
- Max 1 sentence of rationale per position in the allocation table; do not paste company descriptions or issuer background.
- Risk summary: max 3 bullet points.
- Implementation notes: max 3 bullets.
- Growth/safety suggestions: max 2 bullet points each.
- Keep total response under 40 lines.`,
        {
          requiredInputs: ["risk_assessment"],
          expectedOutputs: ["portfolio_summary"],
          ...(allocationConstraintsAreCompatible
            ? {
                outputValidation: createPortfolioOutputValidation(
                  {
                    positionCount: s.positionCount,
                    maxSinglePositionPct: s.maxSinglePositionPct,
                    stockBondSplit: s.stockBondSplit,
                  },
                  s.assetScope,
                ),
              }
            : {}),
        },
      ),
    ],
  };
}

/** Steps 1 to 4 of the risk review: the risk tools each asset universe may use. */
function riskReviewSteps(s: PortfolioSlots): string {
  switch (portfolioUniverse(s.assetScope)) {
    case "stocks_and_crypto":
      return `${riskLookbackInstruction(s.timeHorizon)}
1. For each selected stock candidate, use analyze_risk for volatility and max drawdown. Use analyze_correlation only across the stock positions.
2. For each cryptocurrency candidate, use get_crypto_history with its canonical CoinGecko id to assess the available dated volatility and drawdown evidence. Do not send cryptocurrencies to stock-only risk or correlation tools.
3. Assess stock/crypto diversification from the available evidence and disclose that a cross-asset correlation matrix is unavailable instead of inventing one.
4. If any candidate's risk evidence undermines its intended role, lower its allocation, replace it with an eligible role-equivalent candidate, or explicitly justify why it remains.`;
    case "etfs_and_crypto":
      return `${riskLookbackInstruction(s.timeHorizon)}
1. For each selected fund candidate, use analyze_risk for volatility and max drawdown. Use analyze_correlation only across the fund positions.
2. For each cryptocurrency candidate, use get_crypto_history with its canonical CoinGecko id to assess the available dated volatility and drawdown evidence. Do not send cryptocurrencies to stock-only risk or correlation tools.
3. Assess fund/crypto diversification from the available evidence and disclose that a cross-asset correlation matrix is unavailable instead of inventing one.
4. If any candidate's risk evidence undermines its intended role, lower its allocation, replace it with an eligible role-equivalent candidate, or explicitly justify why it remains.`;
    case "crypto_only":
      return `1. For each cryptocurrency candidate, use get_crypto_history with its canonical CoinGecko id to assess the available dated volatility and drawdown evidence. Do not send cryptocurrencies to stock-only risk or correlation tools.
2. Disclose that a correlation matrix across the cryptocurrencies is unavailable instead of inventing one.
3. Assess diversification across the cryptocurrencies from the available evidence.
4. If any candidate's risk evidence undermines its intended role, lower its allocation, replace it with an eligible role-equivalent candidate, or explicitly justify why it remains.`;
    case "stocks_only":
    case "stocks_and_etfs":
    case "fund_building_blocks":
    case "open":
      return `${riskLookbackInstruction(s.timeHorizon)}
1. Use analyze_correlation across all ${s.positionCount} selected candidates to check for concentration risk.
2. Use analyze_risk on each selected candidate for volatility and max drawdown.
3. If correlation is too high (>0.7 between any pair), suggest a role-equivalent replacement to improve diversification.
4. If any candidate's risk metrics undermine its intended role, lower its allocation, replace it with a role-equivalent candidate, or explicitly justify why it remains.`;
  }
}

/** Whether a portfolio in this scope can hold cryptocurrency. */
function holdsCrypto(assetScope: string): boolean {
  const universe = portfolioUniverse(assetScope);
  return (
    universe === "crypto_only" ||
    universe === "stocks_and_crypto" ||
    universe === "etfs_and_crypto" ||
    assetScope.toLowerCase().includes("crypto")
  );
}
