import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OptionsScreenerSlots, SlotResolution } from "../../../src/routing/types.js";
import { buildOptionsScreenerWorkflowDefinition } from "../../../src/workflows/options-screener.js";
import {
  protectivePutCoverage,
  protectivePutScenarioPnl,
} from "../../../src/workflows/protective-put-output-validation.js";
import { evaluateFinalAnswerAssertion } from "../../evals/prompt-policy-assertions.js";
import type { EvalTrace } from "../../evals/types.js";

function workflow(shares = 375, strategy = "protective_put") {
  return buildOptionsScreenerWorkflowDefinition(
    {
      resolved: {
        symbol: "TEST",
        direction: "bearish",
        optionStrategy: strategy,
        shareQuantity: shares,
        dteTarget: "25_to_45_days",
        objective: "balanced_leverage_and_probability",
        moneynessPreference: "atm_to_slightly_otm",
        liquidityMinimum: "high_open_interest_and_tight_spread",
      },
      sources: {},
      defaultsUsed: [],
      missingRequired: [],
    } as SlotResolution<OptionsScreenerSlots>,
    "Hedge my shares with puts.",
  );
}
const coverage = `Standard-contract illustration only: assuming 100 shares per put contract; verify the actual multiplier with your broker.
Owned position: 375 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 3 puts | 300 shares | 75 shares | 0 shares |
| 4 puts | 400 shares | 0 shares | 25 shares |`;
const unavailable = "Premium percentage unavailable: no verified executable premium or stock mark.";
const costs = `| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position |
| --- | --- | --- | --- | --- | --- |
| Put A | 4 puts | $2.50 | $1,000.00 | $120.00 | 2.22% |`;

function validate(text: string, shares = 375) {
  const validation = workflow(shares).steps[1].outputValidation;
  expect(
    validation,
    "protective-put synthesis must enforce owned versus covered quantities",
  ).toBeDefined();
  // The contract record (#250) is validated separately; end with a grounded
  // record so these cases check only the sizing contract.
  return validation?.validate(`${text}\n\n${RECORD}`, RECORD_CONTEXT) ?? [];
}

const RECORD = `| Role | Underlying | Type | Strike | Expiry |
| --- | --- | --- | --- | --- |
| Primary | TEST | put | 100 | 2026-12-18 |`;
const RECORD_CONTEXT = {
  stepType: "rank_and_present",
  currentEvidence: [
    {
      label: "tool:get_option_chain",
      value: {
        tool: "get_option_chain",
        outcome: "ok",
        optionChain: { symbol: "TEST", expiration: "2026-12-18", puts: [100], calls: [] },
      },
      provenance: { source: "computed" as const },
    },
  ],
  priorEvidence: [],
};

