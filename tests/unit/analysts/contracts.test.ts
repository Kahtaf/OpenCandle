import { describe, expect, it } from "vitest";
import { isAnalystSplit } from "../../../src/analysts/contracts.js";
import type { AnalystOutput } from "../../../src/runtime/workflow-types.js";

describe("isAnalystSplit", () => {
  function makeOutput(signal: "BUY" | "HOLD" | "SELL"): AnalystOutput {
    return { role: "test", signal, conviction: 5, thesis: "", evidence: [] };
  }

  it("returns false for consensus (all BUY)", () => {
    const outputs = [makeOutput("BUY"), makeOutput("BUY"), makeOutput("BUY")];
    expect(isAnalystSplit(outputs)).toBe(false);
  });

  it("returns true for split (BUY+SELL)", () => {
    const outputs = [makeOutput("BUY"), makeOutput("SELL"), makeOutput("HOLD")];
    expect(isAnalystSplit(outputs)).toBe(true);
  });
});
