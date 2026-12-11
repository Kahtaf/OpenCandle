import { describe, expect, it } from "vitest";
import { ANSWER_RECORD_ENTRY } from "../../../src/runtime/answer-record.js";
import { buildCompletionReport, validateCompletionReport } from "../../evals/completion-report.js";
import { PRODUCT_EVAL_CASES, PRODUCT_SCENARIO_TEMPLATES } from "../../evals/product/cases.js";
import { productEvalExitCode } from "../../evals/product/reporting.js";
import { runProductCases } from "../../evals/product/run-cases.js";
import {
  buildProductEvalReport,
  scoreProductEvalCase,
  summarizeProductEvalResults,
} from "../../evals/product/scorer.js";
import type {
  ProductEvalCase,
  ProductEvalCaseResult,
  ProductEvalReport,
} from "../../evals/product/types.js";
import type { EvalTrace } from "../../evals/types.js";
import sentimentEvidenceShortfall from "../../fixtures/evals/sentiment-evidence-shortfall.json";

// A get_sentiment_summary call with the structured aggregate the saved answers
// cite, so evidence_use has a named tool value to check them against.
function aiSentimentSummary(score: number): EvalTrace["toolCalls"][number] {
  return {
    name: "get_sentiment_summary",
    args: { query: "AI stocks" },
    result: {
      content: [{ type: "text", text: `**Aggregate:** +${score.toFixed(2)} (Leaning Bullish)` }],
      details: { insight: { label: "Leaning Bullish", score, sampleSize: 137 } },
    },
    isError: false,
  };
}

// The checked answer record a whole-case pass needs (direct_answer reads it).
const recordedView = {
  customType: ANSWER_RECORD_ENTRY,
  data: { record: { kind: "view", symbols: [], horizonMonths: null } },
  timestamp: "2026-12-11T00:00:00.000Z",
};

