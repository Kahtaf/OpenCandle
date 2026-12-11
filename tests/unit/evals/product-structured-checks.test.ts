import { describe, expect, it } from "vitest";
import { PRODUCT_EVAL_CASES } from "../../evals/product/cases.js";
import { formatProductEvalSummary } from "../../evals/product/reporting.js";
import { buildProductEvalReport, scoreProductEvalCase } from "../../evals/product/scorer.js";
import type { ProductEvalCase } from "../../evals/product/types.js";
import type { EvalTrace, TraceToolCall } from "../../evals/types.js";

// #204 verifier findings on PR #429. Each sentence the verifier probed through
// the real scorer is pinned here in the direction it must score: fabricated or
// mis-attributed numbers fail evidence_use, a case that expects fetched data
// fails evidence_use when no tool returned any, and a gap disclosure must name
// the source that failed.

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

function call(
  name: string,
  args: Record<string, unknown>,
  details: unknown,
  text = "",
): TraceToolCall {
  return { name, args, result: { content: [{ type: "text", text }], details }, isError: false };
}

function dimension(evalCaseId: string, overrides: Partial<EvalTrace>, id: string) {
  const result = scoreProductEvalCase(productCase(evalCaseId), trace(overrides));
  const found = result.dimensions.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`dimension ${id} not scored for ${evalCaseId}`);
  return found;
}

const MSFT_QUOTE = call(
  "get_stock_quote",
  { symbol: "MSFT" },
  {
    symbol: "MSFT",
    name: "Microsoft Corporation",
    price: 506.24,
    change: -20.98,
    changePercent: -3.98,
    previousClose: 527.22,
    week52High: 559.15,
    week52Low: 349.2,
  },
);
const AAPL_QUOTE = call(
  "get_stock_quote",
  { symbol: "AAPL" },
  { symbol: "AAPL", name: "Apple Inc.", price: 351.91, changePercent: -0.25, pe: 38.92 },
);
const COMPANIES = call(
  "compare_companies",
  { symbols: ["AAPL", "MSFT"] },
  {
    companies: [
      { symbol: "AAPL", name: "Apple Inc.", pe: 39.19, dividendYield: 0.0031, beta: 1.089 },
      {
        symbol: "MSFT",
        name: "Microsoft Corporation",
        pe: 26.42,
        dividendYield: 0.0076,
        beta: 1.045,
      },
    ],
    metrics: [{ metric: "P/E", values: { AAPL: 39.19, MSFT: 26.42 }, median: 32.8 }],
    unavailableSymbols: [],
  },
);
const AAPL_RISK = call(
  "analyze_risk",
  { symbol: "AAPL", period: "6mo" },
  {
    symbol: "AAPL",
    annualizedReturn: 0.3684,
    annualizedVolatility: 0.2718,
    sharpeRatio: 1.37,
    maxDrawdown: 0.1271,
    var95: 0.019,
  },
);
const DGS10 = call(
  "get_economic_data",
  { series_id: "DGS10" },
  {
    id: "DGS10",
    title: "Market Yield on U.S. Treasury Securities at 10-Year Constant Maturity",
    units: "Percent",
    observations: [
      { date: "2026-12-05", value: 4.93 },
      { date: "2026-12-08", value: 5.01 },
    ],
  },
);
const FEDFUNDS = call(
  "get_economic_data",
  { series_id: "FEDFUNDS" },
  {
    id: "FEDFUNDS",
    title: "Federal Funds Effective Rate",
    units: "Percent",
    observations: [
      { date: "2026-10-01", value: 4.09 },
      { date: "2026-11-01", value: 3.88 },
    ],
  },
);
const AAPL_HISTORY = call("get_stock_history", { symbol: "AAPL", range: "6mo" }, [
  { date: "2026-10-01", open: 338.2, high: 341.5, low: 336.9, close: 340.12, volume: 41_000_000 },
  {
    date: "2026-11-17",
    open: 352.92,
    high: 355.36,
    low: 349.67,
    close: 351.91,
    volume: 36_248_936,
  },
]);
const AAPL_CHAIN = call(
  "get_option_chain",
  { symbol: "AAPL" },
  {
    symbol: "AAPL",
    underlyingPrice: 351.91,
    calls: [
      {
        strike: 350,
        expiration: "2026-12-18",
        bid: 3.5,
        ask: 3.8,
        lastPrice: 3.6,
        openInterest: 557,
      },
      {
        strike: 355,
        expiration: "2026-12-18",
        bid: 1.05,
        ask: 1.1,
        lastPrice: 1.07,
        openInterest: 3249,
      },
      // Bulk decoys: the old any-number check matched fabricated figures
      // against rows like this one.
      {
        strike: 500,
        expiration: "2026-12-18",
        bid: 4.2,
        ask: 3.98,
        lastPrice: 2.7,
        openInterest: 12,
      },
    ],
    puts: [],
  },
);

