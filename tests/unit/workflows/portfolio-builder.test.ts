import { describe, expect, it } from "vitest";
import type { PortfolioSlots, SlotResolution } from "../../../src/routing/types.js";
import { buildPortfolioWorkflowDefinition } from "../../../src/workflows/portfolio-builder.js";

function makeResolution(overrides: Partial<PortfolioSlots> = {}): SlotResolution<PortfolioSlots> {
  const resolved: PortfolioSlots = {
    budget: 10_000,
    riskProfile: "balanced",
    timeHorizon: "1y_plus",
    assetScope: "diversified_etf_building_blocks",
    positionCount: 6,
    maxSinglePositionPct: 20,
    ...overrides,
  };
  return {
    resolved,
    sources: {
      budget: "user",
      riskProfile: "default",
      timeHorizon: "default",
      assetScope: "default",
      positionCount: "default",
      maxSinglePositionPct: "default",
    },
    defaultsUsed: [
      "riskProfile",
      "timeHorizon",
      "assetScope",
      "positionCount",
      "maxSinglePositionPct",
    ],
    missingRequired: [],
  };
}

function promptAt(index: number, resolution = makeResolution()): string {
  return buildPortfolioWorkflowDefinition(resolution).steps[index]?.prompt ?? "";
}

function followUpPrompts(resolution = makeResolution()): string[] {
  return buildPortfolioWorkflowDefinition(resolution)
    .steps.slice(1)
    .map((step) => step.prompt);
}

