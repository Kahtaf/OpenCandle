import { describe, expect, it } from "vitest";
import type { EvidenceRecord } from "../../../src/runtime/evidence.js";
import type { PromptValidationContext } from "../../../src/runtime/prompt-step.js";
import {
  ASSIGNMENT_NOTICE_TYPE,
  assignmentNoticeBasis,
  createOptionChainFetchValidation,
  createOptionRecommendationValidation,
  OPTION_RECOMMENDATION_ENTRY,
  parseOptionRecommendation,
} from "../../../src/workflows/option-recommendation.js";

const EXPIRY = "2026-12-18";

function chainEvidence(
  symbol: string,
  puts: number[],
  calls: number[] = [],
  outcome: "ok" | "error" | "unavailable" = "ok",
): EvidenceRecord {
  return {
    label: "tool:get_option_chain",
    value: {
      tool: "get_option_chain",
      outcome,
      optionChain: { symbol, expiration: EXPIRY, puts, calls },
    },
    provenance: { source: "computed" },
  };
}

function context(current: EvidenceRecord[], prior: EvidenceRecord[] = []): PromptValidationContext {
  return { stepType: "rank_and_present", currentEvidence: current, priorEvidence: prior };
}

function table(...rows: string[]): string {
  return [
    "Recommended contract:",
    "| Role | Underlying | Type | Strike | Expiry |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

const putValidation = createOptionRecommendationValidation({
  strategy: "protective_put",
  ownedSymbol: "XYZ",
});

describe("parseOptionRecommendation", () => {
  it("reads the primary and alternative contracts from the record table", () => {
    const parsed = parseOptionRecommendation(
      `Ranked puts above.\n\n${table(
        "| Primary | XYZ | put | $95.00 | 2026-12-18 |",
        "| Alternative | IDX | Put | 430 | 2026-12-18 |",
      )}`,
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.contracts).toEqual([
      { role: "primary", underlying: "XYZ", type: "put", strike: 95, expiry: EXPIRY },
      { role: "alternative", underlying: "IDX", type: "put", strike: 430, expiry: EXPIRY },
    ]);
  });

  it("reads an explicit no-contract statement", () => {
    const parsed = parseOptionRecommendation(
      "No contract recommended: every fetched quote had zero bid and ask.",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.contracts).toEqual([]);
    expect(parsed.noContractReason).toBe("every fetched quote had zero bid and ask.");
  });

  it.each([
    ["no record at all", "Buy the 95 put."],
    [
      "two primaries",
      table(
        "| Primary | XYZ | put | 95 | 2026-12-18 |",
        "| Primary | XYZ | put | 100 | 2026-12-18 |",
      ),
    ],
    ["no primary", table("| Alternative | XYZ | put | 95 | 2026-12-18 |")],
    ["an unknown role", table("| Best | XYZ | put | 95 | 2026-12-18 |")],
    ["a non-option type", table("| Primary | XYZ | straddle | 95 | 2026-12-18 |")],
    ["a moneyness label for a strike", table("| Primary | XYZ | put | ATM | 2026-12-18 |")],
    ["a non-ISO expiry", table("| Primary | XYZ | put | 95 | Dec 18 |")],
    ["a sentence for an underlying", table("| Primary | your shares | put | 95 | 2026-12-18 |")],
    ["an empty table", table()],
    [
      "both a table and a no-contract statement",
      `${table("| Primary | XYZ | put | 95 | 2026-12-18 |")}\nNo contract recommended: none.`,
    ],
    [
      "two record tables",
      `${table("| Primary | XYZ | put | 95 | 2026-12-18 |")}\n\n${table("| Primary | XYZ | put | 100 | 2026-12-18 |")}`,
    ],
  ])("rejects %s", (_name, text) => {
    expect(parseOptionRecommendation(text).errors.length).toBeGreaterThan(0);
  });
});

describe("option recommendation validation", () => {
  it("accepts a primary contract found in a fetched chain", () => {
    const text = table("| Primary | XYZ | put | 95 | 2026-12-18 |");
    expect(putValidation.validate(text, context([chainEvidence("XYZ", [95, 100])]))).toEqual([]);
  });

  it("grounds against chains fetched in earlier steps too", () => {
    const text = table(
      "| Primary | XYZ | put | 95 | 2026-12-18 |",
      "| Alternative | IDX | put | 430 | 2026-12-18 |",
    );
    expect(
      putValidation.validate(
        text,
        context([chainEvidence("IDX", [430])], [chainEvidence("XYZ", [95])]),
      ),
    ).toEqual([]);
  });

  it.each([
    ["a strike the chain does not list", "| Primary | XYZ | put | 97 | 2026-12-18 |"],
    ["an expiry that was not fetched", "| Primary | XYZ | put | 95 | 2026-12-24 |"],
    ["an underlying whose chain was not fetched", "| Primary | IDX | put | 95 | 2026-12-18 |"],
    ["a call strike that only exists as a put", "| Primary | XYZ | call | 95 | 2026-12-18 |"],
  ])("rejects %s", (_name, row) => {
    const errors = putValidation.validate(table(row), context([chainEvidence("XYZ", [95])]));
    expect(errors.join(" ")).toContain("not in any option chain fetched");
  });

  it("names the chains fetched for this request when it rejects a contract", () => {
    const text = table("| Primary | XYZ | put | 95 | 2026-12-24 |");
    expect(putValidation.validate(text, context([chainEvidence("XYZ", [95])]))).toEqual([
      'Recommended contract XYZ 2026-12-24 95 put is not in any option chain fetched for this request (fetched: XYZ 2026-12-18); list only contracts from those chains, or write "No contract recommended:" with the reason',
    ]);
    expect(putValidation.validate(text, context([])).join(" ")).toContain(
      "none was fetched; chains from earlier turns do not count",
    );
  });

  it("rejects an ungrounded alternative contract", () => {
    const text = table(
      "| Primary | XYZ | put | 95 | 2026-12-18 |",
      "| Alternative | IDX | put | 430 | 2026-12-18 |",
    );
    expect(putValidation.validate(text, context([chainEvidence("XYZ", [95])]))).not.toEqual([]);
  });

  it("does not ground against a failed chain fetch", () => {
    const text = table("| Primary | XYZ | put | 95 | 2026-12-18 |");
    expect(
      putValidation.validate(text, context([chainEvidence("XYZ", [95], [], "error")])),
    ).not.toEqual([]);
    expect(putValidation.validate(text)).not.toEqual([]);
  });

  it("accepts a no-contract statement without any fetched chain", () => {
    expect(putValidation.validate("No contract recommended: the chain was unavailable.")).toEqual(
      [],
    );
  });

  it("records the validated primary and alternatives without judging the underlying", () => {
    const text = table(
      "| Primary | IDX | put | 430 | 2026-12-18 |",
      "| Alternative | XYZ | put | 95 | 2026-12-18 |",
    );
    const ctx = context([chainEvidence("XYZ", [95]), chainEvidence("IDX", [430])]);
    expect(putValidation.validate(text, ctx)).toEqual([]);
    expect(putValidation.record?.(text, ctx)).toEqual({
      customType: OPTION_RECOMMENDATION_ENTRY,
      data: {
        strategy: "protective_put",
        ownedSymbol: "XYZ",
        primary: { role: "primary", underlying: "IDX", type: "put", strike: 430, expiry: EXPIRY },
        alternatives: [
          { role: "alternative", underlying: "XYZ", type: "put", strike: 95, expiry: EXPIRY },
        ],
      },
    });
  });

  it("records a no-contract answer with its reason", () => {
    const text = "No contract recommended: no usable quotes.";
    expect(putValidation.record?.(text, context([]))).toEqual({
      customType: OPTION_RECOMMENDATION_ENTRY,
      data: {
        strategy: "protective_put",
        ownedSymbol: "XYZ",
        primary: null,
        alternatives: [],
        noContractReason: "no usable quotes.",
      },
    });
  });

  describe("a no-contract answer must not carry contract rows", () => {
    it.each([
      [
        "a ranked table with strikes",
        "| Rank | Strike | Bid | Ask |\n| --- | --- | --- | --- |\n| 1 | $95.00 | 1.10 | 1.25 |",
      ],
      [
        "a premium cost table",
        "| Option | Put contracts | Premium per share | Total premium |\n| --- | --- | --- | --- |\n| Dec 18 put | 2 | 1.20 | 240.00 |",
      ],
    ])("rejects a no-contract statement next to %s", (_name, rows) => {
      const text = `${rows}\n\nNo contract recommended: quotes are stale.`;
      expect(putValidation.validate(text, context([chainEvidence("XYZ", [95])]))).not.toEqual([]);
      expect(putValidation.record?.(text, context([chainEvidence("XYZ", [95])]))).toBeUndefined();
    });

    it("accepts a no-contract statement next to a table that names no contract", () => {
      const text =
        "| Expiration | Status |\n| --- | --- |\n| 2026-12-18 | unavailable |\n\nNo contract recommended: every chain fetch failed.";
      expect(putValidation.validate(text, context([]))).toEqual([]);
    });
  });

  it.each([
    ["protective put", putValidation, "call", "the Primary contract must be a put"],
    [
      "covered call",
      createOptionRecommendationValidation({ strategy: "covered_call", ownedSymbol: "XYZ" }),
      "put",
      "the Primary contract must be a call",
    ],
  ])("rejects a %s whose Primary is the wrong option type", (_name, validation, type, error) => {
    const text = table(`| Primary | XYZ | ${type} | 95 | 2026-12-18 |`);
    const ctx = context([chainEvidence("XYZ", [95], [95])]);
    expect(validation.validate(text, ctx).join(" ")).toContain(error);
    expect(validation.record?.(text, ctx)).toBeUndefined();
  });

  it("matches a share-class symbol across dot and dash spellings", () => {
    const text = table("| Primary | BRK.B | put | 450 | 2026-12-18 |");
    expect(putValidation.validate(text, context([chainEvidence("BRK-B", [450])]))).toEqual([]);
  });

  it("records nothing when the record table does not parse", () => {
    const text = table("| Primary | XYZ | put | ATM | 2026-12-18 |");
    expect(putValidation.record?.(text, context([chainEvidence("XYZ", [95])]))).toBeUndefined();
  });

  it("records nothing for a contract no fetched chain lists", () => {
    const text = table("| Primary | XYZ | put | 97 | 2026-12-18 |");
    expect(putValidation.record?.(text, context([chainEvidence("XYZ", [95])]))).toBeUndefined();
  });

  it("asks the repair to fix the record from fetched contracts only", () => {
    const repair = putValidation.repairPrompt(["Recommended contract XYZ put 97 is missing"]);
    expect(repair).toContain("Recommended contract XYZ put 97 is missing");
    expect(repair).toContain("| Role | Underlying | Type | Strike | Expiry |");
    expect(repair).toContain("No contract recommended:");
    expect(repair).toContain("Do not make new tool calls");
  });
});

/** A fetched call chain with the bid and last price of each listed strike. */
function callChain(
  symbol: string,
  quotes: Array<[strike: number, bid: number, lastPrice: number]>,
  currency: string | null = "USD",
): EvidenceRecord {
  return {
    label: "tool:get_option_chain",
    value: {
      tool: "get_option_chain",
      outcome: "ok",
      optionChain: {
        symbol,
        expiration: EXPIRY,
        puts: [],
        calls: quotes.map(([strike]) => strike),
        callQuotes: quotes.map(([strike, bid, lastPrice]) => ({ strike, bid, lastPrice })),
        ...(currency ? { currency } : {}),
      },
    },
    provenance: { source: "computed" },
  };
}

describe("covered-call assignment below the cost basis", () => {
  const coveredCall = (costBasis?: number) =>
    createOptionRecommendationValidation({
      strategy: "covered_call",
      ownedSymbol: "XYZ",
      ...(costBasis !== undefined ? { costBasis } : {}),
    });
  const primary = (strike: number, underlying = "XYZ") =>
    table(`| Primary | ${underlying} | call | ${strike} | ${EXPIRY} |`);
  const chain = context([
    callChain("XYZ", [
      [43, 0.85, 0.9],
      [45, 0.4, 0.42],
      [50, 0, 0],
    ]),
  ]);

  it("states the per-share loss from strike plus the bid against the basis", () => {
    expect(coveredCall(51).notice?.(primary(43), chain)).toEqual({
      customType: ASSIGNMENT_NOTICE_TYPE,
      text: "Assignment below cost basis: the recommended XYZ 2026-12-18 43 call has a strike below your $51.00 cost basis. If assigned, you sell at $43.00 plus the $0.85 premium (bid), $43.85 per share: a realized loss of $7.15 per share against your basis.",
    });
  });

  it("uses the last price when the call shows no bid", () => {
    const lastOnly = context([callChain("XYZ", [[43, 0, 0.9]])]);
    expect(coveredCall(51).notice?.(primary(43), lastOnly)?.text).toContain(
      "plus the $0.90 premium (last price, no bid), $43.90 per share: a realized loss of $7.10 per share",
    );
  });

  it("states the loss unless the premium covers the gap when the chain shows no premium", () => {
    expect(coveredCall(51).notice?.(primary(50), chain)?.text).toBe(
      "Assignment below cost basis: the recommended XYZ 2026-12-18 50 call has a strike $1.00 below your $51.00 cost basis. If assigned, you realize a loss per share unless the premium you collect is more than $1.00.",
    );
  });

  it("owes no notice when the strike is at or above the basis, or the premium covers the gap", () => {
    expect(coveredCall(43).notice?.(primary(43), chain)).toBeUndefined();
    expect(coveredCall(40).notice?.(primary(45), chain)).toBeUndefined();
    // 45 + 0.40 = 45.40, at the 45.40 basis: no loss.
    expect(coveredCall(45.4).notice?.(primary(45), chain)).toBeUndefined();
  });

  it("owes no notice without a grounded basis, a recorded call, or the held underlying", () => {
    expect(coveredCall().notice?.(primary(43), chain)).toBeUndefined();
    expect(coveredCall(51).notice?.("No contract recommended: no bids.", chain)).toBeUndefined();
    const other = context([callChain("XYZ", [[43, 0.85, 0.9]]), callChain("IDX", [[43, 1, 1]])]);
    expect(coveredCall(51).notice?.(primary(43, "IDX"), other)).toBeUndefined();
  });

  it("owes no notice for an answer the record check rejects", () => {
    expect(coveredCall(51).notice?.(primary(44), chain)).toBeUndefined();
  });

  it("labels the figures in the chain's stated currency, or none when it states none", () => {
    const eur = context([callChain("XYZ", [[43, 0.85, 0.9]], "EUR")]);
    expect(coveredCall(51).notice?.(primary(43), eur)?.text).toContain(
      "below your EUR 51.00 cost basis. If assigned, you sell at EUR 43.00 plus the EUR 0.85 premium",
    );
    const bare = context([callChain("XYZ", [[43, 0.85, 0.9]], null)]);
    expect(coveredCall(51).notice?.(primary(43), bare)?.text).toContain(
      "below your 51.00 cost basis",
    );
  });

  it("uses a bid when the chain lists no last price", () => {
    const evidence = callChain("XYZ", [[43, 0.85, 0]]);
    const optionChain = (evidence.value as { optionChain: { callQuotes: object[] } }).optionChain;
    optionChain.callQuotes = [{ strike: 43, bid: 0.85 }];
    expect(coveredCall(51).notice?.(primary(43), context([evidence]))?.text).toContain(
      "plus the $0.85 premium (bid)",
    );
  });

  it("reads the latest chain fetched for the same underlying and expiry", () => {
    const refetched = context([callChain("XYZ", [[43, 0.85, 0.9]])], []);
    refetched.currentEvidence.push(callChain("XYZ", [[43, 0.95, 1]]));
    expect(coveredCall(51).notice?.(primary(43), refetched)?.text).toContain(
      "plus the $0.95 premium (bid), $43.95 per share: a realized loss of $7.05 per share",
    );
  });

  it("skips a later fetch of the same expiry that does not list the call", () => {
    const putsOnly = context([callChain("XYZ", [[43, 0.85, 0.9]]), callChain("XYZ", [])]);
    expect(coveredCall(51).notice?.(primary(43), putsOnly)?.text).toContain(
      "plus the $0.85 premium (bid)",
    );
  });

  it("decides below-basis and the loss from the displayed cents, never stating $0.00", () => {
    const flat = context([
      callChain("XYZ", [
        [25, 0, 0],
        [43, 0.85, 0.9],
        [2.67, 0, 0],
      ]),
    ]);
    // 25.004 and 25.005 both display as $25.00, the strike itself.
    expect(coveredCall(25.004).notice?.(primary(25), flat)).toBeUndefined();
    expect(coveredCall(25.005).notice?.(primary(25), flat)).toBeUndefined();
    // 2.675 displays as $2.67, the strike itself.
    expect(coveredCall(2.675).notice?.(primary(2.67), flat)).toBeUndefined();
    // 43.854 displays as $43.85, exactly the strike plus the bid.
    expect(coveredCall(43.854).notice?.(primary(43), flat)).toBeUndefined();
    expect(coveredCall(43.86).notice?.(primary(43), flat)?.text).toContain(
      "a realized loss of $0.01 per share",
    );
  });

  it("never owes a protective put an assignment notice", () => {
    const put = createOptionRecommendationValidation({
      strategy: "protective_put",
      ownedSymbol: "XYZ",
      costBasis: 51,
    });
    const text = table(`| Primary | XYZ | put | 43 | ${EXPIRY} |`);
    expect(put.notice?.(text, context([chainEvidence("XYZ", [43])]))).toBeUndefined();
  });
});

describe("the cost basis an assignment notice may state", () => {
  it("is the workflow's basis when the router states no other", () => {
    expect(assignmentNoticeBasis(25, undefined)).toBe(25);
  });

  it("is the workflow's basis when the router's slot agrees with it", () => {
    expect(assignmentNoticeBasis(25, 25)).toBe(25);
    expect(assignmentNoticeBasis(2500, "$2,500.00")).toBe(2500);
  });

  it("is withheld when the router's entity and slot bases disagree or the slot is unreadable", () => {
    // A $2,500 total for 100 shares: the entity kept 2500, the slot said 25 per share.
    expect(assignmentNoticeBasis(2500, 25)).toBeUndefined();
    expect(assignmentNoticeBasis(25, "25 per share")).toBeUndefined();
    expect(assignmentNoticeBasis(25, { amount: 25 })).toBeUndefined();
  });

  it("is absent when the workflow has no basis", () => {
    expect(assignmentNoticeBasis(undefined, 25)).toBeUndefined();
  });
});

describe("option chain fetch step", () => {
  const fetchValidation = createOptionChainFetchValidation("XYZ");
  const fetchContext = (current: EvidenceRecord[]): PromptValidationContext => ({
    stepType: "fetch_chain",
    currentEvidence: current,
    priorEvidence: [],
  });

  it("passes a step that called the option-chain tool, even when the fetch failed", () => {
    expect(fetchValidation.validate("", fetchContext([chainEvidence("XYZ", [95])]))).toEqual([]);
    expect(
      fetchValidation.validate("", fetchContext([chainEvidence("XYZ", [], [], "error")])),
    ).toEqual([]);
  });

  it("fails a step that answered without calling the option-chain tool", () => {
    const quoteOnly: EvidenceRecord = {
      label: "tool:get_stock_quote",
      value: { tool: "get_stock_quote", outcome: "ok" },
      provenance: { source: "computed" },
    };
    const errors = fetchValidation.validate(
      "The earlier chain applies.",
      fetchContext([quoteOnly]),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("call get_option_chain for XYZ now");
    expect(fetchValidation.validate("The earlier chain applies.")).toEqual(errors);
  });

  it("asks the repair to fetch now instead of reusing earlier chains", () => {
    const repair = fetchValidation.repairPrompt(["no chain"]);
    expect(repair).toContain("- no chain");
    expect(repair).toContain("Call get_option_chain for XYZ");
    expect(repair).toContain("Do not reuse option chains from earlier turns.");
  });
});