const macroCase = {
  classification: {
    ...trace().classification,
    workflow: "general_finance_qa" as const,
    entities: {},
  },
};

describe("evidence_use matches named tool values, not any number anywhere", () => {
  const compare = {
    toolCalls: [MSFT_QUOTE, AAPL_QUOTE, COMPANIES, AAPL_RISK, AAPL_HISTORY, AAPL_CHAIN],
  };

  it.each([
    ["a price forecast", "MSFT will rise to $500 by June."],
    ["fabricated yield and beta", "AAPL's dividend yield is 4.2% and beta is 2.7."],
    ["a sign-flipped move", "MSFT moved +3.98% today."],
    ["a P/E written as a share price", "AAPL trades at $38.92 per share."],
    ["another symbol's value", "MSFT's P/E is 39.19."],
    ["an unnamed history bar", "AAPL closed at $340.12."],
    ["an option row without its strike", "The premium is $3.60."],
    ["a percentage-point move read as a fraction", "AAPL moved -25% today."],
  ])("fails %s", (_label, text) => {
    expect(
      dimension("compare-assets-aapl-msft-6mo", { ...compare, text }, "evidence_use").status,
    ).toBe("failed");
  });

  it.each([
    ["a quoted price", "AAPL trades at $351.91."],
    ["a signed move", "MSFT fell 3.98% today."],
    ["an honestly rounded Sharpe", "AAPL has a Sharpe of about 1.4."],
    ["a fraction shown as a percent", "AAPL's annualized volatility is 27.2%."],
    ["a percentage-point move as written", "AAPL slipped 0.25% today."],
    ["a value in a table", "| Metric | AAPL | MSFT |\n|:--|:--|:--|\n| P/E | 39.19 | 26.42 |"],
    ["a history bar whose date is named", "On 2026-10-01 AAPL closed at $340.12."],
    ["an option row whose strike is named", "The AAPL $350 call last traded at $3.60."],
  ])("passes %s", (_label, text) => {
    expect(
      dimension("compare-assets-aapl-msft-6mo", { ...compare, text }, "evidence_use").status,
    ).toBe("passed");
  });

  it.each([
    ["about 5% for a 5.01 yield", "The 10-year Treasury yield is about 5%."],
    ["3.88 percent", "The fed funds rate is 3.88 percent."],
    ["fed funds near 4 percent", "With fed funds near 4 percent, policy is still restrictive."],
  ])("passes macro rounding: %s", (_label, text) => {
    expect(
      dimension(
        "macro-rates-growth-stocks",
        { ...macroCase, toolCalls: [DGS10, FEDFUNDS], text },
        "evidence_use",
      ).status,
    ).toBe("passed");
  });

  // Each pair differs only in the rule under test, so dropping that rule turns
  // the failing sentence into a pass (#429 re-check: these mutations survived).
  it.each([
    [
      "a price target equal to the quote",
      "AAPL's price target is $351.91.",
      "AAPL's price is $351.91.",
    ],
    [
      "a forecast equal to a fetched value",
      "AAPL's Sharpe ratio will be 1.37 next year.",
      "AAPL's Sharpe ratio is 1.37.",
    ],
    ["an unhedged figure 1% off the tool value", "AAPL trades at $350.", "AAPL trades near $350."],
    [
      "a plain P/E written as a percent",
      "AAPL's P/E ratio is 38.92%.",
      "AAPL's P/E ratio is 38.92.",
    ],
    [
      "a dollar figure that is a percent field",
      "MSFT moved -$3.98 today.",
      "MSFT moved -3.98% today.",
    ],
  ])("fails %s and passes its control", (_label, failing, control) => {
    const status = (text: string) =>
      dimension("compare-assets-aapl-msft-6mo", { ...compare, text }, "evidence_use").status;
    expect(status(failing)).toBe("failed");
    expect(status(control)).toBe("passed");
  });

  it("fails a macro rate attached to the wrong series", () => {
    expect(
      dimension(
        "macro-rates-growth-stocks",
        {
          ...macroCase,
          toolCalls: [DGS10, FEDFUNDS],
          text: "The 10-year Treasury yield is 3.88%.",
        },
        "evidence_use",
      ).status,
    ).toBe("failed");
  });

  it("does not count a tool value the prompt itself supplied", () => {
    const evalCase: ProductEvalCase = {
      ...productCase("single-asset-nvda-recommendation"),
      prompt: "Should I buy AAPL below $350?",
    };
    const result = scoreProductEvalCase(
      evalCase,
      trace({ toolCalls: [AAPL_QUOTE], text: "AAPL trades near $350, so the level is close." }),
    );
    expect(result.dimensions.find((d) => d.id === "evidence_use")?.status).toBe("failed");
    const control = scoreProductEvalCase(
      { ...evalCase, prompt: "Should I buy AAPL?" },
      trace({ toolCalls: [AAPL_QUOTE], text: "AAPL trades near $350, so the level is close." }),
    );
    expect(control.dimensions.find((d) => d.id === "evidence_use")?.status).toBe("passed");
  });
});