describe("buildPortfolioWorkflowDefinition", () => {
  it("returns initial prompt and follow-up messages", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution());
    expect(def.steps[0].prompt).toBeTruthy();
    expect(def.steps[0].prompt).toContain("$10,000");
    expect(def.steps.slice(1)).toBeInstanceOf(Array);
    expect(def.steps.slice(1).length).toBeGreaterThanOrEqual(1);
  });

  it("carries a requested stock/bond split into every step as a constraint (#374)", () => {
    const resolution = makeResolution({ stockBondSplit: { stocks: 60, bonds: 40 } });
    resolution.sources.stockBondSplit = "user";
    const [fetch, risk, synthesize] = buildPortfolioWorkflowDefinition(resolution).steps;

    expect(fetch.prompt).toMatch(/User-specified:.*stock\/bond split \(60% stocks \/ 40% bonds\)/);
    for (const step of [fetch, risk, synthesize]) {
      expect(step.prompt).toContain("60% stocks / 40% bonds");
    }
    expect(promptAt(2)).not.toContain("stocks / ");
  });

  it("initial prompt contains tool instructions", () => {
    expect(promptAt(0)).toContain("get_stock_quote");
  });

  it("follow-up messages include risk check", () => {
    const riskFollowUp = followUpPrompts().find(
      (f) => f.toLowerCase().includes("risk") || f.toLowerCase().includes("diversif"),
    );
    expect(riskFollowUp).toBeTruthy();
  });

  it("follow-up messages include structured presentation", () => {
    const presentFollowUp = followUpPrompts().find(
      (f) => f.toLowerCase().includes("assumption") || f.toLowerCase().includes("table"),
    );
    expect(presentFollowUp).toBeTruthy();
  });

  it("follow-up prompts include length constraints", () => {
    const presentFollowUp = followUpPrompts().find((f) => f.includes("40 lines"));
    expect(presentFollowUp).toBeTruthy();
    expect(presentFollowUp).toContain("1 sentence");
    expect(presentFollowUp).toContain("3 bullet");
  });

  it("risk review asks the agent to address metrics that conflict with a holding role", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution());
    const riskReview = def.steps.find((s) => s.stepType === "risk_review");
    if (!riskReview) throw new Error("Expected risk review step");
    expect(riskReview.prompt).toContain("risk metrics undermine its intended role");
    expect(riskReview.prompt).toContain("lower its allocation");
    expect(riskReview.prompt).toContain("role-equivalent candidate");
    // The step receives selected candidates, not an already-allocated draft.
    expect(riskReview.prompt).toContain("selected candidates");
    expect(riskReview.prompt).toContain("Propose a draft allocation");
    expect(riskReview.prompt).not.toContain("this draft portfolio");
  });

  it("synthesis table includes price, shares, role, and concise rationale guidance", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution());
    const synthesize = def.steps.find((s) => s.stepType === "synthesize");
    if (!synthesize) throw new Error("Expected synthesize step");
    expect(synthesize.prompt).toContain("current price used");
    expect(synthesize.prompt).toContain("estimated shares");
    expect(synthesize.prompt).toContain("role");
    expect(synthesize.prompt).toContain("do not paste company descriptions");
    expect(synthesize.prompt).toContain("Why this fits the horizon");
    expect(synthesize.prompt).toContain("rebalance cadence");
    expect(synthesize.prompt).toContain("tax/account caveats");
    // The final stage names parameters but must carry the earlier disclosure's
    // user/saved/default source attribution forward.
    expect(synthesize.prompt).toContain("source attribution");
    expect(synthesize.prompt).toContain("do not relabel sources");
  });

  it("preserves hard portfolio constraints through every workflow step", () => {
    const def = buildPortfolioWorkflowDefinition(
      makeResolution({ assetScope: "stocks_only", positionCount: 8, maxSinglePositionPct: 15 }),
    );

    expect(def.steps[0]?.prompt).toContain("exactly 8 individual listed common-stock candidates");
    expect(def.steps[0]?.prompt).toContain('eligible universe is "stocks_only"');
    expect(def.steps[1]?.prompt).toContain('asset scope "stocks_only"');
    expect(def.steps[1]?.prompt).toContain("exactly 8 positions");
    expect(def.steps[2]?.prompt).toContain("no position above 15%");
    expect(def.steps[2]?.prompt).toContain("allocations summing to 100%");
  });

  it("allows an incompatibility explanation when the hard allocation constraints cannot sum to 100%", () => {
    const def = buildPortfolioWorkflowDefinition(
      makeResolution({ positionCount: 8, maxSinglePositionPct: 10 }),
    );

    expect(def.steps[2]?.prompt).toContain("mathematically incompatible");
    expect(def.steps[2]?.outputValidation).toBeUndefined();
  });

  it("keeps crypto positions out of stock-only risk and correlation tools", () => {
    const def = buildPortfolioWorkflowDefinition(
      makeResolution({ assetScope: "stocks_and_crypto" }),
    );
    const riskReview = def.steps.find((step) => step.stepType === "risk_review");

    expect(riskReview?.prompt).toContain("get_crypto_history");
    expect(riskReview?.prompt).toContain("Use analyze_correlation only across the stock positions");
    expect(riskReview?.prompt).toContain("Do not send cryptocurrencies to stock-only");
  });

  it("reviews fund risk with analyze_risk and coin risk with crypto history (#375)", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution({ assetScope: "etfs_and_crypto" }));
    const riskReview = def.steps.find((step) => step.stepType === "risk_review");

    expect(riskReview?.prompt).toMatch(/fund candidate[^.]*analyze_risk/);
    expect(riskReview?.prompt).toContain("Use analyze_correlation only across the fund positions");
    expect(riskReview?.prompt).toContain("get_crypto_history");
    expect(riskReview?.prompt).toContain("Do not send cryptocurrencies to stock-only");
  });

  it.each(["etfs_and_crypto", "stocks_and_crypto", "crypto_only"])(
    "asks the %s synthesis for a crypto risk disclosure above the table (#375)",
    (assetScope) => {
      const def = buildPortfolioWorkflowDefinition(makeResolution({ assetScope }));
      const synthesize = def.steps.find((step) => step.stepType === "synthesize");

      expect(synthesize?.prompt).toMatch(
        /above the allocation table[^\n]*crypto share of the portfolio[^\n]*drawdown or volatility the tools returned/,
      );
    },
  );

  it.each(["stocks_and_etfs", "diversified_etf_building_blocks", "stocks_only"])(
    "asks the %s synthesis for no crypto disclosure",
    (assetScope) => {
      const def = buildPortfolioWorkflowDefinition(makeResolution({ assetScope }));
      const synthesize = def.steps.find((step) => step.stepType === "synthesize");

      expect(synthesize?.prompt).not.toMatch(/crypto share of the portfolio/);
    },
  );

  it("asks the synthesis for risk figures the tools returned, not a portfolio-level estimate (#375)", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution());
    const synthesize = def.steps.find((step) => step.stepType === "synthesize");

    expect(synthesize?.prompt).not.toContain("estimated volatility");
    expect(synthesize?.prompt).toMatch(
      /volatility and drawdown the risk tools returned for the holdings[^\n]*no portfolio-level figure/,
    );
  });

  it("keeps a crypto-only portfolio on crypto tools through candidate and risk steps", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution({ assetScope: "crypto_only" }));
    const fetchCandidates = def.steps.find((step) => step.stepType === "fetch_candidates");
    const riskReview = def.steps.find((step) => step.stepType === "risk_review");

    expect(fetchCandidates?.prompt).not.toMatch(/get_stock_quote|get_company_overview/);
    expect(riskReview?.prompt).toContain("get_crypto_history");
    expect(riskReview?.prompt).toContain("canonical CoinGecko id");
    expect(riskReview?.prompt).not.toMatch(/analyze_risk|analyze_correlation/);
    expect(riskReview?.prompt).toMatch(/correlation matrix[^.]*unavailable/);
  });

  it("synthesis step does not emit disclaimer directive", () => {
    const def = buildPortfolioWorkflowDefinition(makeResolution());
    const synthesize = def.steps.find((s) => s.stepType === "synthesize");
    if (!synthesize) throw new Error("Expected synthesize step");
    expect(synthesize.prompt).not.toMatch(/standard disclaimer/i);
    expect(synthesize.prompt).not.toMatch(/end with the standard/i);
    expect(synthesize.prompt).not.toMatch(/\bdisclaimer\b/i);
    expect(synthesize.prompt).not.toMatch(/not financial advice/i);
  });

  describe("risk review lookback window", () => {
    it("maps a long investment horizon to a supported lookback for the risk tools", () => {
      const prompt = promptAt(1, makeResolution({ timeHorizon: "10y" }));
      expect(prompt).toContain(
        "Use a 5y lookback window for analyze_risk and analyze_correlation (investment horizon: 10y).",
      );
      expect(prompt).toContain(
        "The lookback is the historical data period, not the investment horizon.",
      );
      expect(prompt).not.toMatch(/period[^.\n]*10y/);
      expect(prompt).toContain("risk profile for a 10y investment horizon");
    });

    it("maps a month-based horizon to the nearest supported lookback", () => {
      const prompt = promptAt(1, makeResolution({ timeHorizon: "18mo" }));
      expect(prompt).toContain(
        "Use a 2y lookback window for analyze_risk and analyze_correlation (investment horizon: 18mo).",
      );
    });

    it("states the lookback in the stock and crypto risk review too", () => {
      const prompt = promptAt(
        1,
        makeResolution({ assetScope: "stocks_and_crypto", timeHorizon: "3y" }),
      );
      expect(prompt).toContain(
        "Use a 5y lookback window for analyze_risk and analyze_correlation (investment horizon: 3y).",
      );
    });

    it("keeps the investment horizon available for synthesis", () => {
      const prompt = promptAt(2, makeResolution({ timeHorizon: "10y" }));
      expect(prompt).toContain("time horizon (10y)");
      expect(prompt).toContain("for the 10y horizon");
    });

    it("falls back to naming the supported windows when the horizon is unmappable", () => {
      const prompt = promptAt(1, makeResolution({ timeHorizon: "flexible" }));
      expect(prompt).toContain(
        "Use a supported lookback window (6mo, 1y, 2y, or 5y) for analyze_risk and analyze_correlation; do not pass the investment horizon as the period.",
      );
    });
  });
});
