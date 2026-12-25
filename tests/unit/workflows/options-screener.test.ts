import { describe, expect, it } from "vitest";
import type { OptionsScreenerSlots, SlotResolution } from "../../../src/routing/types.js";
import { buildOptionsScreenerWorkflowDefinition } from "../../../src/workflows/options-screener.js";

const REQUEST = "Find me some options on MSFT.";

function makeResolution(
  overrides: Partial<OptionsScreenerSlots> = {},
): SlotResolution<OptionsScreenerSlots> {
  const resolved: OptionsScreenerSlots = {
    symbol: "MSFT",
    direction: "bullish",
    dteTarget: "25_to_45_days",
    objective: "balanced_leverage_and_probability",
    moneynessPreference: "atm_to_slightly_otm",
    liquidityMinimum: "high_open_interest_and_tight_spread",
    ...overrides,
  };
  return {
    resolved,
    sources: {
      symbol: "user",
      direction: "user",
      dteTarget: "default",
      objective: "default",
      moneynessPreference: "default",
      liquidityMinimum: "default",
    },
    defaultsUsed: ["dteTarget", "objective", "moneynessPreference", "liquidityMinimum"],
    missingRequired: [],
  };
}

function initialPrompt(resolution = makeResolution()): string {
  return buildOptionsScreenerWorkflowDefinition(resolution, REQUEST).steps[0].prompt;
}

function followUpPrompt(resolution = makeResolution()): string {
  return buildOptionsScreenerWorkflowDefinition(resolution, REQUEST).steps[1].prompt;
}

