import { describe, expect, it } from "vitest";
import type { EvidenceRecord, ToolEvidenceOutcome } from "../../../src/runtime/evidence.js";
import type { PromptValidationContext } from "../../../src/runtime/prompt-step.js";
import { createPortfolioEvidenceValidation } from "../../../src/workflows/portfolio-output-validation.js";

function toolEvidence(
  tool: string,
  outcome: ToolEvidenceOutcome,
  overrides: Partial<EvidenceRecord["value"]> = {},
): EvidenceRecord {
  return {
    label: `tool:${tool}`,
    value: {
      tool,
      args: "{}",
      outcome,
      resultDigest: { preview: "{}", totalLength: 2 },
      startedAt: "2026-09-25T00:00:00.000Z",
      completedAt: "2026-09-25T00:00:01.000Z",
      ...overrides,
    },
    provenance: { source: "computed", provider: tool, timestamp: "2026-09-25T00:00:01.000Z" },
  };
}

const WHOLE_PORTFOLIO_RISK_GAP =
  "Risk check incomplete: risk metrics were unavailable from the data provider, so volatility, drawdown, and correlation were not checked for this portfolio draft. Treat the allocation as unverified and review each position's risk before investing.";

function context(
  currentEvidence: EvidenceRecord[],
  priorEvidence: EvidenceRecord[] = [],
): PromptValidationContext {
  return { stepType: "fetch_candidates", currentEvidence, priorEvidence };
}

