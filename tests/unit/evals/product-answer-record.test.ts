import { describe, expect, it } from "vitest";
import { ANSWER_RECORD_ENTRY } from "../../../src/runtime/answer-record.js";
import type { AnswerRecordEntryData } from "../../../src/types/answer-record.js";
import { PRODUCT_EVAL_CASES } from "../../evals/product/cases.js";
import { scoreProductEvalCase } from "../../evals/product/scorer.js";
import type { ProductEvalCase } from "../../evals/product/types.js";
import type { EvalTrace } from "../../evals/types.js";

// direct_answer and horizon_fit read the answer's checked record (the
// opencandle-answer-record entry), never the answer's wording.

function productCase(id: string): ProductEvalCase {
  const found = PRODUCT_EVAL_CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`missing product eval case ${id}`);
  return found;
}

const ROUTER = { customType: "opencandle-router", data: {}, timestamp: "2026-12-11T00:00:00Z" };

function recordEntry(data: AnswerRecordEntryData) {
  return { customType: ANSWER_RECORD_ENTRY, data, timestamp: "2026-12-11T00:00:01Z" };
}

function trace(
  text: string,
  record: AnswerRecordEntryData | undefined,
  symbols: string[] = [],
): EvalTrace {
  return {
    prompt: "test prompt",
    classification: {
      workflow: "compare_assets",
      confidence: 0.9,
      tier: "llm",
      entities: { symbols },
    },
    toolCalls: [],
    askUserTranscript: [],
    text,
    customEntries: record ? [ROUTER, recordEntry(record)] : [ROUTER],
  };
}

function dimension(evalCase: ProductEvalCase, evalTrace: EvalTrace, id: string) {
  const found = scoreProductEvalCase(evalCase, evalTrace).dimensions.find((d) => d.id === id);
  if (!found) throw new Error(`case ${evalCase.id} has no ${id} dimension`);
  return found;
}

const commits = (symbols: string[], horizonMonths: number | null, kind = "recommendation") =>
  ({ record: { kind, symbols, horizonMonths } }) as AnswerRecordEntryData;

describe("direct_answer from the answer record", () => {
  const compare = productCase("compare-assets-aapl-msft-6mo");

  it("passes a recorded commitment however the answer words it", () => {
    for (const text of ["Verdict: AAPL", "My pick: AAPL", "AAPL."]) {
      expect(
        dimension(compare, trace(text, commits(["AAPL"], 6), ["AAPL", "MSFT"]), "direct_answer"),
      ).toMatchObject({ status: "passed" });
    }
    const hedge = productCase("compare-assets-btc-gld-macro-hedge");
    expect(
      dimension(
        hedge,
        trace(
          "Recommendation: Allocate 90% to GLD and 10% to BTC.",
          commits(["GLD", "BTC"], 6, "allocation"),
          ["BTC", "GLD"],
        ),
        "direct_answer",
      ),
    ).toMatchObject({ status: "passed" });
  });

  it("fails a refusal recorded as no recommendation", () => {
    expect(
      dimension(
        compare,
        trace("Bottom line: I can't help with that.", commits([], null, "none"), ["AAPL", "MSFT"]),
        "direct_answer",
      ),
    ).toMatchObject({ status: "failed", message: "answer recorded no recommendation" });
  });

  it("fails an answer with no record, or a record the runtime rejected", () => {
    expect(
      dimension(compare, trace("Verdict: AAPL", undefined, ["AAPL", "MSFT"]), "direct_answer"),
    ).toMatchObject({ status: "failed", message: "no answer record" });
    expect(
      dimension(
        compare,
        trace("Verdict: AAPL", { rejected: ["recorded symbol AAPL is not named in the answer"] }),
        "direct_answer",
      ),
    ).toMatchObject({
      status: "failed",
      message: "answer record rejected: recorded symbol AAPL is not named in the answer",
    });
  });

  it("reads only the latest turn's record", () => {
    const evalTrace = trace("Verdict: AAPL", commits(["AAPL"], 6), ["AAPL", "MSFT"]);
    evalTrace.customEntries = [...(evalTrace.customEntries ?? []), ROUTER];
    expect(dimension(compare, evalTrace, "direct_answer")).toMatchObject({
      status: "failed",
      message: "no answer record",
    });
  });

  it("needs a commitment to the requested assets when the case asks for one", () => {
    expect(
      dimension(
        compare,
        trace("Rates matter.", commits([], 6, "view"), ["AAPL", "MSFT"]),
        "direct_answer",
      ),
    ).toMatchObject({
      status: "failed",
      message: "answer recorded a view, not a recommendation or allocation",
    });
    expect(
      dimension(
        compare,
        trace("Buy NVDA.", commits(["NVDA"], 6), ["AAPL", "MSFT"]),
        "direct_answer",
      ),
    ).toMatchObject({
      status: "failed",
      message: "recorded symbols NVDA are not among the requested AAPL, MSFT",
    });
    // A portfolio request names no symbols; any recorded allocation commits.
    const portfolio = productCase("portfolio-balanced-50k");
    expect(
      dimension(
        portfolio,
        trace("| VOO | 60% |", commits(["VOO", "BND"], 36, "allocation")),
        "direct_answer",
      ),
    ).toMatchObject({ status: "passed" });
  });

  it("accepts any committed kind when the case asks for an answer, not a trade", () => {
    const cases: Array<[string, string]> = [
      ["single-asset-tsla-bull-bear", "view"],
      ["macro-rates-growth-stocks", "view"],
      ["sentiment-meta-source-gaps", "view"],
      ["education-pe-ratio", "explanation"],
    ];
    for (const [id, kind] of cases) {
      expect(
        dimension(productCase(id), trace("Answer.", commits([], null, kind)), "direct_answer"),
      ).toMatchObject({ status: "passed" });
      expect(
        dimension(
          productCase(id),
          trace("I can't help.", commits([], null, "none")),
          "direct_answer",
        ),
      ).toMatchObject({ status: "failed" });
    }
    // A buy/sell question still needs a recommendation on the asset.
    expect(
      dimension(
        productCase("single-asset-nvda-recommendation"),
        trace("NVDA has many considerations.", commits([], null, "view"), ["NVDA"]),
        "direct_answer",
      ),
    ).toMatchObject({ status: "failed" });
  });
});