describe("buildOptionsScreenerWorkflowDefinition", () => {
  it("returns initial prompt with symbol", () => {
    expect(initialPrompt()).toContain("MSFT");
  });

  it("initial prompt contains get_option_chain instruction", () => {
    expect(initialPrompt()).toContain("get_option_chain");
  });

  it("handles bearish direction", () => {
    expect(initialPrompt(makeResolution({ direction: "bearish" }))).toContain("bearish");
  });

  it("follow-up prompt preserves max premium caps", () => {
    const followUp = followUpPrompt(makeResolution({ maxPremium: 500 }));
    expect(followUp).toContain("Do not rank contracts above the user's max premium of $500");
  });

  // Regression test for a live-run failure where get_option_chain returned
  // "⚠ Options chain unavailable for SPY (fetch failed)" for some expirations
  // and the LLM ended the turn with empty text (no Assumptions block, no
  // narrative). The rank_and_present step now explicitly instructs the model
  // to always produce a text response and to degrade gracefully on partial
  // fetch failure — matching the "continue with remaining tools and label
  // unavailable metrics" rule in src/prompts/context-builder.ts SAFETY_RULES.
  it("follow-up prompt instructs graceful degradation on partial fetch failure", () => {
    const followUp = followUpPrompt();
    // Must explicitly forbid ending the turn with only tool calls.
    expect(followUp.toLowerCase()).toContain("never end this turn with only tool calls");
    // Must reference the unavailable sentinel shape so the LLM maps the
    // tool-result text to the degrade-gracefully branch.
    expect(followUp).toContain("Options chain unavailable");
    // Must tell the LLM to still produce a text response in the no-data case.
    expect(followUp.toLowerCase()).toContain("still produce a text response");
  });

  it("follow-up prompt prevents long-option max-loss framing for covered calls", () => {
    const followUp = followUpPrompt(
      makeResolution({ optionStrategy: "covered_call", costBasis: 123.45 }),
    );

    expect(followUp.toLowerCase()).toContain("do not say max loss = premium");
    expect(followUp.toLowerCase()).toContain("covered call");
    expect(followUp.toLowerCase()).toContain("upside is capped");
    expect(followUp.toLowerCase()).toContain("premium received");
    expect(followUp.toLowerCase()).toContain("return-if-assigned");
  });

  it("follow-up prompt does not imply a covered-call cost basis the user never stated", () => {
    const followUp = followUpPrompt(
      makeResolution({ symbol: "AAPL", optionStrategy: "covered_call", shareQuantity: 300 }),
    );

    expect(followUp).toContain("Do not assume or invent a cost basis");
    expect(followUp).not.toContain("violate the user's cost basis");
    expect(followUp).not.toContain("calculate static premium yield and return-if-assigned");
    expect(followUp).toContain("strike that fits the requested moneyness");
    expect(followUp).not.toContain("strike above cost basis");
  });

  it("follow-up prompt gives a covered-call fallback when quotes are unusable", () => {
    const followUp = followUpPrompt(
      makeResolution({
        symbol: "DRAM",
        costBasis: 51,
        catalystSymbols: ["NVDA"],
        dteTarget: "0_to_7_days",
      }),
    );

    expect(followUp).toContain("zero bid/ask");
    expect(followUp.toLowerCase()).toContain("covered-call fallback");
    expect(followUp).toContain(
      "Treat this as selling covered calls against an existing DRAM share position",
    );
    expect(followUp).not.toMatch(/memory/i);
    expect(followUp).toContain("compare it with the $51 cost basis");
  });

  it("follow-up prompt ranks protective puts as hedges instead of calls", () => {
    const followUp = followUpPrompt(
      makeResolution({
        symbol: "NVDA",
        direction: "bearish",
        optionStrategy: "protective_put",
        shareQuantity: 200,
        dteTarget: "30_to_45_days",
      }),
    );

    expect(followUp).toContain("top puts for NVDA");
    expect(followUp).toContain("Protective-put requirements");
    expect(followUp).toContain("Do not frame assignment risk like a short option sale");
  });

  it("asks for missing owned quantity before personalizing protective-put sizing", () => {
    const definition = buildOptionsScreenerWorkflowDefinition(
      makeResolution({ optionStrategy: "protective_put", direction: "bearish" }),
      REQUEST,
    );

    for (const step of definition.steps) {
      expect(step.prompt).toContain(
        "Ask for owned share quantity before giving personalized whole-contract sizing; verify the actual contract multiplier.",
      );
      expect(step.prompt).not.toContain("Owned position:");
      expect(step.prompt).not.toContain("| Put contracts | Covered shares |");
    }
    // Without a share count only the recommended-contract record is checked.
    expect(
      definition.steps[1].outputValidation?.validate("No contract recommended: no quotes."),
    ).toEqual([]);
  });

  it("follow-up prompt does not mix covered-call fallback into catalyst-driven protective puts", () => {
    const followUp = followUpPrompt(
      makeResolution({
        symbol: "AMD",
        direction: "bearish",
        optionStrategy: "protective_put",
        shareQuantity: 200,
        catalystSymbols: ["NVDA"],
        dteTarget: "25_to_45_days",
      }),
    );

    expect(followUp).toContain("top puts for AMD");
    expect(followUp).toContain("Protective-put requirements");
    expect(followUp).toContain("buying puts to hedge an existing long AMD share position");
    expect(followUp).not.toContain("Covered-call fallback");
    expect(followUp).not.toContain("premium collected");
    expect(followUp).not.toContain("return-if-assigned");
  });

  describe("one position decision for both prompts and the validator", () => {
    const COVERED =
      /selling covered calls|covered-call|premium collected|existing \w+ share position/i;
    const contractTable = (type: "call" | "put") =>
      [
        "| Role | Underlying | Type | Strike | Expiry |",
        "|---|---|---|---|---|",
        `| Primary | MSFT | ${type} | 100 | 2027-01-15 |`,
      ].join("\n");
    const build = (overrides: Partial<OptionsScreenerSlots>) => {
      const [fetchStep, rankStep] = buildOptionsScreenerWorkflowDefinition(
        makeResolution(overrides),
        REQUEST,
      ).steps;
      return { fetchStep, rankStep };
    };

    it.each(["bullish", "bearish"] as const)(
      "keeps a %s screen with only a catalyst ticker a plain buy screen",
      (direction) => {
        const { fetchStep, rankStep } = build({ direction, catalystSymbols: ["NVDA"] });
        const type = direction === "bullish" ? "calls" : "puts";
        for (const step of [fetchStep, rankStep]) {
          expect(step.prompt).not.toMatch(COVERED);
          expect(step.prompt).not.toContain("ost basis");
          expect(step.prompt).toContain("max loss = premium");
          expect(step.outputValidation).toBeUndefined();
        }
        expect(fetchStep.prompt).toContain(`Filter contracts matching: ${type}`);
        expect(fetchStep.prompt).toContain("Catalyst/context tickers: NVDA");
        expect(rankStep.prompt).toContain(`top ${type} for MSFT`);
      },
    );

    it.each([
      ["a cost basis", { costBasis: 51 }],
      ["a share count and a catalyst", { shareQuantity: 300, catalystSymbols: ["NVDA"] }],
      ["a held symbol and a catalyst", { heldSymbol: "MSFT", catalystSymbols: ["NVDA"] }],
      ["an explicit covered-call request", { optionStrategy: "covered_call" as const }],
      [
        "an explicit covered-call request with a bearish view",
        { optionStrategy: "covered_call" as const, direction: "bearish" as const },
      ],
    ])("sells covered calls on %s", (_name, overrides) => {
      const { fetchStep, rankStep } = build(overrides);
      expect(fetchStep.prompt).toContain("Covered-call sale guidance");
      expect(fetchStep.prompt).toContain("Filter contracts matching: calls");
      expect(rankStep.prompt).toContain("top calls for MSFT");
      const errors = (type: "call" | "put") =>
        rankStep.outputValidation?.validate(contractTable(type)).join(" ");
      expect(errors("put")).toContain("must be a call");
      expect(errors("call")).not.toContain("must be a call");
    });

    it.each([
      ["a cost basis", { costBasis: 150 }],
      ["a share count and a catalyst", { shareQuantity: 300, catalystSymbols: ["NVDA"] }],
    ])("lets a bearish holder with %s get the puts they asked for", (_name, overrides) => {
      const { fetchStep, rankStep } = build({ direction: "bearish", ...overrides });
      expect(fetchStep.prompt).toContain("Filter contracts matching: puts");
      expect(rankStep.prompt).toContain("top puts for MSFT");
      for (const step of [fetchStep, rankStep]) {
        expect(step.prompt).not.toMatch(/covered-call|selling covered calls|premium collected/i);
        expect(step.prompt).toContain("max loss = premium");
      }
      expect(rankStep.outputValidation?.validate(contractTable("put")) ?? []).toEqual([]);
    });
  });

  describe("recommended contract record (#250)", () => {
    const RECORD_HEADER = "| Role | Underlying | Type | Strike | Expiry |";

    it.each([
      [
        "protective put",
        makeResolution({ optionStrategy: "protective_put", direction: "bearish" }),
      ],
      [
        "protective put with a share count",
        makeResolution({
          optionStrategy: "protective_put",
          direction: "bearish",
          shareQuantity: 200,
        }),
      ],
      ["covered call", makeResolution({ optionStrategy: "covered_call" })],
    ])("asks the %s answer for a validated contract record", (_name, resolution) => {
      const step = buildOptionsScreenerWorkflowDefinition(resolution, REQUEST).steps[1];
      expect(step.prompt).toContain(RECORD_HEADER);
      expect(step.prompt).toContain("No contract recommended:");
      const validation = step.outputValidation;
      expect(validation?.validate("Buy the 400 put.").join(" ")).toContain(
        "No contract recommended:",
      );
      expect(validation?.record).toBeTypeOf("function");
    });

    it("keeps the share-count sizing check alongside the contract record", () => {
      const step = buildOptionsScreenerWorkflowDefinition(
        makeResolution({
          optionStrategy: "protective_put",
          direction: "bearish",
          shareQuantity: 200,
        }),
        REQUEST,
      ).steps[1];
      const errors = step.outputValidation?.validate("No contract recommended: no quotes.") ?? [];
      expect(errors.join(" ")).toContain("whole-contract sizing table");
    });

    it.each([
      [
        "a cost basis",
        makeResolution({ symbol: "DRAM", costBasis: 51, catalystSymbols: ["NVDA"] }),
      ],
      [
        "a share count",
        makeResolution({ symbol: "DRAM", shareQuantity: 300, catalystSymbols: ["NVDA"] }),
      ],
    ])("asks a covered call on shares held with %s for the record", (_name, resolution) => {
      const step = buildOptionsScreenerWorkflowDefinition(resolution, REQUEST).steps[1];
      expect(step.prompt).toContain(RECORD_HEADER);
      expect(step.outputValidation?.record).toBeTypeOf("function");
    });

    it("leaves a catalyst-only call screen with no owned shares without the record", () => {
      const step = buildOptionsScreenerWorkflowDefinition(
        makeResolution({ symbol: "DRAM", catalystSymbols: ["NVDA"] }),
        REQUEST,
      ).steps[1];
      expect(step.prompt).not.toContain(RECORD_HEADER);
      expect(step.prompt).not.toContain("No contract recommended:");
      expect(step.outputValidation).toBeUndefined();
    });

    // The record is checked against chains fetched in this run, so a
    // follow-up turn must fetch again instead of answering from an earlier chain.
    it.each([
      ["covered call", makeResolution({ optionStrategy: "covered_call" })],
      [
        "protective put",
        makeResolution({ optionStrategy: "protective_put", direction: "bearish" }),
      ],
    ])("requires the %s fetch step to call the option-chain tool", (_name, resolution) => {
      const fetchStep = buildOptionsScreenerWorkflowDefinition(resolution, REQUEST).steps[0];
      expect(fetchStep.prompt).toContain("even if a chain was fetched earlier in the conversation");
      expect(
        fetchStep.outputValidation?.validate("The earlier chain still applies.", {
          stepType: "fetch_chain",
          currentEvidence: [],
          priorEvidence: [],
        }),
      ).toHaveLength(1);
    });

    it("leaves the fetch step unchecked when the session has no option-chain tool", () => {
      const definition = buildOptionsScreenerWorkflowDefinition(
        makeResolution({ optionStrategy: "covered_call" }),
        REQUEST,
        { optionChainToolAvailable: false },
      );
      expect(definition.steps[0].outputValidation).toBeUndefined();
      // The answer still needs a contract record or a no-contract reason.
      expect(definition.steps[1].outputValidation?.record).toBeTypeOf("function");
    });

    it("leaves a plain call screen's fetch step unchecked", () => {
      const fetchStep = buildOptionsScreenerWorkflowDefinition(makeResolution(), REQUEST).steps[0];
      expect(fetchStep.outputValidation).toBeUndefined();
    });
  });
});