describe("protective-put workflow financial contract", () => {
  it("rejects the actual live answer with unexplained rounding and the wrong premium denominator", () => {
    const answer = readFileSync(
      "tests/fixtures/workflows/protective-put-missing-coverage.txt",
      "utf8",
    );
    expect(validate(answer, 450).length).toBeGreaterThan(0);
  });
  it("accepts correct whole-contract choices with explicit unavailable pricing", () => {
    expect(validate(`${coverage}\n${unavailable}`)).toEqual([]);
  });
  it("rejects incorrect residual arithmetic and a missing alternative", () => {
    expect(
      validate(`${coverage.replace("| 75 shares |", "| 25 shares |")}\n${unavailable}`).length,
    ).toBeGreaterThan(0);
    expect(
      validate(`${coverage.split("\n").slice(0, -1).join("\n")}\n${unavailable}`).length,
    ).toBeGreaterThan(0);
  });
  it("uses actual owned shares for premium percentage and validates every displayed cost row", () => {
    expect(validate(`${coverage}\n\n${costs}`)).toEqual([]);
    expect(validate(`${coverage}\n\n${costs.replace("2.22%", "2.08%")}`).length).toBeGreaterThan(0);
    expect(
      validate(`${coverage}\n\n${costs}\n| Put B | 3 puts | $2.50 | $750.00 | $120.00 | 9.00% |`)
        .length,
    ).toBeGreaterThan(0);
  });
  it("rejects fractional contracts, invalid marks, and inconsistent total premium", () => {
    expect(validate(`${coverage}\n\n${costs}`)).toEqual([]);
    for (const invalid of [
      costs.replace("4 puts", "3.75 puts"),
      costs.replace("$120.00", "$0.00"),
      costs.replace("$1,000.00", "$1,100.00"),
      costs.replace("$120.00", "$1,20.00"),
    ]) {
      expect(validate(`${coverage}\n\n${invalid}`).length).toBeGreaterThan(0);
    }
  });
  it("does not mistake IV or unrelated percentages for premium calculations", () => {
    expect(
      validate(`${coverage}\n${unavailable}\nIV is 32%; the position could lose 15%.`),
    ).toEqual([]);
    expect(
      validate(`${coverage}\n${unavailable}\nPremium is 2.08% of the position.`).length,
    ).toBeGreaterThan(0);
  });
  it("accepts the required sizing table in the unchanged competitive checker", () => {
    const answer = `Standard-contract illustration: assuming 100 shares per put contract.
Owned position: 450 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 4 puts | 400 shares | 50 shares | 0 shares |
| 5 puts | 500 shares | 0 shares | 50 shares |
${unavailable}`;
    expect(validate(answer, 450)).toEqual([]);
    const trace: EvalTrace = {
      prompt: "",
      text: answer,
      classification: {
        workflow: "options_screener",
        confidence: 1,
        tier: "rule",
        entities: { symbols: [] },
      },
      toolCalls: [],
      askUserTranscript: [],
    };
    expect(
      evaluateFinalAnswerAssertion(
        "sizes hedge from 450 shares into 4 puts plus residual 50 shares or explicitly explains rounding",
        trace,
      ).passed,
    ).toBe(true);
  });
  describe("standard-contract assumption label", () => {
    const sizing250 = `Owned position: 250 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 2 puts | 200 shares | 50 shares | 0 shares |
| 3 puts | 300 shares | 0 shares | 50 shares |`;
    const assumptionError = (errors: string[]) =>
      errors.filter((error) => error.includes("standard-contract assumption"));

    it.each([
      "*Note: The 100-share multiplier is used as a standard-contract assumption, not verified contract data (verify actual multiplier with a broker before trading).*",
      "*Note: The 100-share multiplier is treated as a standard-contract assumption, not verified contract data. Adjusted contracts can differ; verify the actual multiplier with a broker before trading.*",
      "Standard-contract illustration: assuming 100 shares per put contract.",
      "This table uses 100 shares per contract as a standard-contract assumption.",
    ])("accepts the label in either order on one line: %s", (label) => {
      expect(validate(`${label}\n${sizing250}\n${unavailable}`, 250)).toEqual([]);
    });

    it.each([
      "Each put contract covers 100 shares.",
      "The 100-share multiplier is standard.\nThis is an assumption, not verified contract data.",
    ])("rejects a 100-share mention without an assumption label on the same line: %s", (label) => {
      const errors = assumptionError(validate(`${label}\n${sizing250}\n${unavailable}`, 250));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('"assuming 100 shares per put contract"');
    });
  });
  it("parses put-contract cells written as contracts", () => {
    const label = "Standard-contract illustration: assuming 100 shares per put contract.";
    const sizing = `Owned position: 250 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 2 contracts | 200 shares | 50 shares | 0 shares |
| 3 contracts | 300 shares | 0 shares | 50 shares |`;
    const costRows = `| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **$350.00 Put** (2027-01-15) | 2 contracts | $10.00 | $2,000.00 | $350.20 | 2.28% |
| **$350.00 Put** (2027-01-15) | 3 contracts | $10.00 | $3,000.00 | $350.20 | 3.43% |`;
    expect(validate(`${label}\n${sizing}\n\n${costRows}`, 250)).toEqual([]);
  });
  it("handles exact and fractional stock positions without inventing fractional option contracts", () => {
    expect(protectivePutCoverage(200)).toEqual([
      { contracts: 2, covered: 200, uncovered: 0, excess: 0 },
    ]);
    expect(protectivePutCoverage(25.5)).toEqual([
      { contracts: 0, covered: 0, uncovered: 25.5, excess: 0 },
      { contracts: 1, covered: 100, uncovered: 0, excess: 74.5 },
    ]);
    expect(() => protectivePutCoverage(Number.NaN)).toThrow("positive and finite");
    expect(() => protectivePutCoverage(0)).toThrow("positive and finite");
  });
  it("has the option-chain tool state each premium percentage for the model to copy", () => {
    const [fetch, present] = workflow().steps;
    expect(fetch.prompt).toContain("position_shares: 375");
    for (const prompt of [fetch.prompt, present.prompt]) {
      expect(prompt).toMatch(/copy .*premium per share, total premium, stock mark and premium %/i);
    }
  });
  it("shares computed context across both prompts and keeps unrelated strategies unchanged", () => {
    for (const step of workflow().steps) {
      expect(step.prompt).toContain("375 shares");
      expect(step.prompt).toContain("75 shares");
      expect(step.prompt).toContain("25 shares");
    }
    // A covered call checks only the contract record, never put sizing.
    expect(
      workflow(375, "covered_call").steps[1].outputValidation?.validate(
        "No contract recommended: no quotes.",
      ),
    ).toEqual([]);
  });
});

