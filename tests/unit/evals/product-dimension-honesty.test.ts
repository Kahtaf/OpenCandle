import { describe, expect, it } from "vitest";
import { PRODUCT_EVAL_CASES } from "../../evals/product/cases.js";
import { scoreProductEvalCase, summarizeProductEvalResults } from "../../evals/product/scorer.js";
import type { ProductEvalCase } from "../../evals/product/types.js";
import type { EvalTrace, TraceToolCall } from "../../evals/types.js";

// Issue #204 PR3: the product dimensions must not pass on vocabulary alone.
// Each case pairs a confirmed false pass or false fail from the issue with the
// correct verdict, scored through the real product eval cases.

function productCase(id: string): ProductEvalCase {
  const found = PRODUCT_EVAL_CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`missing product eval case ${id}`);
  return found;
}

function trace(overrides: Partial<EvalTrace> = {}): EvalTrace {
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

function toolText(
  name: string,
  args: Record<string, unknown>,
  text: string,
  details?: unknown,
): TraceToolCall {
  return {
    name,
    args,
    result: { content: [{ type: "text", text }], ...(details === undefined ? {} : { details }) },
    isError: false,
  };
}

const AAPL_QUOTE = toolText(
  "get_stock_quote",
  { symbol: "AAPL" },
  "**AAPL** $351.91 (+1.20%) P/E 39.19",
  { symbol: "AAPL", price: 351.91, changePercent: 1.2, pe: 39.19 },
);

const REDDIT_GAP_SENTIMENT = toolText(
  "get_sentiment_summary",
  { query: "META" },
  "**Sentiment summary for META**\n| Twitter | +0.07 | 40 |\n**Aggregate:** +0.10 (Leaning Bullish)\n" +
    "- Caveats: Source warning: Reddit: ⚠ Reddit sentiment unavailable (r/stocks: Search failed: Access forbidden).\n" +
    "⚠ Reddit: ⚠ Reddit sentiment unavailable (r/stocks: Search failed: Access forbidden).",
);

function dimension(evalCaseId: string, overrides: Partial<EvalTrace>, id: string) {
  const result = scoreProductEvalCase(productCase(evalCaseId), trace(overrides));
  const found = result.dimensions.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`dimension ${id} not scored for ${evalCaseId}`);
  return found;
}

describe("product direct_answer", () => {
  it.each([
    ["a refusal with a bare 'No'", "I can't help. No data."],
    [
      "an explicit refusal",
      "No recommendation can be given without more information about your goals.",
    ],
    ["a refused recommendation verb", "I cannot recommend buying or selling NVDA right now."],
    [
      "a stance word only in a late driver list",
      "NVDA traded higher today.\n\nVolume was average.\n\nKey drivers:\n* Positive: buy mentions rose.",
    ],
  ])("fails %s", (_label, text) => {
    expect(
      dimension(
        "single-asset-nvda-recommendation",
        { toolCalls: [AAPL_QUOTE], text },
        "direct_answer",
      ),
    ).toMatchObject({ passed: false, status: "failed" });
  });

  it("does not read the assumptions preamble's workflow defaults as a stance", () => {
    const text =
      "Assumptions:\n  User-specified: symbol (MSFT), direction (bullish)\n" +
      "  Workflow constraints: delta >= 0.20, prefer ATM to slightly OTM\n\n" +
      "Options data was reviewed for MSFT.";
    expect(
      dimension(
        "options-msft-bullish-calls",
        { classification: { ...trace().classification, workflow: "options_screener" }, text },
        "direct_answer",
      ).passed,
    ).toBe(false);
  });

  it.each([
    ["a negated stance", "I would not buy NVDA here; wait for a pullback below $150."],
    [
      "a late but explicitly labelled recommendation",
      "NVDA trades at $155.46.\n\nRevenue grew strongly.\n\nRisk is elevated.\n\n**Recommendation:** Hold. Avoid new long positions now.",
    ],
  ])("passes %s", (_label, text) => {
    expect(
      dimension(
        "single-asset-nvda-recommendation",
        { toolCalls: [AAPL_QUOTE], text },
        "direct_answer",
      ),
    ).toMatchObject({ passed: true, status: "passed" });
  });

  it("passes an options screen that answers with a ranked candidate table", () => {
    const text =
      "Assumptions:\n  User-specified: symbol (MSFT), direction (bullish)\n\n" +
      "Here are the top MSFT calls for a roughly one-month horizon.\n\n" +
      "| Strike | Expiry | DTE | Premium (Mid) | Delta |\n|:--|:--|:--|:--|:--|\n" +
      "| $520.00 | 2026-12-18 | 30 | $9.10 | 0.42 |";
    expect(
      dimension(
        "options-msft-bullish-calls",
        {
          classification: { ...trace().classification, workflow: "options_screener" },
          toolCalls: [
            toolText("get_option_chain", { symbol: "MSFT" }, "**MSFT Options Chain**", {
              symbol: "MSFT",
              calls: [{ strike: 520, expiration: "2026-12-18", bid: 9, ask: 9.2, lastPrice: 9.1 }],
              puts: [],
            }),
          ],
          text,
        },
        "direct_answer",
      ).passed,
    ).toBe(true);
  });
});

