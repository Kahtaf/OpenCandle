import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { StockBondSplit } from "../../../src/routing/types.js";
import {
  captureToolEvidence,
  type PromptValidationContext,
} from "../../../src/runtime/prompt-step.js";
import {
  measureAllocationRows,
  type PortfolioOutputConstraints,
  validatePortfolioOutput,
} from "../../../src/workflows/portfolio-output-validation.js";
import type { EvalTrace, LayerDetail } from "../types.js";

/**
 * Bounds on the final allocation's stock share, measured from the asset mix
 * each holding's quote reported. They encode what the case's risk profile
 * means for the allocation, so a draft that only names the profile fails.
 */
/**
 * Most of the allocation a stock-share bound may leave without asset-mix
 * evidence. The product's own validator gives such holdings the benefit of the
 * doubt; this scorer cannot, or a table with no evidence passes any bound.
 */
const MAX_UNMEASURED_PCT = 5;

export interface PortfolioAllocationAssertion {
  maxStockSharePct?: number;
  minStockSharePct?: number;
}

/**
 * Check the final allocation table the way the workflow's own validator reads
 * it, against the constraints the dispatched workflow resolved: row count,
 * single-position cap, weights summing to 100%, and any requested split.
 * Then hold the stock share to the case's bounds. Past MAX_UNMEASURED_PCT of
 * holdings with no asset-mix evidence, both bounds fail; below it, a bound
 * fails only when no reading of those holdings meets it.
 */
export function scorePortfolioAllocation(
  trace: EvalTrace,
  assertion: PortfolioAllocationAssertion,
): LayerDetail {
  const constraints = resolvedPortfolioConstraints(trace);
  if (!constraints) {
    return fail(["no dispatched portfolio_builder workflow with resolved constraints"]);
  }
  const context = traceValidationContext(trace);
  const issues = validatePortfolioOutput(trace.text, constraints, context);

  const rows = measureAllocationRows(trace.text, context);
  let stocks = 0;
  let unclassified = 0;
  const unclassifiedSymbols: string[] = [];
  for (const row of rows) {
    if (row.assetMix) stocks += (row.percent * row.assetMix.stocks) / 100;
    else {
      unclassified += row.percent;
      unclassifiedSymbols.push(row.symbol);
    }
  }
  const share = `stock share ${pct(stocks)}${
    unclassified > 0 ? ` (plus ${pct(unclassified)} without asset-mix evidence)` : ""
  }`;
  const bounded =
    assertion.maxStockSharePct !== undefined || assertion.minStockSharePct !== undefined;
  if (bounded && unclassified > MAX_UNMEASURED_PCT + 0.001) {
    issues.push(
      `stock share not measurable: ${pct(unclassified)} of the allocation (${unclassifiedSymbols.join(
        ", ",
      )}) has no asset-mix evidence`,
    );
  }
  if (assertion.maxStockSharePct !== undefined && stocks > assertion.maxStockSharePct + 0.001) {
    issues.push(`${share} is above the ${pct(assertion.maxStockSharePct)} bound`);
  }
  if (
    assertion.minStockSharePct !== undefined &&
    stocks + unclassified < assertion.minStockSharePct - 0.001
  ) {
    issues.push(`${share} is below the ${pct(assertion.minStockSharePct)} bound`);
  }

  if (issues.length > 0) return fail(issues);
  return { passed: true, score: 1, message: `Allocation table checks passed (${share})` };
}

function fail(issues: string[]): LayerDetail {
  return { passed: false, score: 0, message: issues.join("; ") };
}

function pct(value: number): string {
  return `${Number(value.toFixed(1))}%`;
}

/** The constraints the last dispatched portfolio_builder workflow resolved. */
function resolvedPortfolioConstraints(trace: EvalTrace): PortfolioOutputConstraints | undefined {
  const entry = [...(trace.customEntries ?? [])]
    .reverse()
    .find(
      (candidate) =>
        candidate.customType === "opencandle-workflow" &&
        isRecord(candidate.data) &&
        candidate.data.workflow === "portfolio_builder",
    );
  const resolved =
    isRecord(entry?.data) && isRecord(entry.data.resolved) ? entry.data.resolved : {};
  const { positionCount, maxSinglePositionPct, stockBondSplit } = resolved;
  if (typeof positionCount !== "number" || typeof maxSinglePositionPct !== "number") {
    return undefined;
  }
  return {
    positionCount,
    maxSinglePositionPct,
    ...(isRecord(stockBondSplit)
      ? { stockBondSplit: stockBondSplit as unknown as StockBondSplit }
      : {}),
  };
}

/**
 * The run's tool calls as the workflow runtime captures them, so the scorer
 * reads holdings, prices, and asset mixes exactly as the validator does.
 */
export function traceValidationContext(trace: EvalTrace): PromptValidationContext {
  const entries = trace.toolCalls.flatMap((call, index) => {
    const result = isRecord(call.result) ? call.result : {};
    return [
      {
        type: "message",
        timestamp: "",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: `eval-${index}`, name: call.name, arguments: call.args },
          ],
        },
      },
      {
        type: "message",
        timestamp: "",
        message: {
          role: "toolResult",
          toolCallId: `eval-${index}`,
          toolName: call.name,
          content: result.content,
          details: result.details,
          isError: call.isError === true,
        },
      },
    ];
  });
  return {
    stepType: "synthesize",
    currentEvidence: [],
    priorEvidence: captureToolEvidence(entries as unknown as SessionEntry[]),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