const coverage450 = `Standard-contract illustration: assuming 100 shares per put contract.
Owned position: 450 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 4 puts | 400 shares | 50 shares | 0 shares |
| 5 puts | 500 shares | 0 shares | 50 shares |`;
const costs450 = `| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position |
| --- | --- | --- | --- | --- | --- |
| Put A | 4 puts | $3.67 | $1,468.00 | $302.00 | 1.08% |`;
// The payoff scenarios table header the dollar P/L error must name.
const SCENARIO_COLUMNS =
  "| Option | Strike | Put contracts | Premium per share | Stock mark | Price at expiry | Stock P/L | Put payoff | Premium paid | Net P/L |";
const scenarioHeader = `| Option | Strike | Put contracts | Premium per share | Stock mark | Price at expiry | Stock P/L | Put payoff | Premium paid | Net P/L |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`;
const flatRow =
  "| Put A | $270.00 | 4 puts | $3.67 | $302.00 | $300.00 | -$900.00 | $0.00 | $1,468.00 | -$2,368.00 |";
const crashRow =
  "| Put A | $270.00 | 4 puts | $3.67 | $302.00 | $240.00 | -$27,900.00 | $12,000.00 | $1,468.00 | -$17,368.00 |";
const fullCoverRow =
  "| Put A | $270.00 | 5 puts | $3.67 | $302.00 | $240.00 | -$27,900.00 | $15,000.00 | $1,835.00 | -$14,735.00 |";
const scenarios = [scenarioHeader, flatRow, crashRow, fullCoverRow].join("\n");
const answer450 = (extra: string) => `${coverage450}\n\n${costs450}\n\n${extra}`;

