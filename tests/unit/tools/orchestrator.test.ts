import { describe, expect, it } from "vitest";
import {
  buildBearPrompt,
  buildBullPrompt,
  buildComprehensiveAnalysisDefinition,
  buildRebuttalPrompt,
  buildSynthesisPrompt,
  isAnalysisRequest,
  normalizeSymbol,
} from "../../../src/analysts/orchestrator.js";

describe("isAnalysisRequest", () => {
  it.each(["analyze this", "Analyze It", "deep dive on it", "ANALYZE THIS", "analyze gold"])(
    "does not read an ordinary word as a ticker in %j",
    (text) => {
      expect(isAnalysisRequest(text)).toEqual({ match: false });
    },
  );

  it.each(["analyze $NOW", "analyze NOW", "analyze $now", "analyze NVDA"])(
    "takes the ticker the user marked as one in %j",
    (text) => {
      const result = isAnalysisRequest(text);
      expect(result.match).toBe(true);
      expect(result.unconfirmed).toBeUndefined();
    },
  );

  it.each(["analyze apple", "analyze nvda", "ANALYZE APPLE"])(
    "leaves a word that may be a name unconfirmed in %j",
    (text) => {
      expect(isAnalysisRequest(text)).toMatchObject({ match: true, unconfirmed: true });
    },
  );

  it.each([
    ["analyze $TSLA", "TSLA"],
    ["full analysis of MSFT", "MSFT"],
    ["deep dive on NVDA", "NVDA"],
    ["ANALYZE aapl", "AAPL"],
    ["analyze BRK.B", "BRK.B"],
  ])("matches %s", (input, symbol) => {
    expect(isAnalysisRequest(input)).toMatchObject({ match: true, symbol });
  });

  it("does not match random text", () => {
    expect(isAnalysisRequest("what is the price of AAPL").match).toBe(false);
    expect(isAnalysisRequest("hello world").match).toBe(false);
    expect(isAnalysisRequest("").match).toBe(false);
  });
});

describe("normalizeSymbol", () => {
  it("accepts plain tickers", () => {
    expect(normalizeSymbol("aapl")).toBe("AAPL");
  });

  it("accepts class-share tickers with dots and slashes", () => {
    expect(normalizeSymbol("brk.b")).toBe("BRK.B");
    expect(normalizeSymbol("rds/a")).toBe("RDS/A");
  });

  it("rejects invalid symbols", () => {
    expect(normalizeSymbol("hello world")).toBeUndefined();
    expect(normalizeSymbol("TOO-LONG")).toBeUndefined();
  });
});

describe("comprehensive analysis follow-up prompts", () => {
  function followUpPrompts(symbol: string) {
    return buildComprehensiveAnalysisDefinition(symbol)
      .steps.slice(1)
      .map((step) => step.prompt);
  }

  it("includes symbol in every analyst prompt", () => {
    const texts = followUpPrompts("TSLA");
    for (const text of texts) {
      expect(text).toContain("TSLA");
    }
  });

  it("requires structured SIGNAL/CONVICTION/THESIS from each analyst", () => {
    const texts = followUpPrompts("AAPL");
    // Each of the 5 analyst prompts (indices 0-4) should require the voting format
    for (let i = 0; i < 5; i++) {
      expect(texts[i]).toContain("SIGNAL:");
      expect(texts[i]).toContain("CONVICTION:");
      expect(texts[i]).toContain("THESIS:");
    }
  });

  it("never sends the crypto Fear & Greed index into a stock analysis", () => {
    const prompts = buildComprehensiveAnalysisDefinition("AAPL").steps.map((step) => step.prompt);
    expect(prompts.join("\n")).not.toContain("get_fear_greed");
    for (const prompt of prompts.slice(1, 9)) {
      expect(prompt).toContain(
        "Fear & Greed index measures crypto, not stocks. Unless AAPL is a crypto asset",
      );
    }
  });

  it("ends with a validation check as the final follow-up", () => {
    const texts = followUpPrompts("AAPL");
    const validation = texts[9];
    expect(validation).toContain("[Validation");
    expect(validation.toLowerCase()).toMatch(/verify|check|validated/);
  });
});

describe("debate prompt generation", () => {
  it("bull prompt contains the symbol and required output markers", () => {
    const prompt = buildBullPrompt("AAPL");
    expect(prompt).toContain("AAPL");
    expect(prompt).toContain("BULL THESIS:");
    expect(prompt).toContain("KEY RISK TO THIS THESIS:");
  });

  it("bear prompt contains the symbol and required output markers", () => {
    const prompt = buildBearPrompt("AAPL");
    expect(prompt).toContain("AAPL");
    expect(prompt).toContain("BEAR THESIS:");
    expect(prompt).toContain("WHAT WOULD CHANGE MY MIND:");
  });

  it("rebuttal prompt contains the symbol, self-gating signals, and output markers", () => {
    const prompt = buildRebuttalPrompt("AAPL");
    expect(prompt).toContain("AAPL");
    expect(prompt).toContain("SIGNAL: BUY");
    expect(prompt).toContain("SIGNAL: SELL");
    expect(prompt).toContain("REBUTTAL SKIPPED");
    expect(prompt).toContain("CONCESSIONS:");
    expect(prompt).toContain("REMAINING CONVICTION:");
  });
});

describe("buildSynthesisPrompt", () => {
  it("requires debate-aware output markers", () => {
    const prompt = buildSynthesisPrompt("AAPL");
    expect(prompt).toContain("DATA GAPS:");
    expect(prompt).toContain("VERDICT:");
    expect(prompt).toContain("CONFIDENCE:");
    expect(prompt).toContain("DEBATE WINNER:");
    expect(prompt).toContain("REVERSAL CONDITION:");
  });
});

describe("buildComprehensiveAnalysisDefinition", () => {
  it("always returns 11 steps including the debate sequence", () => {
    const def = buildComprehensiveAnalysisDefinition("AAPL");
    expect(def.steps).toHaveLength(11);
    expect(def.steps.map((s) => s.stepType)).toEqual([
      "initial_fetch",
      "analyst_valuation",
      "analyst_momentum",
      "analyst_options",
      "analyst_contrarian",
      "analyst_risk",
      "debate_bull",
      "debate_bear",
      "debate_rebuttal",
      "synthesis",
      "validation",
    ]);
  });

  it("only the rebuttal debate step is skippable for programmatic consensus gating", () => {
    const def = buildComprehensiveAnalysisDefinition("AAPL");
    const debateSteps = def.steps.filter((s) => s.stepType.startsWith("debate_"));
    expect(debateSteps).toHaveLength(3);
    expect(debateSteps.map((step) => [step.stepType, step.skippable])).toEqual([
      ["debate_bull", false],
      ["debate_bear", false],
      ["debate_rebuttal", true],
    ]);
  });

  it("synthesis step is not skippable", () => {
    const def = buildComprehensiveAnalysisDefinition("AAPL");
    const synthesis = def.steps.find((s) => s.stepType === "synthesis");
    expect(synthesis).toBeDefined();
    if (!synthesis) throw new Error("synthesis step missing");
    expect(synthesis.skippable).toBe(false);
  });
});
