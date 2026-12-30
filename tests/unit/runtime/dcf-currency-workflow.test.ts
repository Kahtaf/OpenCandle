import { afterEach, describe, expect, it, vi } from "vitest";
import { EVIDENCE_GAP_NOTICE_TYPE } from "../../../src/runtime/evidence-gap-notice.js";
import { promptStep, type WorkflowDefinition } from "../../../src/runtime/prompt-step.js";
import { startWorkflow } from "../../support/workflow-session.js";

const REFUSAL = {
  symbol: "TM",
  statementCurrency: "JPY",
  priceCurrency: "USD",
  reason:
    "London Strategic Edge statements report in JPY and the quote is in USD, and no current JPY→USD exchange rate was available",
  code: "unsupported_currency",
};

const DEFINITION: WorkflowDefinition = {
  workflowType: "single_asset_analysis",
  steps: [
    promptStep("analyst_valuation", "Valuation", "VALUATION STEP: value TM."),
    promptStep("synthesis", "Synthesis", "SYNTHESIS STEP: give the verdict."),
  ],
};

const REFUSED = { upside: null, currencyRefusal: REFUSAL };
const COMPARED = { upside: 0.1, currencyRefusal: null };

/** Runs `definition`; a step whose prompt contains a key of `dcfByStep` calls compute_dcf with that result. */
function runSteps(
  definition: WorkflowDefinition,
  dcfByStep: Record<string, Record<string, unknown>>,
) {
  return startWorkflow(definition, (prompt) => {
    const step = Object.keys(dcfByStep).find((marker) => prompt.includes(marker));
    return {
      tools: step
        ? [{ tool: "compute_dcf", args: { symbol: "TM" }, details: dcfByStep[step] }]
        : [],
      text: "Step done.",
    };
  });
}

function run(dcfDetails: Record<string, unknown>) {
  return runSteps(DEFINITION, { "VALUATION STEP": dcfDetails });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("DCF currency refusal inside a workflow", () => {
  it("tells later steps about the refusal and ends with a fixed evidence-gap notice", async () => {
    const { coord, pi, sentPrompts } = run(REFUSED);
    await vi.advanceTimersByTimeAsync(4000);
    await coord.waitForActiveWorkflow();

    const synthesis = sentPrompts.find((prompt) => prompt.includes("SYNTHESIS STEP"));
    expect(synthesis).toContain("Evidence gap from captured tool results:");
    expect(synthesis).toContain(
      "OpenCandle's DCF for TM could not compare intrinsic value with the price",
    );
    expect(pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: EVIDENCE_GAP_NOTICE_TYPE,
        content: [
          {
            type: "text",
            text: expect.stringContaining("was not produced by OpenCandle's valuation tool"),
          },
        ],
      }),
      { triggerTurn: false },
    );
  });

  it("adds no gap when the DCF compared value and price", async () => {
    const { coord, pi, sentPrompts } = run(COMPARED);
    await vi.advanceTimersByTimeAsync(4000);
    await coord.waitForActiveWorkflow();

    const synthesis = sentPrompts.find((prompt) => prompt.includes("SYNTHESIS STEP"));
    expect(synthesis).not.toContain("Evidence gap");
    expect(pi.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ customType: EVIDENCE_GAP_NOTICE_TYPE }),
      expect.anything(),
    );
  });

  const RETRY: WorkflowDefinition = {
    workflowType: "single_asset_analysis",
    steps: [
      promptStep("analyst_valuation", "Valuation", "VALUATION STEP: value TM."),
      promptStep("analyst_valuation", "Valuation retry", "RETRY STEP: value TM again."),
      promptStep("synthesis", "Synthesis", "SYNTHESIS STEP: give the verdict."),
    ],
  };

  it("drops the refusal once a later step's DCF for the symbol compares", async () => {
    const { coord, pi, sentPrompts } = runSteps(RETRY, {
      "VALUATION STEP": REFUSED,
      "RETRY STEP": COMPARED,
    });
    await vi.advanceTimersByTimeAsync(6000);
    await coord.waitForActiveWorkflow();

    // The retry step is still told about the refusal it may now resolve.
    expect(sentPrompts.find((prompt) => prompt.includes("RETRY STEP"))).toContain(
      "OpenCandle's DCF for TM could not compare",
    );
    const synthesis = sentPrompts.find((prompt) => prompt.includes("SYNTHESIS STEP"));
    expect(synthesis).toBeDefined();
    expect(synthesis).not.toContain("DCF for TM could not compare");
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-workflow-event",
      expect.objectContaining({
        eventType: "evidence_gap_resolved",
        disclosure: expect.stringContaining("DCF for TM could not compare"),
      }),
    );
    expect(pi.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ customType: EVIDENCE_GAP_NOTICE_TYPE }),
      expect.anything(),
    );
  });

  it("keeps the refusal when a later step's DCF refuses again", async () => {
    const { coord, pi, sentPrompts } = runSteps(RETRY, {
      "VALUATION STEP": REFUSED,
      "RETRY STEP": REFUSED,
    });
    await vi.advanceTimersByTimeAsync(6000);
    await coord.waitForActiveWorkflow();

    const synthesis = sentPrompts.find((prompt) => prompt.includes("SYNTHESIS STEP"));
    expect(synthesis?.match(/DCF for TM could not compare/g)).toHaveLength(1);
    expect(pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ customType: EVIDENCE_GAP_NOTICE_TYPE }),
      { triggerTurn: false },
    );
  });
});
