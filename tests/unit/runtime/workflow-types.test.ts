import { describe, expect, it } from "vitest";
import {
  createWorkflowRun,
  isValidStepTransition,
  transitionStepStatus,
} from "../../../src/runtime/workflow-types.js";

describe("isValidStepTransition", () => {
  it.each([
    ["pending", "running", true],
    ["pending", "skipped", true],
    ["running", "completed", true],
    ["running", "failed", true],
    ["running", "skipped", true],
    ["completed", "running", false],
    ["failed", "running", false],
    ["skipped", "running", false],
    ["pending", "completed", false],
  ] as const)("%s → %s is %s", (from, to, valid) => {
    expect(isValidStepTransition(from, to)).toBe(valid);
  });
});

describe("transitionStepStatus", () => {
  it("returns new status on valid transition", () => {
    expect(transitionStepStatus("pending", "running")).toBe("running");
    expect(transitionStepStatus("running", "completed")).toBe("completed");
  });

  it("throws on invalid transition", () => {
    expect(() => transitionStepStatus("completed", "running")).toThrow(
      "Invalid step transition: completed → running",
    );
  });
});

describe("createWorkflowRun", () => {
  it("creates a run with all steps in pending state", () => {
    const run = createWorkflowRun("run-1", "portfolio_builder", [
      {
        stepType: "fetch_data",
        description: "Fetch market data",
        requiredInputs: ["symbols"],
        expectedOutputs: ["quotes"],
        skippable: false,
      },
      {
        stepType: "rank",
        description: "Rank candidates",
        requiredInputs: ["quotes"],
        expectedOutputs: ["rankings"],
        skippable: false,
      },
    ]);

    expect(run.runId).toBe("run-1");
    expect(run.workflowType).toBe("portfolio_builder");
    expect(run.steps).toHaveLength(2);
    expect(run.steps[0].status).toBe("pending");
    expect(run.steps[1].status).toBe("pending");
    expect(run.currentStepIndex).toBe(0);
    expect(run.status).toBe("pending");
    expect(run.stepOutputs.size).toBe(0);
  });
});