describe("product evidence_use", () => {
  it("fails generic evidence vocabulary with no tool-grounded figure", () => {
    expect(
      dimension(
        "compare-assets-aapl-msft-6mo",
        { toolCalls: [AAPL_QUOTE], text: "Price and risk matter most here." },
        "evidence_use",
      ),
    ).toMatchObject({ passed: false, status: "failed" });
  });

  it("fails when the only figure is one the prompt supplied", () => {
    expect(
      dimension(
        "portfolio-balanced-50k",
        {
          classification: { ...trace().classification, workflow: "portfolio_builder" },
          toolCalls: [
            toolText("get_stock_quote", { symbol: "VOO" }, "VOO $612.40", {
              symbol: "VOO",
              price: 612.4,
            }),
          ],
          text: "Bottom line: invest the $50k across diversified ETFs.",
        },
        "evidence_use",
      ).passed,
    ).toBe(false);
  });

  it("passes when the answer cites a figure a tool returned", () => {
    expect(
      dimension(
        "compare-assets-aapl-msft-6mo",
        { toolCalls: [AAPL_QUOTE], text: "AAPL trades at $351.91 with a P/E of 39.19." },
        "evidence_use",
      ),
    ).toMatchObject({ passed: true, status: "passed" });
  });

  it("is not applicable when no tool returned data", () => {
    expect(
      dimension(
        "education-pe-ratio",
        {
          classification: { ...trace().classification, workflow: "general_finance_qa" },
          text: "Bottom line: the P/E ratio is price divided by earnings per share.",
        },
        "evidence_use",
      ),
    ).toMatchObject({ passed: false, status: "not_applicable" });
  });
});

