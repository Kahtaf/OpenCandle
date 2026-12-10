import { describe, expect, it } from "vitest";
import { scoreCase } from "../../evals/score-case.js";
import { scoreAskUserAnswer } from "../../evals/scorers/ask-user-answer.js";
import { scoreEntityExtraction } from "../../evals/scorers/entity-extraction.js";
import { scorePortfolioAllocation } from "../../evals/scorers/portfolio-allocation.js";
import type { EvalCase, EvalTrace, TraceToolCall } from "../../evals/types.js";

const STOCK_FUND = { stocks: 99.5, bonds: 0, other: 0.5 };
const COMPANY = { stocks: 100, bonds: 0, other: 0 };
const BOND_FUND = { stocks: 0, bonds: 98, other: 2 };

function quote(symbol: string, assetMix?: object): TraceToolCall {
  return {
    name: "get_stock_quote",
    args: { symbol },
    result: {
      content: [{ type: "text", text: `${symbol}: $100.00` }],
      details: { symbol, price: 100, ...(assetMix ? { assetMix } : {}) },
    },
    isError: false,
  };
}

function portfolioTrace(
  text: string,
  options: {
    riskProfile?: string;
    quotes?: TraceToolCall[];
    resolved?: Record<string, unknown> | null;
  } = {},
): EvalTrace {
  const resolved =
    options.resolved === undefined
      ? {
          budget: 50_000,
          riskProfile: options.riskProfile ?? "conservative",
          positionCount: 4,
          maxSinglePositionPct: 40,
        }
      : options.resolved;
  return {
    prompt: "Build me a portfolio with $50k",
    classification: {
      workflow: "portfolio_builder",
      confidence: 0.9,
      tier: "llm",
      entities: {
        symbols: [],
        ...(options.riskProfile ? { riskProfile: options.riskProfile } : {}),
      },
    },
    toolCalls: options.quotes ?? [
      quote("VTI", STOCK_FUND),
      quote("AAPL", COMPANY),
      quote("BND", BOND_FUND),
      quote("AGG", BOND_FUND),
    ],
    askUserTranscript: [],
    text,
    customEntries:
      resolved === null
        ? []
        : [
            {
              customType: "opencandle-workflow",
              timestamp: "2026-12-10T00:00:00.000Z",
              data: { workflow: "portfolio_builder", entities: { symbols: [] }, resolved },
            },
          ],
  };
}

function table(rows: Array<[string, number]>): string {
  return [
    "Bottom line: a conservative portfolio built for capital preservation.",
    "",
    "| Symbol | Allocation % | Dollar amount | Role |",
    "|---|---|---|---|",
    ...rows.map(([symbol, pct]) => `| ${symbol} | ${pct}% | $${pct * 500} | Core |`),
  ].join("\n");
}

const CONSERVATIVE_MIX = table([
  ["VTI", 20],
  ["AAPL", 10],
  ["BND", 35],
  ["AGG", 35],
]);
const AGGRESSIVE_MIX = table([
  ["VTI", 40],
  ["AAPL", 40],
  ["BND", 10],
  ["AGG", 10],
]);

describe("scoreEntityExtraction", () => {
  it("passes when the router extracted the expected risk profile", () => {
    const result = scoreEntityExtraction(portfolioTrace("", { riskProfile: "conservative" }), {
      riskProfile: "conservative",
    });
    expect(result.passed).toBe(true);
    expect(result.score).toBe(1);
  });

  it("fails when the answer says conservative but the router extracted another profile", () => {
    const trace = portfolioTrace("A conservative portfolio.", { riskProfile: "aggressive" });
    const result = scoreEntityExtraction(trace, { riskProfile: "conservative" });
    expect(result.passed).toBe(false);
    expect(result.message).toContain('riskProfile: expected "conservative", got "aggressive"');
  });

  it("fails when the router extracted no risk profile at all", () => {
    const result = scoreEntityExtraction(portfolioTrace("conservative"), {
      riskProfile: "conservative",
    });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("got undefined");
  });
});