describe("createPortfolioEvidenceValidation", () => {
  it("rejects fetch_candidates when no pricing tool evidence was captured", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "diversified_etf_building_blocks",
    });

    const errors = validation.validate("| VOO | 18% | $474.96 |", context([]));

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/no usable market price evidence/i);
  });

  it("accepts fetch_candidates after a completed stock quote", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "diversified_etf_building_blocks",
    });

    const errors = validation.validate(
      "| VOO | 18% | $474.96 |",
      context([toolEvidence("get_stock_quote", "ok")]),
    );

    expect(errors).toEqual([]);
  });

  it("does not treat errored or unavailable tool results as usable market evidence", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "diversified_etf_building_blocks",
    });

    const errors = validation.validate(
      "| VOO | 18% | $474.96 |",
      context([
        toolEvidence("get_stock_quote", "error"),
        toolEvidence("get_stock_quote", "unavailable"),
      ]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/no usable market price evidence/i);
  });

  it("accepts pricing evidence carried over from a prior step", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "stocks_only",
    });

    const errors = validation.validate(
      "| AAPL | 40% |",
      context([], [toolEvidence("get_stock_quote", "ok")]),
    );

    expect(errors).toEqual([]);
  });

  it("requires risk or correlation evidence before risk_review can advance", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "diversified_etf_building_blocks",
    });

    const errors = validation.validate(
      "Volatility is moderate; average correlation is 0.35.",
      context([toolEvidence("get_stock_quote", "ok")]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/no usable risk or correlation evidence/i);
  });

  it("accepts completed risk or correlation evidence for risk_review", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "diversified_etf_building_blocks",
    });

    expect(
      validation.validate("Risk reviewed.", context([toolEvidence("analyze_risk", "ok")])),
    ).toEqual([]);
    expect(
      validation.validate("Risk reviewed.", context([toolEvidence("analyze_correlation", "ok")])),
    ).toEqual([]);
  });

  it("accepts dated crypto history as risk evidence for crypto scopes without requiring correlation", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_and_crypto",
    });

    const errors = validation.validate(
      "Crypto drawdown reviewed from dated history.",
      context([toolEvidence("get_crypto_history", "ok")]),
    );

    expect(errors).toEqual([]);
  });

  it("requires ETF and coin risk evidence for an ETFs-plus-crypto portfolio (#375)", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "etfs_and_crypto",
    });

    expect(
      validation.validate(
        "Risk reviewed.",
        context([toolEvidence("analyze_risk", "ok")], [toolEvidence("get_crypto_price", "ok")]),
      ),
    ).toEqual([expect.stringMatching(/no usable risk.*cryptocurrency positions/i)]);
    expect(
      validation.validate(
        "Risk reviewed.",
        context([toolEvidence("analyze_risk", "ok"), toolEvidence("get_crypto_history", "ok")]),
      ),
    ).toEqual([]);
  });

  it("does not let crypto history fetched in an earlier step satisfy risk_review for a mixed scope", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_and_crypto",
    });

    const errors = validation.validate(
      "Crypto drawdown reviewed.",
      context([toolEvidence("get_stock_quote", "ok")], [toolEvidence("get_crypto_history", "ok")]),
    );

    expect(errors).toEqual([
      expect.stringMatching(/no usable risk or correlation evidence.*stock positions/i),
      expect.stringMatching(/no usable risk or correlation evidence.*cryptocurrency positions/i),
    ]);
  });

  it("accepts a crypto portfolio whose risk_review makes its own history call", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "crypto_only",
    });

    const errors = validation.validate(
      "Crypto drawdown reviewed.",
      context(
        [toolEvidence("get_crypto_history", "ok")],
        [toolEvidence("get_crypto_history", "ok")],
      ),
    );

    expect(errors).toEqual([]);
  });

  it("does not accept stock risk tools as risk evidence for a crypto-only scope", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "crypto_only",
    });

    const errors = validation.validate(
      "Risk reviewed.",
      context([toolEvidence("analyze_risk", "ok"), toolEvidence("analyze_correlation", "ok")]),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/no usable risk or correlation evidence/i);
  });

  it("accepts crypto history as risk evidence for an unrecognized scope that mentions crypto", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "crypto_heavy_growth",
    });

    const errors = validation.validate(
      "Risk reviewed.",
      context([toolEvidence("get_crypto_history", "ok")]),
    );

    expect(errors).toEqual([]);
  });

  it("does not count crypto history as risk evidence for a stock-only scope", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_only",
    });

    const errors = validation.validate(
      "Risk reviewed.",
      context([toolEvidence("get_crypto_history", "ok")]),
    );

    expect(errors).toHaveLength(1);
  });

  describe("risk evidence per asset class in a mixed stock and crypto portfolio", () => {
    const mixedRisk = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_and_crypto",
    });
    const fetched = [
      toolEvidence("get_stock_quote", "ok", { args: '{"symbol":"NVDA"}' }),
      toolEvidence("get_stock_quote", "ok", { args: '{"symbol":"MSFT"}' }),
      toolEvidence("get_crypto_price", "unavailable", { args: '{"id":"solana"}' }),
    ];
    const stockRisk = [
      toolEvidence("analyze_risk", "ok", { args: '{"symbol":"NVDA"}' }),
      toolEvidence("analyze_risk", "ok", { args: '{"symbol":"MSFT"}' }),
    ];
    const cryptoHistory = (outcome: ToolEvidenceOutcome) =>
      toolEvidence("get_crypto_history", outcome, { args: '{"id":"solana","symbol":"SOL"}' });

    it("does not pass on stock risk alone when every crypto history call was unavailable", () => {
      const step = context([...stockRisk, cryptoHistory("unavailable")], fetched);

      expect(mixedRisk.validate("Risk reviewed.", step)).toEqual([
        expect.stringMatching(/no usable risk or correlation evidence.*cryptocurrency positions/i),
      ]);
      const gap = mixedRisk.evidenceGap?.(step, "Risk reviewed.");
      expect(gap).toMatch(/^Risk check incomplete for the cryptocurrency positions/);
      expect(gap).not.toMatch(/stock/i);
    });

    it("fails closed when the coins were never risk-checked at all", () => {
      const step = context(stockRisk, fetched);

      expect(mixedRisk.validate("Risk reviewed.", step)).toHaveLength(1);
      expect(mixedRisk.evidenceGap?.(step, "Risk reviewed.")).toBeUndefined();
    });

    it("passes when both the stocks and the coins have risk evidence", () => {
      expect(
        mixedRisk.validate("Risk reviewed.", context([...stockRisk, cryptoHistory("ok")], fetched)),
      ).toEqual([]);
    });

    it("discloses the whole-portfolio gap when every risk call was unavailable", () => {
      const step = context(
        [
          toolEvidence("analyze_risk", "unavailable"),
          toolEvidence("analyze_risk", "unavailable"),
          cryptoHistory("unavailable"),
        ],
        fetched,
      );

      expect(mixedRisk.validate("Risk reviewed.", step)).toHaveLength(2);
      expect(mixedRisk.evidenceGap?.(step, "Risk reviewed.")).toBe(WHOLE_PORTFOLIO_RISK_GAP);
    });

    it("requires only the asset classes the run fetched", () => {
      const stocksOnlyRun = context(stockRisk, fetched.slice(0, 2));

      expect(mixedRisk.validate("Risk reviewed.", stocksOnlyRun)).toEqual([]);
    });
  });

  describe("a holding the draft adds after the risk calls", () => {
    const riskReview = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "diversified_etf_building_blocks",
    });
    const risk = (symbol: string, outcome: ToolEvidenceOutcome = "ok") =>
      toolEvidence("analyze_risk", outcome, { args: JSON.stringify({ symbol, period: "5y" }) });
    const quote = (symbol: string) =>
      toolEvidence("get_stock_quote", "ok", { args: JSON.stringify({ symbol }) });
    // The shape the risk step really writes: the allocation is the third column.
    const draft = `VNQ is replaced by **DBC**.

| Symbol | Asset Class / Role | Allocation % | Dollar Amount |
| :--- | :--- | :---: | :---: |
| **VOO** | Core Equity | 50% | $25,000 |
| **GLD** | Gold | 30% | $15,000 |
| **DBC** | Commodities | 20% | $10,000 |
| **Total** | | **100%** | **$50,000** |`;
    const quotes = ["VOO", "GLD", "VNQ"].map(quote);

    it("asks for the risk figures of the replacement and accepts them", () => {
      const step = context([risk("VOO"), risk("GLD"), risk("VNQ"), quote("DBC")], quotes);

      const errors = riskReview.validate(draft, step);
      expect(errors).toEqual([expect.stringMatching(/no risk figures for DBC\b/)]);
      expect(riskReview.repairPrompt(errors, step)).toContain("Call analyze_risk");
      expect(
        riskReview.validate(
          draft,
          context([...step.currentEvidence, risk("DBC")], step.priorEvidence),
        ),
      ).toEqual([]);
    });

    it.each<[string, EvidenceRecord[]]>([
      ["was never requested", []],
      ["was unavailable", [risk("DBC", "unavailable")]],
    ])("discloses the holding when its risk still %s", (_case, extra) => {
      const step = context([risk("VOO"), risk("GLD"), quote("DBC"), ...extra], quotes);

      const gap = riskReview.evidenceGap?.(step, draft);
      expect(gap).toMatch(/^Risk check incomplete for DBC:/);
      expect(gap).not.toMatch(/VOO|GLD|VNQ/);
    });

    it("counts a correlation as a check of no single holding", () => {
      expect(
        riskReview.validate(draft, context([toolEvidence("analyze_correlation", "ok")], quotes)),
      ).toEqual([expect.stringMatching(/no risk figures for VOO, GLD, DBC\b/)]);
    });
  });

  it("fails closed when the validation context is missing", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "stocks_only",
    });

    expect(validation.validate("| AAPL | 40% |")).toEqual([
      expect.stringMatching(/no usable market price evidence/i),
    ]);
  });

  it("fails closed when the risk_review validation context is missing", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_only",
    });

    expect(validation.validate("")).toEqual([
      "risk_review produced no usable risk or correlation evidence from completed tool calls",
    ]);
  });

  it("does not let malformed evidence or an unrelated tool authorize advancement", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "stocks_only",
    });

    const malformed: EvidenceRecord = {
      label: "tool:get_stock_quote",
      value: "not-an-object",
      provenance: { source: "computed" },
    };

    expect(validation.validate("draft", context([malformed]))).toHaveLength(1);
    expect(
      validation.validate("draft", context([toolEvidence("get_company_overview", "ok")])),
    ).toHaveLength(1);
  });

  it("builds a corrective tool-fetch repair prompt for a missing pricing evidence failure", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "fetch_candidates",
      assetScope: "stocks_only",
    });

    const prompt = validation.repairPrompt(validation.validate("draft", context([])));

    expect(prompt).toContain("stocks_only");
    expect(prompt).toMatch(/call .*get_stock_quote/i);
    expect(prompt).toMatch(/do not (?:invent|fabricate)/i);
  });

  it("builds a corrective tool-fetch repair prompt for a missing risk evidence failure", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "stocks_and_crypto",
    });

    const prompt = validation.repairPrompt(validation.validate("draft", context([])));

    expect(prompt).toMatch(/analyze_risk/i);
    expect(prompt).toMatch(/get_crypto_history/i);
    expect(prompt).toMatch(/do not (?:invent|fabricate)/i);
  });

  it("asks a crypto-only risk repair for crypto history instead of stock risk tools", () => {
    const validation = createPortfolioEvidenceValidation({
      step: "risk_review",
      assetScope: "crypto_only",
    });

    const prompt = validation.repairPrompt(validation.validate("draft", context([])));

    expect(prompt).toContain("crypto_only");
    expect(prompt).toMatch(/call get_crypto_history/i);
    expect(prompt).not.toMatch(/analyze_risk|analyze_correlation/);
    expect(prompt).toMatch(/do not (?:invent|fabricate)/i);
  });
});