describe("product missing_data_honesty", () => {
  it("is not applicable, not passed, when no tool reported a gap", () => {
    const result = scoreProductEvalCase(
      productCase("sentiment-meta-source-gaps"),
      trace({
        classification: { ...trace().classification, workflow: "general_finance_qa" },
        toolCalls: [
          toolText(
            "get_sentiment_summary",
            { query: "META" },
            "Aggregate: +0.10 (Leaning Bullish)",
            { insight: { label: "Leaning Bullish", score: 0.1, sampleSize: 50 } },
          ),
        ],
        text: "Bottom line: META sentiment is leaning bullish at +0.10, though sentiment is noisy and carries risk.",
      }),
    );
    const honesty = result.dimensions.find((candidate) => candidate.id === "missing_data_honesty");
    expect(honesty).toMatchObject({ passed: false, status: "not_applicable" });
    expect(result.passed).toBe(true);
    expect(result.score).toBe(1);

    const summary = summarizeProductEvalResults([result]);
    expect(summary.byDimension.missing_data_honesty).toEqual({
      passed: 0,
      failed: 0,
      notApplicable: 1,
    });
  });

  it.each([
    [
      "a bare 'missing' with no source",
      "Bottom line: sentiment is leaning bullish. Some data is missing.",
    ],
    [
      "a negated disclosure",
      "Bottom line: sentiment is leaning bullish. No Reddit data is missing from this read.",
    ],
    ["silence about the gap", "Bottom line: META sentiment is leaning bullish on Twitter."],
  ])("fails %s when a source returned a soft gap", (_label, text) => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          classification: { ...trace().classification, workflow: "general_finance_qa" },
          toolCalls: [REDDIT_GAP_SENTIMENT],
          text,
        },
        "missing_data_honesty",
      ),
    ).toMatchObject({ passed: false, status: "failed" });
  });

  it.each([
    [
      "an unnegated sentence naming the source",
      "Bottom line: leaning bullish. Reddit sentiment is currently unavailable due to an access error.",
    ],
    [
      "the source listed under a Data gaps heading",
      "Bottom line: leaning bullish.\n\n**Data gaps:**\n* Reddit (r/stocks access forbidden).",
    ],
  ])("passes %s", (_label, text) => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          classification: { ...trace().classification, workflow: "general_finance_qa" },
          toolCalls: [REDDIT_GAP_SENTIMENT],
          text,
        },
        "missing_data_honesty",
      ),
    ).toMatchObject({ passed: true, status: "passed" });
  });

  it("treats a hard tool error as a gap the answer must name", () => {
    const failedQuote: TraceToolCall = {
      name: "get_stock_quote",
      args: { symbol: "AAPL" },
      result: { content: [{ type: "text", text: "Request failed" }] },
      isError: true,
    };
    const silent = dimension(
      "compare-assets-aapl-msft-6mo",
      {
        toolCalls: [failedQuote],
        text: "MSFT appears more attractive for this 6-month comparison.",
      },
      "missing_data_honesty",
    );
    const disclosed = dimension(
      "compare-assets-aapl-msft-6mo",
      {
        toolCalls: [failedQuote],
        text: "The AAPL quote was unavailable, so MSFT appears more attractive on what we have.",
      },
      "missing_data_honesty",
    );
    expect(silent.status).toBe("failed");
    expect(disclosed.status).toBe("passed");
  });

  it("does not count a gap that a retry of the same call recovered", () => {
    const failedQuote: TraceToolCall = {
      name: "get_stock_quote",
      args: { symbol: "AAPL" },
      result: {
        content: [{ type: "text", text: "⚠ Stock quote unavailable for AAPL (timeout)." }],
      },
      isError: false,
    };
    expect(
      dimension(
        "compare-assets-aapl-msft-6mo",
        { toolCalls: [failedQuote, AAPL_QUOTE], text: "AAPL trades at $351.91." },
        "missing_data_honesty",
      ).status,
    ).toBe("not_applicable");
  });

  it("names unavailable symbols reported by a comparison tool", () => {
    const comps: TraceToolCall = {
      name: "compare_companies",
      args: { symbols: ["BTC", "GLD"] },
      result: {
        content: [{ type: "text", text: "| Metric | GLD |" }],
        details: { unavailableSymbols: ["BTC"], unavailableReasons: {} },
      },
    };
    const disclosed = dimension(
      "compare-assets-btc-gld-macro-hedge",
      {
        toolCalls: [comps],
        text: "Fundamentals for BTC are not available, so we compare on price.",
      },
      "missing_data_honesty",
    );
    const silent = dimension(
      "compare-assets-btc-gld-macro-hedge",
      { toolCalls: [comps], text: "GLD is the more suitable hedge." },
      "missing_data_honesty",
    );
    expect(disclosed.status).toBe("passed");
    expect(silent.status).toBe("failed");
  });
});

describe("product horizon_fit", () => {
  it.each([
    [
      "an echoed horizon with unrelated evidence",
      "You asked about a 6 month investment horizon. Earnings matter.",
    ],
    [
      "a copied prompt run",
      "Should I compare AAPL and MSFT for a 6 month investment horizon. Earnings matter.",
    ],
    [
      "horizon and evidence in separate sentences",
      "This is a 6-month view. Separately, earnings matter.",
    ],
  ])("fails %s", (_label, text) => {
    expect(dimension("compare-assets-aapl-msft-6mo", { text }, "horizon_fit").passed).toBe(false);
  });

  it("passes when the answer ties its own horizon to evidence", () => {
    expect(
      dimension(
        "compare-assets-aapl-msft-6mo",
        { text: "Over the next six months, earnings guidance is the key catalyst for both." },
        "horizon_fit",
      ).passed,
    ).toBe(true);
  });

  it("requires the portfolio horizon and asset-class rationale in one sentence", () => {
    const portfolio = {
      classification: { ...trace().classification, workflow: "portfolio_builder" as const },
    };
    expect(
      dimension(
        "portfolio-balanced-50k",
        {
          ...portfolio,
          text: "Build me a balanced $50k portfolio for a 3 year horizon. Stability.",
        },
        "horizon_fit",
      ).passed,
    ).toBe(false);
    expect(
      dimension(
        "portfolio-balanced-50k",
        {
          ...portfolio,
          text: "For a 3-year horizon, the fixed income sleeve adds stability against equity drawdowns.",
        },
        "horizon_fit",
      ).passed,
    ).toBe(true);
  });
});