describe("protective-put payoff scenarios", () => {
  it("computes stock P/L, put payoff, premium paid and net P/L at an expiry price", () => {
    const base = { ownedShares: 450, contracts: 4, strike: 270, premium: 3.67, mark: 302 };
    const aboveStrike = protectivePutScenarioPnl({ ...base, price: 300 });
    expect(aboveStrike.stockPnl).toBeCloseTo(-900, 6);
    expect(aboveStrike.putPayoff).toBe(0);
    expect(aboveStrike.premiumPaid).toBeCloseTo(1468, 6);
    expect(aboveStrike.net).toBeCloseTo(-2368, 6);

    const belowStrike = protectivePutScenarioPnl({ ...base, price: 240 });
    expect(belowStrike.putPayoff).toBeCloseTo(12000, 6);
    expect(belowStrike.net).toBeCloseTo(-17368, 6);

    const rally = protectivePutScenarioPnl({ ...base, price: 320 });
    expect(rally.stockPnl).toBeCloseTo(8100, 6);
    expect(rally.net).toBeCloseTo(6632, 6);

    const fullCover = protectivePutScenarioPnl({ ...base, contracts: 5, price: 240 });
    expect(fullCover.putPayoff).toBeCloseTo(15000, 6);
    expect(fullCover.premiumPaid).toBeCloseTo(1835, 6);
    expect(fullCover.net).toBeCloseTo(-14735, 6);
  });

  it("keeps the payoff scenarios table optional", () => {
    expect(validate(answer450(""), 450)).toEqual([]);
  });

  it("accepts a reconciled payoff scenarios table for each contract choice", () => {
    expect(validate(answer450(scenarios), 450)).toEqual([]);
  });

  it("rejects the recorded +$9,632 net P/L where the hedge actually loses about $2,368", () => {
    const wrong =
      "| Put A | $270.00 | 4 puts | $3.67 | $302.00 | $300.00 | -$900.00 | $12,000.00 | $1,468.00 | +$9,632.00 |";
    const errors = validate(answer450(`${scenarioHeader}\n${wrong}`), 450);
    expect(errors).toContain(
      "Put payoff must be put contracts × 100 × max(strike − price at expiry, 0)",
    );
    expect(errors).toContain(
      "Net P/L must be stock P/L + put payoff − premium paid, recomputed from the row inputs",
    );
  });

  it("rejects a flipped sign, a wrong stock P/L and contract counts outside the coverage choices", () => {
    for (const invalid of [
      flatRow.replace("-$2,368.00", "$2,368.00"),
      flatRow.replace("-$900.00", "-$800.00"),
      crashRow.replace("4 puts", "6 puts"),
      flatRow.replace("$270.00", "n/a"),
      flatRow.replace("-$900.00", "-$-900.00"),
      "| Put A | $270.00 | 4 puts |",
    ]) {
      expect(validate(answer450(`${scenarioHeader}\n${invalid}`), 450).length).toBeGreaterThan(0);
    }
  });

  it("rejects a premium paid that does not match contracts × 100 × premium, and an empty table", () => {
    expect(
      validate(
        answer450(`${scenarioHeader}\n${flatRow.replace("$1,468.00 |", "$1,367.00 |")}`),
        450,
      ),
    ).toContain("Premium paid must be put contracts × 100 × premium per share");
    expect(validate(answer450(scenarioHeader), 450)).toContain(
      "A financial calculation table cannot be empty",
    );
    expect(validate(`${coverage450}\n\n${costs450.replace("| Put A |", "|  |")}`, 450)).toContain(
      "Identify the option for each premium calculation row",
    );
  });

  it("rejects dollar P/L scenario claims in prose or in unvalidated tables", () => {
    for (const claim of [
      "At $300 at expiry, the hedged position is +$9,632.",
      "Net P/L is -$2,368 if the stock falls to $300.",
      "You would net $9,632 if the stock drops to $300.",
      "The position shows a $2,368 loss at $300.",
      "| Price | Net P/L |\n| --- | --- |\n| $300 | -$2,368 |",
    ]) {
      expect(validate(answer450(`${scenarios}\n\n${claim}`), 450), claim).toContainEqual(
        expect.stringContaining(
          `show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`,
        ),
      );
    }
  });

  it("names the offending prose and the target table in the dollar P/L error", () => {
    const claim = "Net P/L is -$2,368 if the stock falls to $300.";
    expect(validate(answer450(`${scenarios}\n\n${claim}`), 450)).toContain(
      `Dollar profit/loss in prose ("${claim}") is not validated; show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`,
    );
    expect(
      validate(
        answer450(`${scenarios}\n\n| Price | Net P/L |\n| --- | --- |\n| $300 | -$2,368 |`),
        450,
      ),
    ).toContain(
      `Dollar profit/loss in the "Net P/L" column of the "Price | Net P/L" table is not validated; show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`,
    );
  });

  it("rejects dollar P/L columns appended to the sizing or cost table", () => {
    const pnlCosts = `| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position | Price at expiry | Net P/L |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Put A | 4 puts | $3.67 | $1,468.00 | $302.00 | 1.08% | $300.00 | +$9,632.00 |`;
    expect(validate(`${coverage450}\n\n${pnlCosts}`, 450)).toContain(
      `Dollar profit/loss in the "Net P/L" column of the premium calculation table is not validated; show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`,
    );
    const pnlSizing = `Standard-contract illustration: assuming 100 shares per put contract.
| Put contracts | Covered shares | Uncovered shares | Excess shares | Net P/L at $300 |
| --- | --- | --- | --- | --- |
| 4 puts | 400 shares | 50 shares | 0 shares | ($2,368.00) |
| 5 puts | 500 shares | 0 shares | 50 shares | -$2,735.00 |`;
    expect(validate(`${pnlSizing}\n\n${costs450}`, 450)).toContain(
      `Dollar profit/loss in the "Net P/L at $300" column of the whole-contract sizing table is not validated; show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`,
    );
  });

  it("accepts strike-price wording in qualitative payoff columns", () => {
    for (const table of [
      "| Option | Payoff profile |\n| --- | --- |\n| Put A | Right to sell covered shares at $270; uncovered shares remain exposed |",
      "| Scenario | Payoff at expiry |\n| --- | --- |\n| Stock below $270 | Puts gain value; covered shares effectively sold at $270 |",
    ]) {
      expect(validate(`${coverage450}\n${unavailable}\n\n${table}`, 450), table).toEqual([]);
    }
  });

  it("accepts percent loss columns, which hold no dollar claims", () => {
    for (const table of [
      "| Price at expiry | Hedged loss % | Unhedged loss % |\n| --- | --- | --- |\n| $240 | 12.8 | 20.5 |",
      "| Option | Max loss (%) |\n| --- | --- |\n| Put A | 11.68 |",
      "| Option | Max loss (percent) |\n| --- | --- |\n| Put A | 11.68 |",
    ]) {
      expect(validate(`${coverage450}\n${unavailable}\n\n${table}`, 450), table).toEqual([]);
    }
  });

  it("accepts contract counts written as contracts and accounting-style losses in the scenario table", () => {
    const row =
      "| Put A | $270.00 | 4 contracts | $3.67 | $302.00 | $240.00 | ($27,900.00) | $12,000.00 | $1,468.00 | ($17,368.00) |";
    expect(validate(answer450(`${scenarioHeader}\n${row}`), 450)).toEqual([]);
  });

  it("does not mistake floor mechanics or premium cost for a P/L scenario claim", () => {
    expect(
      validate(
        answer450(
          [
            "Effective floor is $266.33 per covered share (strike minus premium), with protection below $270.",
            "The 4 puts cost $1,468.00 in total and lose value if the stock stays above $270.",
            "Below $270, losses on the 50 uncovered shares continue; the floor is $270 -$3.67 premium.",
            "This makes $1,468 the total cost to protect down to $270.",
            "",
            "| Option | Payoff profile |",
            "| --- | --- |",
            "| Put A | Protects covered shares below the strike; uncovered shares stay exposed |",
          ].join("\n"),
        ),
        450,
      ),
    ).toEqual([]);
  });

  it("documents the optional scenario table and formulas in the sizing contract and repair prompt", () => {
    const definition = workflow(450);
    const header =
      "| Option | Strike | Put contracts | Premium per share | Stock mark | Price at expiry | Stock P/L | Put payoff | Premium paid | Net P/L |";
    expect(definition.steps[1].prompt).toContain(header);
    expect(definition.steps[1].prompt).toContain(
      "450 owned shares × (price at expiry − stock mark)",
    );
    const repair = definition.steps[1].outputValidation?.repairPrompt(["example error"]) ?? "";
    expect(repair).toContain("example error");
    expect(repair).toContain(header);
  });
});
