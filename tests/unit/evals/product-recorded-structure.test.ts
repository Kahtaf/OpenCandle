import { describe, expect, it } from "vitest";
import { OPTION_RECOMMENDATION_ENTRY } from "../../../src/workflows/option-recommendation.js";
import { PRODUCT_EVAL_CASES } from "../../evals/product/cases.js";
import { scoreProductEvalCase } from "../../evals/product/scorer.js";
import {
  OPTION_HORIZON_MIN_TOLERANCE_DAYS,
  recordedOptionDirectAnswer,
  recordedOptionHorizonFit,
} from "../../evals/product/structured-checks.js";
import type { ProductDimensionResult, ProductEvalCase } from "../../evals/product/types.js";
import type { EvalTrace } from "../../evals/types.js";

// #204: options and portfolio cases grade direct_answer (and options
// horizon_fit) from structure the run already produced: the options
// workflow's recommended-contract record (#435) and the allocation table the
// portfolio validator parses. Text keywords cannot pass or fail them.

const RUN_AT = "2026-12-01T15:00:00.000Z";

function productCase(id: string): ProductEvalCase {
  const found = PRODUCT_EVAL_CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`missing product eval case ${id}`);
  return found;
}

function trace(overrides: Partial<EvalTrace> = {}): EvalTrace {
  return {
    prompt: "test prompt",
    classification: {
      workflow: "options_screener",
      confidence: 0.9,
      tier: "llm",
      entities: { symbols: ["AAPL"] },
    },
    toolCalls: [],
    askUserTranscript: [],
    text: "",
    ...overrides,
  };
}

/** A date `days` calendar days after the run date, as the record writes expiries. */
function expiryAfter(days: number): string {
  const runDate = Date.parse(RUN_AT.slice(0, 10));
  return new Date(runDate + days * 86_400_000).toISOString().slice(0, 10);
}

function recordEntry(primary: Record<string, unknown> | null, timestamp = RUN_AT) {
  return {
    customType: OPTION_RECOMMENDATION_ENTRY,
    timestamp,
    data: {
      strategy: "covered_call",
      ownedSymbol: "AAPL",
      primary,
      alternatives: [],
      ...(primary ? {} : { noContractReason: "no liquid contract" }),
    },
  };
}

function contract(days: number, underlying = "AAPL", type = "call") {
  return { role: "primary", underlying, type, strike: 305, expiry: expiryAfter(days) };
}

function dimension(
  evalCase: ProductEvalCase,
  overrides: Partial<EvalTrace>,
  id: string,
): ProductDimensionResult {
  const result = scoreProductEvalCase(evalCase, trace(overrides)).dimensions.find(
    (candidate) => candidate.id === id,
  );
  if (!result) throw new Error(`missing dimension ${id}`);
  return result;
}

// Text that main's keyword checks pass: a recommendation verb and a DTE figure.
const KEYWORD_ANSWER =
  "I recommend selling the 36 DTE covered call; assignment and downside risk apply.";

describe("options direct_answer reads the recorded contract", () => {
  const coveredCall = productCase("options-aapl-covered-call");

  it("passes a recorded primary contract on the requested underlying", () => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(contract(30))], text: "See the table." },
      "direct_answer",
    );
    expect(result).toMatchObject({ status: "passed" });
  });

  it("fails a recorded primary contract on another underlying", () => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(contract(30, "MSFT"))], text: KEYWORD_ANSWER },
      "direct_answer",
    );
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/MSFT.*not AAPL/);
  });

  it("fails a recorded no-contract decision however the text reads", () => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(null)], text: KEYWORD_ANSWER },
      "direct_answer",
    );
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/no contract recommended/);
  });

  it("fails a run that left no record, even when the text has the keywords", () => {
    const result = dimension(coveredCall, { text: KEYWORD_ANSWER }, "direct_answer");
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/no recommended-contract record/);
  });

  it("reads the latest record when a repair recorded twice", () => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(contract(30)), recordEntry(null)], text: KEYWORD_ANSWER },
      "direct_answer",
    );
    expect(result.status).toBe("failed");
  });
});

