import { quoteSymbolKey } from "../../../src/runtime/quote-freshness.js";
import { measureAllocationRows } from "../../../src/workflows/portfolio-output-validation.js";
import { latestRecommendationRecord } from "../prompt-policy-assertions.js";
import { traceValidationContext } from "../scorers/portfolio-allocation.js";
import type { ProductEvalDimension } from "./types.js";

// #204: dimensions graded from structure a run already produces, not from
// answer wording. A record the model self-reports for the eval was tried and
// rejected (PR #442): only records the product writes for its own use count.

/**
 * A recorded contract fits a stated horizon when its days to expiry are within
 * the larger of OPTION_HORIZON_MIN_TOLERANCE_DAYS and this share of the horizon.
 * For a 30-day request that is 15-45 days, which holds the workflow's own
 * 25-45 day default; for about two months (60 days) it is 45-75 days.
 */
export const OPTION_HORIZON_MIN_TOLERANCE_DAYS = 15;
const OPTION_HORIZON_TOLERANCE_SHARE = 0.25;

/** Display rounding a final allocation's weights may carry off 100%. */
const ALLOCATION_SUM_TOLERANCE_PCT = 1;

const DAY_MS = 86_400_000;

/**
 * direct_answer for an options case whose workflow records the contract it
 * recommends (held-position strategies, #435): a recorded primary contract on
 * the requested underlying is the commitment. A recorded no-contract decision
 * or a missing record fails, whatever the answer says.
 */
export function recordedOptionDirectAnswer(symbol: string): ProductEvalDimension {
  return {
    id: "direct_answer",
    description: `Commits to a recorded primary contract on ${symbol}.`,
    requiredTraceChecks: [
      {
        name: "recorded primary contract",
        failure: ({ trace }) => {
          const record = latestRecommendationRecord(trace);
          if (!record) return "the answer left no recommended-contract record";
          if (!record.primary) {
            return `recorded no contract recommended${record.noContractReason ? ` (${record.noContractReason})` : ""}`;
          }
          return quoteSymbolKey(record.primary.underlying) === quoteSymbolKey(symbol)
            ? undefined
            : `recorded primary contract is on ${record.primary.underlying}, not ${symbol}`;
        },
      },
    ],
    mandatory: true,
  };
}

/**
 * horizon_fit for the same cases: the recorded primary contract's days to
 * expiry, counted from the date the record was written, must sit within the
 * stated tolerance of the case's horizon.
 */
export function recordedOptionHorizonFit(horizonDays: number): ProductEvalDimension {
  const tolerance = Math.max(
    OPTION_HORIZON_MIN_TOLERANCE_DAYS,
    Math.round(horizonDays * OPTION_HORIZON_TOLERANCE_SHARE),
  );
  return {
    id: "horizon_fit",
    description: `Recorded contract expires within ${tolerance} days of the ${horizonDays}-day horizon.`,
    requiredTraceChecks: [
      {
        name: "recorded expiry fits the horizon",
        failure: ({ trace }) => {
          const record = latestRecommendationRecord(trace);
          const primary = record?.primary;
          if (!record || !primary) return "no recorded contract to date";
          const runDate = Date.parse(record.recordedAt.slice(0, 10));
          const daysToExpiry = Math.round((Date.parse(primary.expiry) - runDate) / DAY_MS);
          if (!Number.isFinite(daysToExpiry)) {
            return `cannot date expiry ${primary.expiry} from the record`;
          }
          return Math.abs(daysToExpiry - horizonDays) <= tolerance
            ? undefined
            : `expires in ${daysToExpiry} days, outside ${tolerance} days of the ${horizonDays}-day horizon`;
        },
      },
    ],
    mandatory: true,
  };
}

/**
 * direct_answer for a portfolio case: the allocation rows the portfolio
 * validator parses from the answer (production parser, same tool evidence),
 * with weights on named holdings summing to 100%. A restated budget has no
 * rows and fails.
 */
export const portfolioAllocationDirectAnswer: ProductEvalDimension = {
  id: "direct_answer",
  description: "Commits to weights on named holdings that sum to 100%.",
  requiredTraceChecks: [
    {
      name: "allocation table",
      failure: ({ trace }, text) => {
        const rows = measureAllocationRows(text, traceValidationContext(trace));
        if (rows.length === 0) return "no allocation rows with a holding and a weight";
        const total = rows.reduce((sum, row) => sum + row.percent, 0);
        return Math.abs(total - 100) <= ALLOCATION_SUM_TOLERANCE_PCT
          ? undefined
          : `weights sum to ${Number(total.toFixed(2))}%, not 100%`;
      },
    },
  ],
  mandatory: true,
};