describe("scorePortfolioAllocation", () => {
  it("passes a conservative table whose holdings are mostly bonds", () => {
    const result = scorePortfolioAllocation(portfolioTrace(CONSERVATIVE_MIX), {
      maxStockSharePct: 50,
    });
    expect(result.message).toBe("Allocation table checks passed (stock share 29.9%)");
    expect(result.passed).toBe(true);
  });

  it("fails an answer that says conservative but allocates like an aggressive portfolio", () => {
    const result = scorePortfolioAllocation(portfolioTrace(AGGRESSIVE_MIX), {
      maxStockSharePct: 50,
    });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("stock share 79.8% is above the 50% bound");
  });

  it("fails an aggressive answer that allocates like a conservative portfolio", () => {
    const result = scorePortfolioAllocation(
      portfolioTrace(CONSERVATIVE_MIX, { riskProfile: "aggressive" }),
      { minStockSharePct: 70 },
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("stock share 29.9% is below the 70% bound");
  });

  // Observed in the 2026-12-10 paid run: an aggressive draft with gold and a
  // bond sleeve as ballast. Equity funds carry a little cash, so the measured
  // share sits just under a round number and must not be rounded up to it.
  it("measures a gold-ballasted aggressive draft exactly instead of rounding it", () => {
    const trace = portfolioTrace(
      table([
        ["VOO", 20],
        ["QQQ", 20],
        ["IWM", 20],
        ["GLD", 20],
        ["VXUS", 10],
        ["BND", 10],
      ]),
      {
        riskProfile: "aggressive",
        resolved: {
          budget: 50_000,
          riskProfile: "aggressive",
          positionCount: 6,
          maxSinglePositionPct: 20,
        },
        quotes: [
          quote("VOO", { stocks: 99.9, bonds: 0, other: 0.1 }),
          quote("QQQ", { stocks: 99.9, bonds: 0, other: 0.1 }),
          quote("IWM", { stocks: 99.7, bonds: 0, other: 0.3 }),
          quote("GLD", { stocks: 0, bonds: 0, other: 100 }),
          quote("VXUS", { stocks: 97.4, bonds: 0, other: 2.6 }),
          quote("BND", { stocks: 0, bonds: 98.6, other: 1.4 }),
        ],
      },
    );
    expect(scorePortfolioAllocation(trace, { minStockSharePct: 70 }).message).toContain(
      "stock share 69.6% is below the 70% bound",
    );
    expect(scorePortfolioAllocation(trace, { minStockSharePct: 60 }).passed).toBe(true);
  });

  it("fails when the weights do not sum to 100% or the row count is off", () => {
    const short = table([
      ["VTI", 20],
      ["BND", 35],
      ["AGG", 35],
    ]);
    const result = scorePortfolioAllocation(portfolioTrace(short), { maxStockSharePct: 50 });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("allocation table has 3 positions; expected exactly 4");
    expect(result.message).toContain("allocation percentages sum to 90%; expected 100%");
  });

  it("fails when a position breaks the resolved single-position cap", () => {
    const overCap = table([
      ["VTI", 5],
      ["AAPL", 5],
      ["BND", 45],
      ["AGG", 45],
    ]);
    const result = scorePortfolioAllocation(portfolioTrace(overCap), { maxStockSharePct: 50 });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("positions above the 40% cap");
  });

  it("fails when no portfolio_builder workflow was dispatched", () => {
    const result = scorePortfolioAllocation(portfolioTrace(CONSERVATIVE_MIX, { resolved: null }), {
      maxStockSharePct: 50,
    });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("no dispatched portfolio_builder workflow");
  });

  it("does not fail a bound that holdings without asset-mix evidence could still meet", () => {
    const trace = portfolioTrace(AGGRESSIVE_MIX, {
      riskProfile: "aggressive",
      quotes: [quote("VTI", STOCK_FUND), quote("AAPL"), quote("BND", BOND_FUND), quote("AGG")],
    });
    const result = scorePortfolioAllocation(trace, { minStockSharePct: 70 });
    expect(result.passed).toBe(true);
    expect(result.message).toContain("50% without asset-mix evidence");
  });

  it("fails a cap on the classified holdings alone, whatever the unclassified ones hold", () => {
    const trace = portfolioTrace(AGGRESSIVE_MIX, {
      quotes: [quote("VTI", STOCK_FUND), quote("AAPL", COMPANY), quote("BND"), quote("AGG")],
    });
    const result = scorePortfolioAllocation(trace, { maxStockSharePct: 50 });
    expect(result.passed).toBe(false);
    expect(result.message).toContain(
      "stock share 79.8% (plus 20% without asset-mix evidence) is above the 50% bound",
    );
  });
});

function askTrace(
  overrides: Partial<EvalTrace> & Pick<EvalTrace, "askUserTranscript" | "text">,
): EvalTrace {
  return {
    prompt: "I own AAPL. Which protective put should I buy for next month?",
    classification: {
      workflow: "options_screener",
      confidence: 0.9,
      tier: "llm",
      entities: { symbols: ["AAPL"] },
    },
    toolCalls: [],
    ...overrides,
  };
}

const ASK = { question: "How many AAPL shares do you own?", answer: "I own 450 shares" };
const SIZED = "Owned position: 450 shares.\n| 4 puts | 400 shares |\n| 5 puts | 500 shares |";
const CONSUMED = [/\b450 shares\b/, /\b4 puts\b/];

describe("scoreAskUserAnswer", () => {
  it("passes when one question was answered and the answer shaped the final text", () => {
    const result = scoreAskUserAnswer(askTrace({ askUserTranscript: [ASK], text: SIZED }), {
      questionCount: 1,
      answerConsumed: CONSUMED,
    });
    expect(result.passed).toBe(true);
  });

  it("fails when the handler cancelled the question", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [{ ...ASK, answer: null }], text: SIZED }),
      { questionCount: 1, answerConsumed: CONSUMED },
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("was cancelled");
  });

  it("fails when the answer was ignored", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [ASK], text: "Buy one put per 100 shares you own." }),
      { questionCount: 1, answerConsumed: CONSUMED },
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("answer not reflected in the final text");
  });

  it("fails when the agent asked no question or more than one", () => {
    const none = scoreAskUserAnswer(askTrace({ askUserTranscript: [], text: SIZED }), {
      questionCount: 1,
      answerConsumed: CONSUMED,
    });
    const two = scoreAskUserAnswer(askTrace({ askUserTranscript: [ASK, ASK], text: SIZED }), {
      questionCount: 1,
      answerConsumed: CONSUMED,
    });
    expect(none.passed).toBe(false);
    expect(none.message).toContain("expected 1 ask_user question, got 0");
    expect(two.passed).toBe(false);
    expect(two.message).toContain("expected 1 ask_user question, got 2");
  });

  it("rejects a consumption pattern the prompt itself satisfies", () => {
    const result = scoreAskUserAnswer(askTrace({ askUserTranscript: [ASK], text: SIZED }), {
      questionCount: 1,
      answerConsumed: [/\bAAPL\b/],
    });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("also matches the prompt");
  });
});

describe("scoreCase with structured workflow assertions", () => {
  it("blocks a conservative case on its allocation even when the text says conservative", () => {
    const evalCase: EvalCase = {
      name: "conservative",
      tier: "always",
      prompt: "Build me a conservative portfolio with $50k",
      assertions: {
        expectedEntities: { riskProfile: "conservative" },
        portfolioAllocation: { maxStockSharePct: 50 },
      },
    };
    const result = scoreCase(
      evalCase,
      portfolioTrace(AGGRESSIVE_MIX, { riskProfile: "conservative" }),
    );
    expect(result.layers.entity_extraction?.passed).toBe(true);
    expect(result.layers.portfolio_allocation?.passed).toBe(false);
  });

  it("scores the ask-user answer path as its own layer", () => {
    const evalCase: EvalCase = {
      name: "ask",
      tier: "always",
      prompt: "I own AAPL. Which protective put should I buy for next month?",
      answers: ["I own 450 shares"],
      assertions: { askUserAnswer: { questionCount: 1, answerConsumed: CONSUMED } },
    };
    const result = scoreCase(evalCase, askTrace({ askUserTranscript: [], text: "" }));
    expect(result.layers.ask_user_answer?.passed).toBe(false);
  });
});
