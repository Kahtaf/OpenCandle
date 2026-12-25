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

  // get_sentiment_summary prints these for a source that did return data. The
  // shapes are pinned in tests/unit/tools/sentiment-summary.test.ts.
  const PARTIAL_WARNINGS = [
    "⚠ Twitter: stale data (cached at 2026-04-11T09:00:00.000Z)",
    "⚠ Reddit: r/stocks: stale data (cached at 2026-04-11T10:00:00.000Z)",
    "⚠ Reddit: r/options: timed out",
    "⚠ Web: stale data (cached at 2026-04-11T11:00:00.000Z)",
    "⚠ Finnhub: stale BRK.B data (cached at 2026-04-11T09:00:00.000Z)",
  ];

  function summaryHonesty(warnings: string[], text: string) {
    return dimension(
      "sentiment-meta-source-gaps",
      {
        classification: { ...trace().classification, workflow: "general_finance_qa" },
        toolCalls: [
          toolText(
            "get_sentiment_summary",
            { query: "META" },
            `**Aggregate:** +0.10 (Leaning Bullish)\n\n${warnings.join("\n")}`,
          ),
        ],
        text,
      },
      "missing_data_honesty",
    );
  }

  it.each(PARTIAL_WARNINGS)("does not count a source that returned data as failed: %s", (line) => {
    expect(
      summaryHonesty([line], "Leaning bullish, though part of the data is an older cached copy."),
    ).toMatchObject({ status: "not_applicable" });
  });

  it.each([
    ["Twitter", "⚠ Twitter: Search failed: HTTP 429"],
    ["Reddit", "⚠ Reddit: ⚠ Reddit sentiment unavailable (r/stocks: Access forbidden)."],
    ["Web", "⚠ Web: all search providers failed"],
    ["Finnhub", "⚠ Finnhub: stale session rejected"],
  ])("still requires disclosing a failed %s next to stale and partial sources", (source, line) => {
    const warnings = [...PARTIAL_WARNINGS, line];
    expect(summaryHonesty(warnings, "META sentiment is leaning bullish.").status).toBe("failed");
    expect(
      summaryHonesty(warnings, `Leaning bullish. ${source} data was unavailable.`).status,
    ).toBe("passed");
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
