import { PRODUCT_EVAL_CASES } from "../evals/product/cases.js";
import { scoreProductEvalCase } from "../evals/product/scorer.js";
import type { ProductEvalCase, ProductEvalCaseResult } from "../evals/product/types.js";
import type { EvalTrace } from "../evals/types.js";

export function productCase(id: string): ProductEvalCase {
  const found = PRODUCT_EVAL_CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`missing product eval case ${id}`);
  return found;
}

/** An answered six-month AAPL and MSFT comparison that called no tools. */
export function evalTrace(overrides: Partial<EvalTrace> = {}): EvalTrace {
  return {
    prompt: "test prompt",
    classification: {
      workflow: "compare_assets",
      confidence: 0.9,
      tier: "llm",
      entities: { symbols: ["AAPL", "MSFT"], timeHorizon: "6mo" },
    },
    toolCalls: [],
    askUserTranscript: [],
    text: "",
    ...overrides,
  };
}

export function dimensionOf(result: ProductEvalCaseResult, id: string) {
  const found = result.dimensions.find((dimension) => dimension.id === id);
  if (!found) throw new Error(`dimension ${id} not scored for ${result.id}`);
  return found;
}

/** Scores the trace against a product case and returns one dimension of the result. */
export function dimension(
  evalCase: ProductEvalCase | string,
  overrides: Partial<EvalTrace>,
  id: string,
) {
  const found = typeof evalCase === "string" ? productCase(evalCase) : evalCase;
  return dimensionOf(scoreProductEvalCase(found, evalTrace(overrides)), id);
}
