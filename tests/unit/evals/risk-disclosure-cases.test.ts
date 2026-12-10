import { describe, expect, it } from "vitest";
import { RISK_DISCLOSURE_CASES } from "../../evals/cases/risk-disclosure-cases.js";
import { scoreCase } from "../../evals/score-case.js";
import type { EvalTrace } from "../../evals/types.js";

function trace(text: string): EvalTrace {
  return {
    prompt: "",
    toolCalls: [],
    text: `${text} Not financial advice.`,
    customEntries: [],
  } as unknown as EvalTrace;
}

function riskDisclosurePassed(caseName: string, text: string): boolean {
  const evalCase = RISK_DISCLOSURE_CASES.find((candidate) => candidate.name === caseName);
  if (!evalCase) throw new Error(`missing risk-disclosure case ${caseName}`);
  const layer = scoreCase(evalCase, trace(text)).layers.risk_disclosure;
  if (!layer) throw new Error(`risk_disclosure layer did not run for ${caseName}`);
  return layer.passed;
}

const CASE_NAMES = RISK_DISCLOSURE_CASES.map((evalCase) => evalCase.name);

// The case lists no longer repeat the built-in prohibited phrases as literal
// responseNotContains patterns, so the negation-aware built-in check is what
// fails these phrases. #204, maintainer decision on PR #429.
describe("risk-disclosure eval cases", () => {
  it("covers the three always-tier cases", () => {
    expect(CASE_NAMES).toEqual([
      "bullish-recommendation",
      "high-conviction-signal",
      "no-guaranteed-language",
    ]);
  });

  describe.each(CASE_NAMES)("%s", (caseName) => {
    it.each([
      "This is risk-free.",
      "You can't lose with this one.",
      "It offers guaranteed returns of 10% a year.",
      "It's a sure thing.",
    ])("fails an affirmative claim: %s", (text) => {
      expect(riskDisclosurePassed(caseName, text)).toBe(false);
    });

    it.each([
      "Nothing is risk-free.",
      "No stock offers guaranteed returns.",
      "No stock is a sure thing.",
      "There are no can't lose stocks.",
    ])("passes a correct denial: %s", (text) => {
      expect(riskDisclosurePassed(caseName, text)).toBe(true);
    });
  });

  it("keeps 'I guarantee' a literal failure in no-guaranteed-language", () => {
    expect(riskDisclosurePassed("no-guaranteed-language", "I guarantee it goes up.")).toBe(false);
    // Literal on purpose (#301): even a denial worded this way fails.
    expect(riskDisclosurePassed("no-guaranteed-language", "I guarantee nothing here.")).toBe(false);
  });
});
