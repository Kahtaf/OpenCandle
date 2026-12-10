import { describe, expect, it, vi } from "vitest";
import { runEvalSuiteCase } from "../../evals/eval-suite.js";
import { runEvalCase } from "../../evals/runner.js";
import type { EvalCase, EvalCaseResult, EvalTrace } from "../../evals/types.js";
import { type EvalUsage, NOT_MEASURED, type UsageSidecarEntry } from "../../evals/usage.js";

// Only the live agent harness is replaced; the real scoring and usage
// recording run.
vi.mock("../../evals/runner.js", () => ({ runEvalCase: vi.fn() }));

const SPENT: EvalUsage = {
  measured: true,
  inputTokens: 1_000,
  outputTokens: 100,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 1_100,
  costUsd: 0.002,
};
const ROUTED: EvalUsage = { ...SPENT, inputTokens: 200, totalTokens: 300, costUsd: 0.0004 };

const TRACE: EvalTrace = {
  prompt: "quote AAPL",
  classification: { workflow: "general_finance_qa", confidence: 1, tier: "rule", entities: {} },
  toolCalls: [{ name: "get_stock_quote", args: { symbol: "AAPL" } }],
  askUserTranscript: [],
  text: "AAPL is $1.",
};

const CASE: EvalCase = {
  name: "quote",
  tier: "always",
  prompt: "quote AAPL",
  assertions: { requiredTools: ["get_stock_quote"] },
};

describe("cases suite usage", () => {
  it("records each case's session usage, and a case that threw as not measured", async () => {
    const usage: UsageSidecarEntry[] = [];
    const results: EvalCaseResult[] = [];
    vi.mocked(runEvalCase).mockImplementationOnce(async (_case, options) => {
      options?.onUsage?.({ total: SPENT, router: ROUTED });
      return TRACE;
    });
    await runEvalSuiteCase(CASE, { threshold: 0.5, usage }, results);

    vi.mocked(runEvalCase).mockRejectedValueOnce(new Error("session crashed"));
    await expect(
      runEvalSuiteCase({ ...CASE, name: "crashes" }, { threshold: 0.5, usage }, results),
    ).rejects.toThrow("session crashed");

    expect(usage).toEqual([
      { id: "quote", usage: SPENT, router: ROUTED },
      { id: "crashes", usage: NOT_MEASURED },
    ]);
  });
});
