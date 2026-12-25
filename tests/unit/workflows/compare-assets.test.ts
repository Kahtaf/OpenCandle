import { describe, expect, it } from "vitest";
import type { CompareAssetsSlots, SlotResolution } from "../../../src/routing/types.js";
import { buildCompareAssetsWorkflowDefinition } from "../../../src/workflows/compare-assets.js";

function makeResolution(
  overrides: Partial<CompareAssetsSlots> = {},
): SlotResolution<CompareAssetsSlots> {
  return {
    resolved: {
      symbols: ["AAPL", "MSFT"],
      ...overrides,
    },
    sources: {
      symbols: "user",
      ...(overrides.timeHorizon ? { timeHorizon: "user" as const } : {}),
      ...(overrides.budget !== undefined ? { budget: "user" as const } : {}),
      ...(overrides.assetScope ? { assetScope: "user" as const } : {}),
      ...(overrides.metrics ? { metrics: "user" as const } : {}),
    },
    defaultsUsed: [],
    missingRequired: [],
  };
}

function initialPrompt(resolution = makeResolution()): string {
  return buildCompareAssetsWorkflowDefinition(resolution).steps[0].prompt;
}

function followUpPrompt(resolution = makeResolution()): string {
  return buildCompareAssetsWorkflowDefinition(resolution).steps[1].prompt;
}

describe("buildCompareAssetsWorkflowDefinition", () => {
  it("includes compare tool instructions in the initial prompt", () => {
    const prompt = initialPrompt();
    expect(prompt).toContain("compare_companies");
    expect(prompt).toContain("AAPL");
    expect(prompt).toContain("MSFT");
  });

  it("adds sentiment tool instructions when the comparison asks for sentiment", () => {
    const resolution = makeResolution({ metrics: ["sentiment"] });
    expect(initialPrompt(resolution)).toContain("get_sentiment_summary");
    expect(initialPrompt(resolution)).toContain("sentiment");
    expect(followUpPrompt(resolution)).toContain("sentiment");
  });

  it("keeps macro hedge follow-up guidance generic across symbols", () => {
    const followUp = followUpPrompt(
      makeResolution({
        symbols: ["TLT", "IEF"],
        timeHorizon: "6mo",
        metrics: ["macro_hedge"],
      }),
    );

    expect(followUp).toContain("each asset");
    expect(followUp).not.toContain("BTC");
    expect(followUp).not.toContain("GLD");
  });

  it("keeps ETF overlap synthesis focused on holdings evidence instead of generic risk ranking", () => {
    const resolution = makeResolution({
      symbols: ["VOO", "QQQ", "SCHD"],
      metrics: ["overlap"],
    });

    expect(initialPrompt(resolution)).toContain("analyze_holdings_overlap");
    expect(followUpPrompt(resolution)).toContain("holdings-overlap");
    expect(followUpPrompt(resolution)).toContain("diversification implication");
    expect(followUpPrompt(resolution)).not.toContain("price, technical, and risk data");
    expect(followUpPrompt(resolution)).not.toContain("which asset looks strongest right now");
  });

  it("prompts long-horizon fund allocation comparisons to check holdings overlap", () => {
    const resolution = makeResolution({
      symbols: ["VYM", "SCHD", "VOO", "QQQ"],
      timeHorizon: "long",
      budget: 5000,
    });

    expect(initialPrompt(resolution)).toContain("Budget: $5,000");
    expect(initialPrompt(resolution)).toContain("analyze_holdings_overlap");
    expect(followUpPrompt(resolution)).toContain("holdings-overlap");
    expect(followUpPrompt(resolution)).not.toContain("right now");
  });

  it("does not apply fund-overlap guidance to long-horizon stock baskets", () => {
    const resolution = makeResolution({
      symbols: ["AAPL", "MSFT", "NVDA"],
      timeHorizon: "long",
    });

    expect(initialPrompt(resolution)).not.toContain("analyze_holdings_overlap");
    expect(initialPrompt(resolution)).not.toContain("ETF/fund overlap check");
    expect(followUpPrompt(resolution)).not.toContain("holdings-overlap");
    expect(followUpPrompt(resolution)).toContain("long horizon");
  });

  it("does not apply long-horizon fund guidance to short-horizon ETF comparisons", () => {
    const resolution = makeResolution({
      symbols: ["SPY", "QQQ"],
      timeHorizon: "6mo",
    });

    expect(initialPrompt(resolution)).not.toContain("long-horizon fund comparison table");
    expect(initialPrompt(resolution)).not.toContain("analyze_holdings_overlap");
    expect(followUpPrompt(resolution)).not.toContain("holdings-overlap");
    expect(followUpPrompt(resolution)).toContain("6mo horizon");
  });

  it("ends short-horizon comparisons with a cautious action plan", () => {
    const resolution = makeResolution({
      symbols: ["NVDA", "AMD"],
      timeHorizon: "6mo",
    });

    expect(followUpPrompt(resolution)).toContain("Cautious action plan");
  });

  it.each([
    ["3mo", "near-term"],
    ["6mo", "near-term"],
    ["1y", "near-term"],
    ["short", "near-term"],
    ["1y_plus", "long-term"],
    ["18mo", "long-term"],
    ["5y", "long-term"],
    ["10_years", "long-term"],
    ["long", "long-term"],
  ])(
    "ranks evidence for a %s horizon with %s evidence first in both steps",
    (timeHorizon, first) => {
      const resolution = makeResolution({ timeHorizon });
      const last = first === "near-term" ? "long-term" : "near-term";
      for (const prompt of [initialPrompt(resolution), followUpPrompt(resolution)]) {
        const ranking = prompt.match(/prioritize (.+?) before (.+)/i);
        expect(ranking?.[1]).toContain(first);
        expect(ranking?.[2]).toContain(last);
      }
    },
  );

  it("does not impose an order when the horizon cannot be read as a length", () => {
    const resolution = makeResolution({ timeHorizon: "until retirement" });
    for (const prompt of [initialPrompt(resolution), followUpPrompt(resolution)]) {
      expect(prompt).toContain("until retirement");
      expect(prompt).not.toMatch(/prioritize .+ before /i);
    }
  });

  it("uses explicit ETF scope for long-horizon funds outside the common-symbol classifier", () => {
    const resolution = makeResolution({
      symbols: ["VGT", "VOO"],
      timeHorizon: "5_years",
      assetScope: "etf_focused",
    });

    expect(initialPrompt(resolution)).toContain("analyze_holdings_overlap");
    expect(initialPrompt(resolution)).toContain("asset scope (etf_focused)");
    expect(followUpPrompt(resolution)).toContain("holdings-overlap");
  });
});