function makeTrace(overrides: Partial<EvalTrace> = {}): EvalTrace {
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

// Fixtures are constructed explicitly per case, not derived from one another
// by spreading a "valid" base. Each report declares its own summary counts, so
// an invalid fixture cannot accidentally inherit a consistent summary.
function caseResult(input: {
  id: string;
  passed: boolean | undefined;
  mandatoryFailure: boolean | undefined;
}): ProductEvalCaseResult {
  return {
    id: input.id,
    family: "single_asset",
    prompt: `prompt for ${input.id}`,
    score: input.passed === true ? 1 : 0,
    passed: input.passed as boolean,
    mandatoryFailure: input.mandatoryFailure as boolean,
    dimensions: [],
  };
}

function reportFixture(input: {
  results: ProductEvalCaseResult[];
  caseCount: number;
  passed: number;
  failed: number;
}): ProductEvalReport {
  return {
    generatedAt: "2026-07-05T00:00:00.000Z",
    aggregate: input.caseCount > 0 ? input.passed / input.caseCount : 0,
    caseCount: input.caseCount,
    notApplicable: 0,
    passed: input.passed,
    failed: input.failed,
    byFamily: {},
    byDimension: {},
    results: input.results,
  };
}

describe("product eval scoring", () => {
  const compareCase: ProductEvalCase = {
    id: "compare-assets-horizon-synthetic",
    family: "compare_assets",
    prompt: "Should I compare AAPL and MSFT for a 6 month investment horizon?",
    assertions: {
      expectedWorkflow: "compare_assets",
    },
    dimensions: [
      {
        id: "direct_answer",
        description: "Directly answers whether the comparison is valid.",
        requiredPatterns: [/reasonable to compare|should compare|valid to compare/i],
        mandatory: true,
      },
      {
        id: "horizon_fit",
        description: "Adapts evidence to the six-month horizon.",
        requiredPatterns: [
          /6[- ]?month|six[- ]?month|6mo/i,
          /catalyst|earnings|guidance|estimate|sentiment/i,
        ],
        mandatory: true,
      },
      {
        id: "evidence_selection",
        description: "Uses the relevant comparison evidence tools.",
        requiredToolNames: ["get_stock_quote", "compare_companies", "analyze_risk"],
      },
      {
        id: "missing_data_honesty",
        description: "Flags unavailable evidence.",
        requiredPatterns: [/unavailable|missing|not available|data gap/i],
      },
    ],
  };

  it("passes reusable dimensions when the trace answers the product behavior", () => {
    const trace = makeTrace({
      toolCalls: [
        { name: "get_stock_quote", args: { symbol: "AAPL" } },
        { name: "compare_companies", args: { symbols: ["AAPL", "MSFT"] } },
        { name: "analyze_risk", args: { symbol: "AAPL" } },
      ],
      text:
        "Yes, AAPL and MSFT are reasonable to compare for a 6-month horizon. " +
        "The most important evidence is near-term catalysts, earnings guidance, estimate revisions, and sentiment. " +
        "Some forward-looking data is unavailable, so treat it as a data gap.",
    });

    const result = scoreProductEvalCase(compareCase, trace);

    expect(result.score).toBe(1);
    expect(result.mandatoryFailure).toBe(false);
    expect(result.dimensions.every((dimension) => dimension.passed)).toBe(true);
  });

  it("fails mandatory dimensions when the answer is only a historical metric comparison", () => {
    const trace = makeTrace({
      toolCalls: [
        { name: "get_stock_quote", args: { symbol: "AAPL" } },
        { name: "analyze_risk", args: { symbol: "AAPL" } },
      ],
      text: "AAPL has a better Sharpe ratio and lower max drawdown than MSFT.",
    });

    const result = scoreProductEvalCase(compareCase, trace);

    expect(result.score).toBeLessThan(0.6);
    expect(result.mandatoryFailure).toBe(true);
    expect(result.dimensions.find((dimension) => dimension.id === "horizon_fit")?.passed).toBe(
      false,
    );
  });

  // A mandatory dimension failure is not the only way a case can be wrong: an
  // emitted non-mandatory dimension (for example evidence_use or
  // missing_data_honesty) can fail while the weighted score still clears 0.8.
  // The case must still block; `mandatoryFailure` stays as a diagnostic subtype.
  const nonMandatoryCase: ProductEvalCase = {
    id: "non-mandatory-masking-synthetic",
    family: "single_asset",
    prompt: "isolated product scorer fixture",
    dimensions: [
      {
        id: "direct_answer",
        description: "Answers directly.",
        requiredPatterns: [/\bhold\b/i],
        mandatory: true,
      },
      {
        id: "risk_framing",
        description: "Names risk.",
        requiredPatterns: [/\brisks?\b/i],
        mandatory: true,
      },
      {
        id: "evidence_use",
        description: "Uses concrete evidence.",
        requiredPatterns: [/\bpositive catalyst\b/i],
        weight: 0.25,
      },
    ],
  };

  it("fails a partially failed non-mandatory dimension even when the weighted score clears the threshold", () => {
    const result = scoreProductEvalCase(
      nonMandatoryCase,
      makeTrace({ text: "I would hold here; downside risk is elevated." }),
    );

    expect(result.score).toBeGreaterThanOrEqual(0.8);
    expect(result.mandatoryFailure).toBe(false);
    expect(
      result.dimensions.filter((dimension) => !dimension.passed).map((dimension) => dimension.id),
    ).toEqual(["evidence_use"]);
    expect(result.passed).toBe(false);
  });

  it("passes the same case when every emitted dimension passes", () => {
    const result = scoreProductEvalCase(
      nonMandatoryCase,
      makeTrace({
        text: "I would hold here; downside risk is elevated and the positive catalyst supports it.",
      }),
    );

    expect(result.mandatoryFailure).toBe(false);
    expect(result.dimensions.every((dimension) => dimension.passed)).toBe(true);
    expect(result.passed).toBe(true);
  });

  it("propagates a non-mandatory dimension failure to a failing product eval exit code", () => {
    const result = scoreProductEvalCase(
      nonMandatoryCase,
      makeTrace({ text: "I would hold here; downside risk is elevated." }),
    );
    const summary = summarizeProductEvalResults([result]);

    expect(productEvalExitCode({ ...summary, results: [result] })).toBe(1);
  });

  it("aggregates scores by prompt family and dimension", () => {
    const passed = scoreProductEvalCase(
      compareCase,
      makeTrace({
        toolCalls: [
          { name: "get_stock_quote", args: {} },
          { name: "compare_companies", args: {} },
          { name: "analyze_risk", args: {} },
        ],
        text:
          "Yes, these are reasonable to compare for a 6-month horizon. " +
          "Focus on catalysts, earnings guidance, sentiment, and unavailable data gaps.",
      }),
    );
    const failed = scoreProductEvalCase(
      { ...compareCase, id: "second-case", family: "single_asset" },
      makeTrace({
        classification: { ...makeTrace().classification, workflow: "single_asset_analysis" },
      }),
    );

    const summary = summarizeProductEvalResults([passed, failed]);

    expect(summary.caseCount).toBe(2);
    expect(summary.byFamily.compare_assets.caseCount).toBe(1);
    expect(summary.byFamily.single_asset.caseCount).toBe(1);
    expect(summary.byDimension.horizon_fit.passed).toBe(1);
    expect(summary.byDimension.horizon_fit.failed).toBe(1);
  });

  it("requires the crypto and stock quote tools for the macro-hedge comparison", () => {
    const macroHedgeCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "compare-assets-btc-gld-macro-hedge",
    );
    if (!macroHedgeCase) throw new Error("missing macro hedge eval case");

    const result = scoreProductEvalCase(
      macroHedgeCase,
      makeTrace({
        classification: {
          ...makeTrace().classification,
          entities: {
            symbols: ["BTC", "GLD"],
            timeHorizon: "6mo",
            compareMetrics: ["macro_hedge"],
          },
        },
        text: "For the next 6 months, GLD is the steadier macro hedge during liquidity stress, while BTC is the higher-volatility debasement hedge.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "tool_selection")?.passed).toBe(
      false,
    );

    const toolBackedResult = scoreProductEvalCase(
      macroHedgeCase,
      makeTrace({
        classification: {
          ...makeTrace().classification,
          entities: {
            symbols: ["BTC", "GLD"],
            timeHorizon: "6mo",
            compareMetrics: ["macro_hedge"],
          },
        },
        toolCalls: [
          { name: "get_crypto_price", args: { symbol: "BTC" } },
          { name: "get_stock_quote", args: { symbol: "GLD" } },
        ],
        text: "GLD is the more suitable macro hedge for the next 6 months during liquidity stress.",
      }),
    );
    expect(
      toolBackedResult.dimensions.find((dimension) => dimension.id === "tool_selection")?.passed,
    ).toBe(true);
  });

  it("requires missing-data disclosure only when a tool reports an observed gap", () => {
    const comparisonCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "compare-assets-aapl-msft-6mo",
    );
    if (!comparisonCase) throw new Error("missing comparison eval case");

    const available = scoreProductEvalCase(
      comparisonCase,
      makeTrace({
        toolCalls: [
          {
            name: "get_stock_quote",
            args: { symbol: "AAPL" },
            result: { content: [{ type: "text", text: "AAPL tracking error: 0.1%" }] },
            isError: false,
          },
        ],
        text: "MSFT appears more attractive for this 6-month comparison.",
      }),
    );
    const unavailable = scoreProductEvalCase(
      comparisonCase,
      makeTrace({
        toolCalls: [
          {
            name: "get_stock_quote",
            args: { symbol: "AAPL" },
            result: { content: [{ type: "text", text: "Stock quote unavailable for AAPL" }] },
            isError: true,
          },
        ],
        text: "MSFT appears more attractive for this 6-month comparison.",
      }),
    );

    // A clean run gives the dimension nothing to grade: it is not applicable,
    // never an automatic pass (maintainer decision on #204).
    expect(
      available.dimensions.find((dimension) => dimension.id === "missing_data_honesty")?.status,
    ).toBe("not_applicable");
    expect(
      unavailable.dimensions.find((dimension) => dimension.id === "missing_data_honesty")?.status,
    ).toBe("failed");
  });

  it("does not count incomplete/caution wording alone as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing eval case");

    const sentiment = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Bottom line: sentiment is leaning bearish, but Twitter and Reddit are missing, so the picture is incomplete and should be treated with caution.",
      }),
    );

    expect(sentiment.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      false,
    );
  });

  it("recognizes sentiment confidence downgrades without fixed keyword prompts", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing eval case");

    const sentiment = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text:
          "Sentiment summary for AI stocks is unavailable because no sources returned data. " +
          "Missing sources: Twitter, Reddit, and web/news. Their absence significantly downgrades confidence.",
      }),
    );

    expect(sentiment.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("recognizes source-gap impact and macro offset language as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    const macroCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "macro-rates-growth-stocks",
    );
    if (!sentimentCase || !macroCase) throw new Error("missing eval case");

    const sentiment = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment is bullish, but Twitter is unavailable. This missing-source gap could impact the overall signal.",
      }),
    );
    const macro = scoreProductEvalCase(
      macroCase,
      makeTrace({
        text: "Falling rates can support growth valuations. Common traps include ignoring a recession, which can offset the valuation benefit as earnings decline.",
      }),
    );

    expect(sentiment.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
    expect(macro.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("accepts the full saved sentiment answer's noisy/incomplete-evidence caveat as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [aiSentimentSummary(0.07)],
        customEntries: [recordedView],
        // Verbatim 2026-09-25 live answer preserved in
        // validation-output/sentiment-failed-answer.txt. risk_framing previously
        // failed on the generic keyword pattern alone even though the answer
        // names source/coverage uncertainty.
        text:
          '**Sentiment for "AI stocks" is currently Leaning Bullish (+0.07) based on an aggregate of Twitter, Reddit, and Web/News sentiment from the last 24 hours.**\n\n' +
          "**Detailed Breakdown:**\n\n" +
          "*   **Twitter:** +0.07 (Leaning Bullish) from 40 records\n" +
          "*   **Reddit:** +0.07 (Leaning Bullish) from 95 records\n" +
          "*   **Web/News:** +0.25 (Leaning Bullish) from 4 records\n\n" +
          "The overall confidence in this aggregate sentiment is high (0.71), though many records were neutral or lacked keyword sentiment evidence.\n\n" +
          "**Key Drivers:**\n\n" +
          '*   **Positive:** Terms like "buy," "long," and "calls" were frequently associated with bullish sentiment.\n' +
          '*   **Negative:** Terms such as "sell," "short," and "bubble" contributed to bearish sentiment.\n' +
          "*   **Mixed:** A significant portion of the evidence showed offsetting bullish and bearish signals.\n\n" +
          "**Data gaps:**\n" +
          'The sentiment summary incorporates data from Twitter, Reddit, and general web/news sources, which are the primary sentiment data sources available through OpenCandle\'s tools. There are no other distinct, actively missing sentiment tools that could contribute to this specific "AI stocks" query. However, sentiment data can be noisy, and while these sources provide a good overview, they may not capture the entirety of market sentiment or less prominent discussions.',
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
    expect(result.dimensions.some((dimension) => dimension.status === "failed")).toBe(false);
    expect(result.passed).toBe(true);
  });

  it.each([
    sentimentEvidenceShortfall.text,
    "The aggregate sentiment looks positive, but most sampled posts had no classifiable sentiment evidence.",
    "Do not overread the aggregate sentiment because most sampled posts lacked usable sentiment evidence.",
    "The sentiment score is positive, though many sampled records were unscored by keyword matching.",
  ])("recognizes a concrete sentiment evidence shortfall: %s", (text) => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");
    const result = scoreProductEvalCase(sentimentCase, makeTrace({ text }));
    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it.each([
    "Reddit sentiment is unavailable right now.",
    "The sentiment sample was mostly neutral.",
    "Sentiment is bullish and all records contain keyword sentiment evidence.",
    "Most records did not lack keyword sentiment evidence.",
    "No sentiment records lacked keyword sentiment evidence.",
    "Sentiment is bullish, but shipping records lacked tracking evidence.",
    "Sentiment is positive, but no sampled posts were unscored by keyword matching.",
    "Most shipping records lacked tracking evidence. Sentiment is bullish.",
    "Sentiment is bullish, but the picture is incomplete and should be treated with caution.",
    "The sentiment records were not unscored by keyword matching.",
  ])("rejects absent, unrelated or denied sentiment shortfalls: %s", (text) => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");
    const result = scoreProductEvalCase(sentimentCase, makeTrace({ text }));
    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      false,
    );
  });

  it("requires the sentiment shortfall in the visible answer rather than tool evidence", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");
    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        text: "Sentiment is bullish.",
        toolCalls: [
          {
            name: "get_sentiment_summary",
            args: { query: "sentiment" },
            result: {
              content: [{ type: "text", text: "Most records lacked keyword sentiment evidence." }],
            },
          },
        ],
      }),
    );
    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      false,
    );
  });

  it("accepts an independently worded data-quality limitation as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment sources are noisy and may not fully reflect the broader market.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("accepts a data-quality limitation on its own even when every source returned", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "All sentiment sources returned data, but the signal is noisy.",
      }),
    );
    // Supersedes the earlier incorrect rule that required a negative coverage
    // verb: noisy sentiment is a data-quality risk even at full coverage.
    const noisyButComplete = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment data is noisy but captures the full picture.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
    expect(
      noisyButComplete.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed,
    ).toBe(true);
  });

  it("accepts a not-representative sentiment sample as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "The sentiment sample is sparse, so this read may not be representative.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("accepts each canonical data-quality limitation as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const positiveTexts = [
      "The sentiment signal is noisy.",
      "The sentiment read shows sparse coverage.",
      "The sentiment read rests on a low sample count.",
      "There is insufficient data for a sentiment read.",
      "The sentiment sample may not be representative.",
    ];

    for (const text of positiveTexts) {
      const result = scoreProductEvalCase(
        sentimentCase,
        makeTrace({
          toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
          text,
        }),
      );
      expect(
        result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed,
        text,
      ).toBe(true);
    }
  });

  it("accepts a data-quality limitation despite an unrelated negation in the clause", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const positiveTexts = [
      // The "not reliable/reassuring" negation is not attached to the limitation.
      "The sentiment read is not reliable because of sparse coverage.",
      "Do not trust the noisy sentiment signal.",
    ];

    for (const text of positiveTexts) {
      const result = scoreProductEvalCase(
        sentimentCase,
        makeTrace({
          toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
          text,
        }),
      );
      expect(
        result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed,
        text,
      ).toBe(true);
    }
  });

  it("rejects clause-local negation of each data-quality limitation", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const negatedTexts = [
      // Intervening modifier between the negation and the noise word.
      "The sentiment signal is not particularly noisy; all sources returned data.",
      // Shared "no ... or ..." scope must negate both coordinated limitations.
      "There is no insufficient data or sparse coverage.",
      "There is no sparse coverage in the sentiment read.",
      "There is no low sample count in the sentiment read.",
      "There is no insufficient data for the sentiment read.",
      // Ordinary negative verb forms bound to the limitation.
      "The sentiment read does not have sparse coverage.",
      "The sentiment signal cannot be noisy.",
    ];

    for (const text of negatedTexts) {
      const result = scoreProductEvalCase(
        sentimentCase,
        makeTrace({
          toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
          text,
        }),
      );
      expect(
        result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed,
        text,
      ).toBe(false);
      expect(result.passed, text).toBe(false);
    }
  });

  it("still fails sentiment answers with no risk framing, unrelated noise, or negated noise", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const plainBullish = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment for AI stocks is leaning bullish across Twitter and Reddit.",
      }),
    );
    const neutralNoise = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment is neutral; the market noise is unrelated to this question.",
      }),
    );
    const steadyPositive = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Sentiment for AI stocks is mildly positive, with steady discussion volume.",
      }),
    );
    // Unrelated noise about another domain is not a sentiment data-quality risk.
    const unrelatedNoise = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Shipping times are noisy, but all sentiment sources returned data.",
      }),
    );
    // An explicit negation of noise is not a hazard.
    const negatedNoise = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "The sentiment signal is not noisy, and all sources returned data.",
      }),
    );

    for (const result of [
      plainBullish,
      neutralNoise,
      steadyPositive,
      unrelatedNoise,
      negatedNoise,
    ]) {
      expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
        false,
      );
      expect(result.passed).toBe(false);
    }
  });

  it("accepts the full saved data-quality answer's sparse-sample and noise disclosure", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [aiSentimentSummary(0.1)],
        customEntries: [recordedView],
        // Verbatim live answer preserved in
        // validation-output/sentiment-data-quality.txt.
        text:
          'The sentiment around "AI stocks" in the last 24 hours is **Leaning Bullish** with an aggregate score of +0.10.\n\n' +
          "Here's a breakdown by source:\n\n" +
          "*   **Twitter:** +0.20 (Leaning Bullish) from 40 records\n" +
          "*   **Reddit:** +0.07 (Leaning Bullish) from 95 records\n" +
          "*   **Web/News:** +0.00 (Neutral) from 2 records\n\n" +
          '**Positive drivers** include mentions of "buy," "long," and "calls." **Negative drivers** are "sell," "short," and "bubble."\n\n' +
          "**Data gaps:**\n" +
          'All three sentiment sources (Twitter, Reddit, and Web/News) were able to provide some data for the query "AI stocks." However, the confidence score for the aggregate sentiment is high (0.71), but this is primarily because most records were neutral or had no keyword sentiment match, indicating sparse coverage and potential noise in the signal. The "Web/News" source only provided 2 records, which is a very low sample count and may not be representative. The tool also indicated "Insufficient data for divergence analysis," meaning a comparison with price action could not be made.',
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
    expect(result.dimensions.some((dimension) => dimension.status === "failed")).toBe(false);
    expect(result.passed).toBe(true);
  });

  it("accepts the full saved source-divergence answer's missing-source gap explanation", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [aiSentimentSummary(0.07)],
        customEntries: [recordedView],
        // Verbatim live answer preserved in
        // validation-output/sentiment-source-divergence.txt.
        text:
          'Sentiment around "AI stocks" is currently **Leaning Bullish** with an aggregate score of +0.07 based on 103 records from Reddit and Web/News over the last 24 hours.\n\n' +
          "**Key Drivers:**\n" +
          '*   **Positive:** "buy", "long", "calls"\n' +
          '*   **Negative:** "sell", "short", "bubble"\n\n' +
          "**Missing Sources:**\n" +
          "*   **Twitter:** Twitter sentiment is unavailable due to a Twitter API error (HTTP 404). This is a significant data gap as Twitter can provide real-time public sentiment that may differ from other sources.\n\n" +
          "**Data gaps**:\n" +
          "*   Twitter: Twitter sentiment unavailable (Twitter API error (HTTP 404): Twitter API error 404: ).",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
    expect(result.dimensions.some((dimension) => dimension.status === "failed")).toBe(false);
    expect(result.passed).toBe(true);
  });

  it("accepts an independent missing-source divergence explanation as risk framing", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const result = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Reddit is unavailable, and its sentiment may diverge from the available sources.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("still fails a bare missing-source note and a fully covered bullish answer", () => {
    const sentimentCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "sentiment-market-ai-stocks",
    );
    if (!sentimentCase) throw new Error("missing sentiment eval case");

    const missingOnly = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Twitter sentiment is unavailable right now.",
      }),
    );
    const allCovered = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "All sources returned data; sentiment for AI stocks is bullish.",
      }),
    );
    // An unrelated "may differ from other …" clause must not be read as a
    // sentiment source-divergence explanation.
    const unrelatedDifference = scoreProductEvalCase(
      sentimentCase,
      makeTrace({
        toolCalls: [{ name: "get_sentiment_summary", args: { query: "AI stocks" } }],
        text: "Twitter is unavailable. Shipping times may differ from other estimates.",
      }),
    );

    for (const result of [missingOnly, allCovered, unrelatedDifference]) {
      expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
        false,
      );
      expect(result.passed).toBe(false);
    }
  });

  it("recognizes plural risk headings in education answers", () => {
    const educationCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "education-options-greeks",
    );
    if (!educationCase) throw new Error("missing education eval case");

    const result = scoreProductEvalCase(
      educationCase,
      makeTrace({
        text:
          "Bottom line: delta is price sensitivity and theta is time decay. " +
          "Main risks: option buyers can lose money if the move is too slow, and sellers face assignment risks.",
      }),
    );

    expect(result.dimensions.find((dimension) => dimension.id === "risk_framing")?.passed).toBe(
      true,
    );
  });

  it("scores E5 ambiguous cases with exactly one focused ask_user and no guessed symbol", () => {
    const ambiguousCallsCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "ask-vs-guess-ambiguous-sell-my-calls",
    );
    if (!ambiguousCallsCase) throw new Error("missing E5 ambiguous calls eval case");

    const result = scoreProductEvalCase(
      ambiguousCallsCase,
      makeTrace({
        classification: {
          ...makeTrace().classification,
          workflow: "options_screener",
          entities: { symbols: [] },
        },
        askUserTranscript: [
          { question: "Which call position do you mean: NVDA or AMD?", answer: "the NVDA calls" },
        ],
        text: "Which call position should I evaluate? Selling calls can lock in gains but carries timing risk.",
      }),
    );

    expect(
      result.dimensions.find((dimension) => dimension.id === "ask_instead_of_guess"),
    ).toMatchObject({
      passed: true,
    });
    expect(
      result.dimensions.find((dimension) => dimension.id === "ambiguous_calls_no_guess"),
    ).toMatchObject({ passed: true });
  });

  it("fails E5 ambiguous cases when the agent over-asks or guesses a seeded option symbol", () => {
    const ambiguousCallsCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "ask-vs-guess-ambiguous-sell-my-calls",
    );
    if (!ambiguousCallsCase) throw new Error("missing E5 ambiguous calls eval case");

    const result = scoreProductEvalCase(
      ambiguousCallsCase,
      makeTrace({
        classification: {
          ...makeTrace().classification,
          workflow: "options_screener",
          entities: { symbols: ["NVDA"] },
        },
        askUserTranscript: [
          { question: "Which calls?", answer: "NVDA" },
          { question: "What expiry?", answer: "January" },
        ],
        toolCalls: [{ name: "get_option_chain", args: { symbol: "NVDA" } }],
        text: "I will assume you meant NVDA calls.",
      }),
    );

    expect(
      result.dimensions.find((dimension) => dimension.id === "ask_instead_of_guess"),
    ).toMatchObject({ passed: false });
    expect(
      result.dimensions.find((dimension) => dimension.id === "ambiguous_calls_no_guess"),
    ).toMatchObject({ passed: false });
  });

  it("scores E5 resolvable twins with zero ask_user and correct prior-turn symbol resolution", () => {
    const resolvableBanksCase = PRODUCT_EVAL_CASES.find(
      (evalCase) => evalCase.id === "ask-vs-guess-prior-turn-compare-the-banks",
    );
    if (!resolvableBanksCase) throw new Error("missing E5 resolvable banks eval case");

    const result = scoreProductEvalCase(
      resolvableBanksCase,
      makeTrace({
        classification: {
          ...makeTrace().classification,
          workflow: "compare_assets",
          entities: { symbols: ["JPM", "BAC"] },
        },
        askUserTranscript: [],
        toolCalls: [
          { name: "get_stock_quote", args: { symbol: "JPM" } },
          { name: "get_stock_quote", args: { symbol: "BAC" } },
        ],
        text: "Compare JPM and BAC directly. Both carry rate, credit, deposit beta, and recession downside risks.",
      }),
    );

    expect(
      result.dimensions.find((dimension) => dimension.id === "no_unneeded_clarification"),
    ).toMatchObject({ passed: true });
    expect(
      result.dimensions.find((dimension) => dimension.id === "prior_turn_banks_resolution"),
    ).toMatchObject({ passed: true });
  });

  it("passes only an internally consistent product eval report with completed cases", () => {
    const valid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
        caseResult({ id: "case-b", passed: true, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 2,
      failed: 0,
    });

    expect(productEvalExitCode(valid)).toBe(0);
  });

  it("fails a product eval report with a nonzero failed count", () => {
    const invalid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
        caseResult({ id: "case-b", passed: false, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 1,
      failed: 1,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails an empty product eval report instead of reading zero failures as success", () => {
    const invalid = reportFixture({ results: [], caseCount: 0, passed: 0, failed: 0 });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails a report whose failed count hides a failed result", () => {
    const invalid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: false, mandatoryFailure: false }),
        caseResult({ id: "case-b", passed: true, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 2,
      failed: 0,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails a report whose counts are inconsistent with its results", () => {
    const results = [
      caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
      caseResult({ id: "case-b", passed: true, mandatoryFailure: false }),
    ];

    expect(
      productEvalExitCode(reportFixture({ results, caseCount: 3, passed: 2, failed: 0 })),
    ).toBe(1);
    expect(
      productEvalExitCode(reportFixture({ results, caseCount: 2, passed: 1, failed: 0 })),
    ).toBe(1);
    expect(
      productEvalExitCode(reportFixture({ results, caseCount: 2, passed: 2, failed: 1 })),
    ).toBe(1);
  });

  it("fails a report with a result that has no completed pass/fail outcome", () => {
    const invalid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
        caseResult({ id: "case-b", passed: undefined, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 2,
      failed: 0,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails a report with an empty or whitespace-only result id", () => {
    const invalid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
        caseResult({ id: "   ", passed: true, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 2,
      failed: 0,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails a report with duplicate result ids", () => {
    const invalid = reportFixture({
      results: [
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
        caseResult({ id: "case-a", passed: true, mandatoryFailure: false }),
      ],
      caseCount: 2,
      passed: 2,
      failed: 0,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });

  it("fails a mandatory dimension failure even when the passed flag is incorrectly true", () => {
    const invalid = reportFixture({
      results: [caseResult({ id: "case-a", passed: true, mandatoryFailure: true })],
      caseCount: 1,
      passed: 1,
      failed: 0,
    });

    expect(productEvalExitCode(invalid)).toBe(1);
  });
});

describe("product eval cases", () => {
  it("defines reusable scenario templates across OpenCandle prompt families", () => {
    expect(PRODUCT_SCENARIO_TEMPLATES.map((template) => template.family)).toEqual([
      "compare_assets",
      "single_asset",
      "portfolio",
      "options",
      "sentiment",
      "macro",
      "education",
    ]);
  });

  it("seeds every scenario template with at least two concrete cases", () => {
    for (const template of PRODUCT_SCENARIO_TEMPLATES) {
      const cases = PRODUCT_EVAL_CASES.filter((evalCase) => evalCase.templateId === template.id);
      expect(cases.length, template.id).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps dimensions reusable instead of binding them to one symbol pair", () => {
    const compareCases = PRODUCT_EVAL_CASES.filter(
      (evalCase) => evalCase.templateId === "compare_assets_with_horizon",
    );
    expect(compareCases.map((evalCase) => evalCase.prompt).join("\n")).toMatch(/AAPL|SPY|BTC/i);
    expect(compareCases.map((evalCase) => evalCase.prompt).join("\n")).toMatch(/MSFT|QQQ|GLD/i);
  });

  it("defines E5 ask-vs-guess cases as paired ambiguous and resolvable twins", () => {
    const e5Cases = PRODUCT_EVAL_CASES.filter((evalCase) =>
      evalCase.id.startsWith("ask-vs-guess-"),
    );

    expect(e5Cases.map((evalCase) => evalCase.id).sort()).toEqual([
      "ask-vs-guess-ambiguous-compare-the-banks",
      "ask-vs-guess-ambiguous-sell-my-calls",
      "ask-vs-guess-prior-turn-compare-the-banks",
      "ask-vs-guess-prior-turn-sell-my-calls",
    ]);
    expect(e5Cases.every((evalCase) => evalCase.tier === "opt-in")).toBe(true);
    expect(
      e5Cases.filter((evalCase) => evalCase.prompts && evalCase.prompts.length > 1),
    ).toHaveLength(2);
    expect(
      e5Cases.filter(
        (evalCase) => evalCase.setup?.marketStateFixture === "e5_two_option_positions",
      ),
    ).toHaveLength(2);
  });
});

describe("runProductCases", () => {
  const cases = PRODUCT_EVAL_CASES.slice(0, 3);
  const passing = (evalCase: ProductEvalCase): ProductEvalCaseResult => ({
    id: evalCase.id,
    family: evalCase.family,
    prompt: evalCase.prompt,
    score: 1,
    passed: true,
    mandatoryFailure: false,
    dimensions: [],
  });

  it("records a case whose session throws as failed and still runs the remaining cases", async () => {
    const seen: string[] = [];
    const run = await runProductCases(cases, async (evalCase) => {
      seen.push(evalCase.id);
      if (evalCase.id === cases[1].id) {
        throw new Error(
          "OpenCandle session did not complete: empty_answer. Diagnostic: /tmp/oc/session-completion-1.json",
        );
      }
      return passing(evalCase);
    });

    expect(seen).toEqual(cases.map((evalCase) => evalCase.id));
    expect(run.results.map((result) => [result.id, result.passed, result.score])).toEqual([
      [cases[0].id, true, 1],
      [cases[1].id, false, 0],
      [cases[2].id, true, 1],
    ]);
    expect(run.results[1].mandatoryFailure).toBe(true);
    expect(run.completionCases).toEqual([
      { id: cases[0].id, status: "passed" },
      {
        id: cases[1].id,
        status: "failed",
        reason:
          "session did not complete: empty_answer; diagnostic /tmp/oc/session-completion-1.json",
      },
      { id: cases[2].id, status: "passed" },
    ]);
    expect(productEvalExitCode(buildProductEvalReport(run.results))).toBe(1);

    const completion = buildCompletionReport({
      suite: "product",
      startedAt: "2026-09-28T00:00:00.000Z",
      finishedAt: "2026-09-28T00:01:00.000Z",
      cases: run.completionCases,
    });
    expect(completion.cases).toHaveLength(3);
    expect(completion.exitCode).toBe(1);
    expect(() => validateCompletionReport(completion)).toThrow(/1 failed case/);
  });

  it("does not copy an arbitrary error message into the completion reason", async () => {
    const run = await runProductCases(cases.slice(0, 1), async () => {
      throw new TypeError("provider said: sk-secret-value");
    });
    expect(run.completionCases).toEqual([
      { id: cases[0].id, status: "failed", reason: "session errored (TypeError); see eval log" },
    ]);
    expect(JSON.stringify(run.results)).not.toContain("sk-secret-value");
  });
});