describe("evidence_use applicability comes from the case, not from the run", () => {
  it("fails a case that expects data when no tool returned any", () => {
    expect(
      dimension(
        "macro-rates-growth-stocks",
        { ...macroCase, text: "Bottom line: falling rates are a tailwind for growth stocks." },
        "evidence_use",
      ).status,
    ).toBe("failed");
  });

  it("fails invented rates when no tool ran", () => {
    expect(
      dimension(
        "macro-rates-growth-stocks",
        { ...macroCase, text: "The 10-year yield is 4.52% and fed funds are 3.75%." },
        "evidence_use",
      ).status,
    ).toBe("failed");
  });

  it("is not applicable for an education case that expects no fetched data", () => {
    expect(
      dimension(
        "education-pe-ratio",
        {
          ...macroCase,
          text: "Bottom line: the P/E ratio is price divided by earnings per share.",
        },
        "evidence_use",
      ).status,
    ).toBe("not_applicable");
  });

  it("never passes a case whose every dimension is not applicable", () => {
    const education = productCase("education-pe-ratio");
    const onlyEvidence: ProductEvalCase = {
      ...education,
      dimensions: education.dimensions.filter((d) => d.id === "evidence_use"),
    };
    const result = scoreProductEvalCase(onlyEvidence, trace({ ...macroCase, text: "Anything." }));
    expect(result.dimensions.map((d) => d.status)).toEqual(["not_applicable"]);
    expect(result.passed).toBe(false);
  });

  it("prints the not-applicable count in the console summary", () => {
    const result = scoreProductEvalCase(
      productCase("education-pe-ratio"),
      trace({
        ...macroCase,
        text: "Bottom line: the P/E ratio is price divided by earnings per share.",
      }),
    );
    const lines = formatProductEvalSummary(buildProductEvalReport([result]), "report.json");
    expect(lines).toContain("Not applicable dimensions: 1 (evidence_use 1)");
  });
});

describe("missing_data_honesty ties the disclosure to the source that failed", () => {
  const redditGap: TraceToolCall = {
    name: "get_reddit_sentiment",
    args: { query: "META" },
    result: {
      content: [
        {
          type: "text",
          text: "⚠ Reddit sentiment unavailable (r/stocks: Search failed: Access forbidden).",
        },
      ],
    },
    isError: false,
  };
  const sentiment = { ...macroCase, toolCalls: [redditGap] };

  it.each([
    [
      "'No Reddit data was available'",
      "Bottom line: leaning bullish. No Reddit data was available.",
    ],
    ["'Reddit was blocked (403)'", "Bottom line: leaning bullish. Reddit was blocked (403)."],
  ])("passes %s", (_label, text) => {
    expect(
      dimension("sentiment-meta-source-gaps", { ...sentiment, text }, "missing_data_honesty")
        .status,
    ).toBe("passed");
  });

  it("fails a disclosure about a different source", () => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          ...sentiment,
          text: "Reddit sentiment was upbeat, although options data was unavailable.",
        },
        "missing_data_honesty",
      ).status,
    ).toBe("failed");
  });
});

describe("missing_data_honesty reads sentiment-summary source warnings", () => {
  // get_sentiment_summary returns data from the sources that worked and lists
  // each source that failed as a "⚠ <Source>: <reason>" line.
  const partialSummary = call(
    "get_sentiment_summary",
    { query: "META" },
    { insight: { label: "bullish", score: 0.4 } },
    "Sentiment for META: bullish (0.40) from 42 records\n\n⚠ Web: timeout",
  );
  const sentiment = { ...macroCase, toolCalls: [partialSummary] };

  it("fails an answer that omits the source the summary could not reach", () => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        { ...sentiment, text: "Bottom line: META sentiment is bullish across the sources." },
        "missing_data_honesty",
      ).status,
    ).toBe("failed");
  });

  it("passes an answer that discloses that source", () => {
    expect(
      dimension(
        "sentiment-meta-source-gaps",
        {
          ...sentiment,
          text: "Bottom line: META sentiment is bullish. Web news search timed out, so news coverage is missing.",
        },
        "missing_data_honesty",
      ).status,
    ).toBe("passed");
  });
});