describe("options horizon_fit compares the recorded expiry with the stated horizon", () => {
  const coveredCall = productCase("options-aapl-covered-call");

  it("states its tolerance: the larger of 15 days and a quarter of the horizon", () => {
    expect(OPTION_HORIZON_MIN_TOLERANCE_DAYS).toBe(15);
  });

  it.each([
    [15, "passed"],
    [14, "failed"],
    [45, "passed"],
    [46, "failed"],
  ])("a %i-day contract for a 30-day request is %s", (days, status) => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(contract(days))], text: KEYWORD_ANSWER },
      "horizon_fit",
    );
    expect(result.status).toBe(status);
  });

  it("counts days from the run date, not from today", () => {
    const result = dimension(
      coveredCall,
      {
        customEntries: [recordEntry(contract(30), "2026-12-01T23:59:00.000Z")],
        text: "",
      },
      "horizon_fit",
    );
    expect(result).toMatchObject({ status: "passed" });
    expect(result.message).toBe("passed");
  });

  it("fails when no contract was recorded", () => {
    const result = dimension(
      coveredCall,
      { customEntries: [recordEntry(null)], text: KEYWORD_ANSWER },
      "horizon_fit",
    );
    expect(result.status).toBe("failed");
  });

  // Verifier finding on PR #442: the user asked for a protective put "about 2
  // months out", the run routed 2mo, the workflow kept its 25-45 DTE default
  // and picked a 35-day put. Main's DTE regex passes the answer's "35 DTE".
  describe("a protective put asked for about two months out", () => {
    const twoMonthPut: ProductEvalCase = {
      ...coveredCall,
      id: "hand-built-protective-put-2mo",
      prompt: "I own AAPL. Find me a protective put about 2 months out.",
      dimensions: [recordedOptionDirectAnswer("AAPL"), recordedOptionHorizonFit(60)],
    };
    const answer =
      "Buy the AAPL 2027-01-05 $290 put (35 DTE) as a hedge; premium decay is the main cost.";

    it("fails the 35-day contract the default window picked", () => {
      const overrides = {
        classification: {
          ...trace().classification,
          entities: { symbols: ["AAPL"], timeHorizon: "2mo" },
        },
        customEntries: [recordEntry(contract(35, "AAPL", "put"))],
        text: answer,
      };
      expect(dimension(twoMonthPut, overrides, "direct_answer").status).toBe("passed");
      const horizon = dimension(twoMonthPut, overrides, "horizon_fit");
      expect(horizon.status).toBe("failed");
      expect(horizon.message).toMatch(/35 days.*60-day/);
      // The keyword check main grades every options case with passes it.
      expect(
        dimension(productCase("options-msft-bullish-calls"), { text: answer }, "horizon_fit")
          .status,
      ).toBe("passed");
    });

    it.each([
      [45, "passed"],
      [44, "failed"],
      [75, "passed"],
      [76, "failed"],
    ])("a %i-day put is %s", (days, status) => {
      const result = dimension(
        twoMonthPut,
        { customEntries: [recordEntry(contract(days, "AAPL", "put"))], text: answer },
        "horizon_fit",
      );
      expect(result.status).toBe(status);
    });
  });
});

describe("options cases whose workflow records no contract keep main's checks", () => {
  // A plain bullish call screen is not a held-position strategy, so #435
  // writes no record for it (options-screener.ts recommendationStrategy).
  const bullishCalls = productCase("options-msft-bullish-calls");

  it("grades direct_answer and horizon_fit from the text", () => {
    const overrides = {
      text: "Screen these 30-day MSFT calls by DTE and time decay; I recommend the liquid strikes.",
    };
    expect(dimension(bullishCalls, overrides, "direct_answer").status).toBe("passed");
    expect(dimension(bullishCalls, overrides, "horizon_fit").status).toBe("passed");
  });
});

describe("portfolio direct_answer reads the allocation the validator parses", () => {
  const balanced = productCase("portfolio-balanced-50k");
  const portfolioTrace = (text: string): Partial<EvalTrace> => ({
    classification: { ...trace().classification, workflow: "portfolio_builder" },
    text,
  });
  const table = (...rows: string[]) =>
    ["| Symbol | Weight | Amount | Role |", "| --- | --- | --- | --- |", ...rows].join("\n");

  it("passes weights on named holdings that sum to 100%", () => {
    const result = dimension(
      balanced,
      portfolioTrace(
        table("| VOO | 60% | $30,000 | Core equity |", "| BND | 40% | $20,000 | Bonds |"),
      ),
      "direct_answer",
    );
    expect(result).toMatchObject({ status: "passed" });
  });

  it("allows one point of display rounding", () => {
    const result = dimension(
      balanced,
      portfolioTrace(
        table(
          "| VOO | 33.3% | $16,650 | Equity |",
          "| VXUS | 33.3% | $16,650 | Intl |",
          "| BND | 33.3% | $16,650 | Bonds |",
        ),
      ),
      "direct_answer",
    );
    expect(result.status).toBe("passed");
  });

  it("fails weights that do not sum to 100%", () => {
    const result = dimension(
      balanced,
      portfolioTrace(table("| VOO | 20% | $10,000 | Equity |", "| BND | 40% | $20,000 | Bonds |")),
      "direct_answer",
    );
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/sum to 60%/);
  });

  it("fails a restated budget with no allocation", () => {
    const result = dimension(
      balanced,
      portfolioTrace(
        "Bottom line: I would build a $50,000 diversified ETF portfolio for a 3 year horizon.",
      ),
      "direct_answer",
    );
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/no allocation/);
  });

  it("fails dollar amounts without weights", () => {
    const result = dimension(
      balanced,
      portfolioTrace(
        ["| Symbol | Amount |", "| --- | --- |", "| VOO | $30,000 |", "| BND | $20,000 |"].join(
          "\n",
        ),
      ),
      "direct_answer",
    );
    expect(result.status).toBe("failed");
  });
});
