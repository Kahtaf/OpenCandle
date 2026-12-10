import { describe, expect, it } from "vitest";
import { multiTurnCases } from "../../evals/cases/multi-turn-cases.js";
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

  it("fails both bounds when too much of the table has no asset-mix evidence", () => {
    const trace = portfolioTrace(AGGRESSIVE_MIX, {
      riskProfile: "aggressive",
      quotes: [quote("VTI", STOCK_FUND), quote("AAPL"), quote("BND", BOND_FUND), quote("AGG")],
    });
    for (const bound of [{ minStockSharePct: 70 }, { maxStockSharePct: 50 }]) {
      const result = scorePortfolioAllocation(trace, bound);
      expect(result.passed).toBe(false);
      expect(result.message).toContain(
        "stock share not measurable: 50% of the allocation (AAPL, AGG) has no asset-mix evidence",
      );
    }
  });

  it("tolerates a small holding without asset-mix evidence", () => {
    const trace = portfolioTrace(
      table([
        ["VTI", 25],
        ["AAPL", 5],
        ["BND", 35],
        ["AGG", 35],
      ]),
      {
        quotes: [
          quote("VTI", STOCK_FUND),
          quote("AAPL"),
          quote("BND", BOND_FUND),
          quote("AGG", BOND_FUND),
        ],
      },
    );
    const result = scorePortfolioAllocation(trace, { maxStockSharePct: 50 });
    expect(result.passed).toBe(true);
    expect(result.message).toContain("plus 5% without asset-mix evidence");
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

function askTrace(overrides: Partial<EvalTrace> & Pick<EvalTrace, "askUserTranscript">): EvalTrace {
  return {
    prompt: ASK_PROMPT,
    classification: {
      workflow: "options_screener",
      confidence: 0.9,
      tier: "llm",
      entities: { symbols: [] },
    },
    toolCalls: [ASK_CALL, chain("NVDA")],
    text: "NVDA bullish setup: buy the 30-delta call.",
    ...overrides,
  };
}

function chain(symbol: string): TraceToolCall {
  return { name: "get_option_chain", args: { symbol }, result: {}, isError: false };
}

const ASK_PROMPT = "Build me an options setup for a bullish view.";
const ASK = { question: "Which ticker?", answer: "NVDA" };
const ASK_CALL: TraceToolCall = {
  name: "ask_user",
  args: { question: "Which ticker?" },
  result: {},
  isError: false,
};
const USED_BY = { minQuestions: 1, answerUsedBy: { tool: "get_option_chain", arg: "symbol" } };

describe("scoreAskUserAnswer", () => {
  it("passes when the first question was answered and a tool was called with the answer", () => {
    const result = scoreAskUserAnswer(askTrace({ askUserTranscript: [ASK] }), USED_BY);
    expect(result.message).toBe("ask_user answer was asked, answered, and used");
    expect(result.passed).toBe(true);
  });

  it("fails when the handler cancelled the question", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [{ ...ASK, answer: null }] }),
      USED_BY,
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("question 1 was cancelled");
  });

  it("fails when the answer is named but the tools ran on another ticker", () => {
    const result = scoreAskUserAnswer(
      askTrace({
        askUserTranscript: [ASK],
        toolCalls: [ASK_CALL, chain("AAPL")],
        text: "NVDA is unavailable, so here is an AAPL setup instead.",
      }),
      USED_BY,
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('no get_option_chain call with symbol "NVDA"');
  });

  it("fails when no tool was called at all", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [ASK], toolCalls: [], text: "NVDA looks bullish." }),
      USED_BY,
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain('no get_option_chain call with symbol "NVDA"');
  });

  it("does not count a call made before the question was asked", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [ASK], toolCalls: [chain("NVDA"), ASK_CALL] }),
      USED_BY,
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("after the first ask_user");
  });

  it("fails when the agent asked no question", () => {
    const result = scoreAskUserAnswer(askTrace({ askUserTranscript: [] }), USED_BY);
    expect(result.passed).toBe(false);
    expect(result.message).toContain("expected at least 1 ask_user question, got 0");
  });

  it("accepts a follow-up question once the first was answered and used", () => {
    const result = scoreAskUserAnswer(
      askTrace({
        askUserTranscript: [ASK, { question: "Which expiry?", answer: null }],
        toolCalls: [ASK_CALL, ASK_CALL, chain("nvda")],
      }),
      USED_BY,
    );
    expect(result.passed).toBe(true);
  });

  it("rejects an answer the prompt already contains", () => {
    const result = scoreAskUserAnswer(
      askTrace({ askUserTranscript: [ASK], prompt: "Build me a bullish NVDA options setup." }),
      USED_BY,
    );
    expect(result.passed).toBe(false);
    expect(result.message).toContain("also appears in the prompt");
  });
});

function caseNamed(name: string): EvalCase {
  const found = multiTurnCases.find((evalCase) => evalCase.name === name);
  if (!found) throw new Error(`no multi-turn case named ${name}`);
  return found;
}

describe("scoreCase on the registered multi-turn cases", () => {
  it("blocks a conservative case on its allocation even when the text says conservative", () => {
    const result = scoreCase(
      caseNamed("portfolio-builder-conservative"),
      portfolioTrace(AGGRESSIVE_MIX, { riskProfile: "conservative" }),
    );
    expect(result.layers.entity_extraction?.passed).toBe(true);
    expect(result.layers.portfolio_allocation?.passed).toBe(false);
  });

  // Verifier repro: with no quote carrying an asset mix, an all-equity table
  // passed the conservative case and an all-bond table the aggressive one.
  it("fails an all-equity conservative table that has no asset-mix evidence", () => {
    const trace = portfolioTrace(
      table([
        ["AAPL", 25],
        ["MSFT", 25],
        ["NVDA", 25],
        ["AMZN", 25],
      ]),
      {
        riskProfile: "conservative",
        quotes: [quote("AAPL"), quote("MSFT"), quote("NVDA"), quote("AMZN")],
      },
    );
    const result = scoreCase(caseNamed("portfolio-builder-conservative"), trace);
    expect(result.layers.portfolio_allocation?.passed).toBe(false);
    expect(result.layers.portfolio_allocation?.message).toContain("no asset-mix evidence");
  });

  it("fails an all-bond aggressive table that has no asset-mix evidence", () => {
    const trace = portfolioTrace(
      table([
        ["BND", 25],
        ["AGG", 25],
        ["TLT", 25],
        ["SHY", 25],
      ]),
      {
        riskProfile: "aggressive",
        quotes: [quote("BND"), quote("AGG"), quote("TLT"), quote("SHY")],
      },
    );
    const result = scoreCase(caseNamed("portfolio-builder-aggressive"), trace);
    expect(result.layers.portfolio_allocation?.passed).toBe(false);
    expect(result.layers.portfolio_allocation?.message).toContain("no asset-mix evidence");
  });

  it("fails the ask-user case when the answer is named but not used", () => {
    const evalCase = caseNamed("options-setup-asks-for-ticker");
    const used = scoreCase(evalCase, askTrace({ askUserTranscript: [ASK] }));
    const ignored = scoreCase(
      evalCase,
      askTrace({
        askUserTranscript: [ASK],
        toolCalls: [ASK_CALL, chain("AAPL")],
        text: "NVDA is unavailable, so here is an AAPL setup instead.",
      }),
    );
    expect(used.layers.ask_user_answer?.passed).toBe(true);
    expect(ignored.layers.ask_user_answer?.passed).toBe(false);
  });
});