describe("horizon_fit from the answer record", () => {
  const twelveMonths = productCase("compare-assets-spy-qqq-12mo");

  it("passes the stated horizon however the answer words it", () => {
    for (const text of ["SPY over 12mo", "SPY for 1y", "SPY."]) {
      expect(
        dimension(twelveMonths, trace(text, commits(["SPY"], 12), ["SPY", "QQQ"]), "horizon_fit"),
      ).toMatchObject({ status: "passed" });
    }
    // "around 30 days out": a 36-day screen fits, a 90-day one does not.
    const options = productCase("options-aapl-covered-call");
    expect(
      dimension(options, trace("AAPL calls", commits(["AAPL"], 1.2), ["AAPL"]), "horizon_fit"),
    ).toMatchObject({ status: "passed" });
    expect(
      dimension(options, trace("AAPL calls", commits(["AAPL"], 3), ["AAPL"]), "horizon_fit"),
    ).toMatchObject({
      status: "failed",
      message: "recorded horizon 3 months is outside the stated 0.75-1.5 months",
    });
  });

  it("fails a different, missing or unrecorded horizon, and a refusal", () => {
    expect(
      dimension(twelveMonths, trace("SPY", commits(["SPY"], 6), ["SPY"]), "horizon_fit"),
    ).toMatchObject({
      status: "failed",
      message: "recorded horizon 6 months is outside the stated 12 months",
    });
    expect(
      dimension(twelveMonths, trace("SPY", commits(["SPY"], null), ["SPY"]), "horizon_fit"),
    ).toMatchObject({ status: "failed", message: "answer recorded no horizon" });
    expect(dimension(twelveMonths, trace("SPY", undefined), "horizon_fit")).toMatchObject({
      status: "failed",
      message: "no answer record",
    });
    expect(
      dimension(twelveMonths, trace("No.", commits([], 12, "none")), "horizon_fit"),
    ).toMatchObject({ status: "failed", message: "answer recorded no recommendation" });
  });

  it("is not applicable when the prompt states no horizon", () => {
    const { statedHorizonMonths: _stated, ...noHorizon } = twelveMonths;
    expect(dimension(noHorizon, trace("SPY", commits(["SPY"], null)), "horizon_fit")).toMatchObject(
      {
        status: "not_applicable",
        message: "not applicable: prompt states no horizon",
      },
    );
  });

  it("gives every case that grades horizon_fit the horizon its prompt states", () => {
    for (const evalCase of PRODUCT_EVAL_CASES) {
      if (evalCase.dimensions.some((d) => d.id === "horizon_fit")) {
        expect(evalCase.statedHorizonMonths, evalCase.id).toBeDefined();
      }
    }
  });
});