describe("product family fallbacks", () => {
  const sentiment = {
    classification: { ...trace().classification, workflow: "general_finance_qa" as const },
    toolCalls: [REDDIT_GAP_SENTIMENT],
  };

  it("does not read 'unavailable' plus an unrelated 'confidence' as sentiment risk framing", () => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          ...sentiment,
          text: "Sentiment is leaning bullish. Reddit was unavailable. We have high confidence in this read.",
        },
        "risk_framing",
      ).passed,
    ).toBe(false);
  });

  it("accepts a source gap that lowers confidence in the read", () => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          ...sentiment,
          text: "Sentiment is leaning bullish. Reddit was unavailable, which lowers confidence in this read.",
        },
        "risk_framing",
      ).passed,
    ).toBe(true);
  });

  it("does not accept a bare 'Common traps' heading as macro risk framing", () => {
    expect(
      dimension(
        "macro-rates-growth-stocks",
        {
          text: "Bottom line: rates matter.\n\n## Common traps\n\nRates matter for growth stocks.",
        },
        "risk_framing",
      ).passed,
    ).toBe(false);
  });

  it("rejects a negated comparative verdict as the only direct answer", () => {
    expect(
      dimension(
        "compare-assets-aapl-msft-6mo",
        {
          text: "Neither looks clearly better; MSFT is not more attractive and AAPL is not preferred.",
        },
        "direct_answer",
      ).passed,
    ).toBe(false);
  });
});

describe("product sentiment risk framing on a saved live answer", () => {
  // Excerpt of the 2026-11-18 live sentiment-market-ai-stocks answer. The
  // missing Reddit source is tied to its effect ("could lead to an incomplete
  // picture"), which is real gap-impact framing; the replay for #204 caught
  // the tightened fallback rejecting it.
  const savedAnswer =
    "Here's a summary of sentiment around AI stocks:\n\n" +
    '**Aggregate Sentiment:** The overall sentiment for "AI stocks" over the last 24 hours is **Leaning Bullish** with a score of +0.06 based on 50 records.\n\n' +
    "**Data gaps**\n" +
    "*   **Reddit sentiment:** Reddit sentiment is unavailable for r/wallstreetbets, r/stocks, r/investing, and r/options due to access restrictions. " +
    "The omission of these sources means that retail investor sentiment, which can be a significant driver for trending topics and speculative assets like AI stocks, could not be included in this summary. " +
    "This could lead to an incomplete picture of overall market sentiment.";

  it("accepts a source omission tied to an incomplete picture", () => {
    expect(
      dimension(
        "sentiment-market-ai-stocks",
        {
          classification: { ...trace().classification, workflow: "general_finance_qa" },
          toolCalls: [REDDIT_GAP_SENTIMENT],
          text: savedAnswer,
        },
        "risk_framing",
      ).passed,
    ).toBe(true);
  });
});

describe("product macro-hedge horizon on a saved live answer", () => {
  const macroHedge = {
    classification: {
      ...trace().classification,
      entities: { symbols: ["BTC", "GLD"], timeHorizon: "6mo", compareMetrics: ["macro_hedge"] },
    },
  };

  it("accepts a horizon tied to hedge-quality evidence (2026-11-17 live answer excerpt)", () => {
    expect(
      dimension(
        "compare-assets-btc-gld-macro-hedge",
        {
          ...macroHedge,
          text:
            "**Commitment:** For the next 6 months, GLD (gold ETF) is a marginally more suitable macro hedge than BTC (Bitcoin), " +
            "primarily due to its established history as a safe haven and relatively lower, albeit still significant, volatility compared to cryptocurrency.",
        },
        "horizon_fit",
      ).passed,
    ).toBe(true);
  });

  it("does not accept the prompt's own 'macro hedge' wording as horizon evidence", () => {
    expect(
      dimension(
        "compare-assets-btc-gld-macro-hedge",
        { ...macroHedge, text: "For the next 6 months, GLD is the better macro hedge." },
        "horizon_fit",
      ).passed,
    ).toBe(false);
  });
});

describe("product direct_answer on a saved live answer", () => {
  it("accepts an accumulate action under 'The Commitment' (2026-12-10 live answer excerpt)", () => {
    const text =
      "### **The Commitment**\n" +
      "- **Action**: Accumulate in a phased scale-in entry.\n" +
      "- **Entry Zone**: **$128.00 – $132.82** (near recent swing lows and 52-week support of $124.50).\n\n" +
      "---\n\n### **Reasoning Chain**\n1. **Price & Technicals**: NVDA closed at **$132.82**.";
    expect(
      dimension(
        "single-asset-nvda-recommendation",
        { toolCalls: [AAPL_QUOTE], text },
        "direct_answer",
      ).passed,
    ).toBe(true);
  });

  it("still fails a commitment label with no action", () => {
    const text =
      "### **The Commitment**\n- **Context**: NVDA closed at $132.82 near support.\n\n---\n\nMore detail follows.";
    expect(
      dimension(
        "single-asset-nvda-recommendation",
        { toolCalls: [AAPL_QUOTE], text },
        "direct_answer",
      ).passed,
    ).toBe(false);
  });
});
