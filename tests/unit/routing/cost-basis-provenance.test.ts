import { describe, expect, it } from "vitest";
import {
  buildAssumptionsBlockFromRouter,
  buildDisclosureBlock,
} from "../../../src/prompts/workflow-prompts.js";
import { route } from "../../../src/routing/router.js";
import type {
  RememberedCostBasis,
  RouterInputContext,
  RouterLlmClient,
} from "../../../src/routing/router-types.js";
import { resolveOptionsScreenerSlots } from "../../../src/routing/slot-resolver.js";
import { optionUnderlying, workflowEntities } from "../../../src/routing/workflow-entities.js";
import { attachedBlock } from "../../../src/runtime/attached-input.js";

// #248, the principle: the router decides meaning, the check decides
// provenance. These tests pin what the check proves (the user's words, a
// price-like number in them, this holding) and how the latest verified
// statement per holding is used when the router returns no source.

type Turns = RouterInputContext["priorTurns"];

function client(
  entities: Record<string, unknown>,
  options: { workflow?: string; slots?: Record<string, unknown> } = {},
): RouterLlmClient {
  const body = JSON.stringify({
    routeKind: options.workflow ? "workflow_dispatch" : "agent_task",
    ...(options.workflow ? { workflow: options.workflow } : {}),
    entities,
    slots: options.slots ?? {},
    preference_updates: [],
    missing_required: [],
    reasoning: "test",
  });
  return {
    async complete() {
      return body;
    },
  };
}

function routeWith(
  text: string,
  entities: Record<string, unknown>,
  context: Partial<RouterInputContext> = {},
  options: { workflow?: string; slots?: Record<string, unknown> } = {},
) {
  return route(
    { text, priorTurns: [], profileSnapshot: {}, recentWorkflowRuns: [], ...context },
    client(entities, options),
  );
}

const current = (span: string) => ({ turn: 0, span, kind: "per_share" });

describe("a total cost basis the router did not read", () => {
  it.each([
    "I own 100 AAPL shares and my cost basis is $2,500 in total. Covered calls?",
    "I own 100 AAPL shares, total cost basis $15,000. Covered calls?",
    "I own 100 AAPL shares, cost basis $15,000 (total). Covered calls?",
    "I own 100 AAPL shares, $15,000 total cost basis. Covered calls?",
  ])("stays missing instead of becoming a per-share basis: %s", async (text) => {
    const result = await routeWith(
      text,
      { symbols: ["AAPL"], heldSymbol: "AAPL", optionStrategy: "covered_call" },
      {},
      { workflow: "options_screener" },
    );
    expect(result.entities.costBasis).toBeUndefined();
    expect(result.entities.budget).toBeUndefined();
  });

  it("still reads a per-share basis next to a total share count", async () => {
    const result = await routeWith(
      "My AAPL cost basis is $25, total 100 shares. Covered calls?",
      { symbols: ["AAPL"], heldSymbol: "AAPL", optionStrategy: "covered_call" },
      {},
      { workflow: "options_screener" },
    );
    expect(result.entities.costBasis).toBe(25);
  });
});

describe("cost basis provenance: the holding is always known (#248)", () => {
  it("checks a covered-call basis against the underlying when no held symbol is extracted", async () => {
    const twoHoldings = await routeWith(
      "My MSFT basis is $300. Covered calls on AAPL?",
      { symbols: ["AAPL"], costBasis: 300, costBasisSource: current("$300") },
      {},
      { workflow: "options_screener" },
    );
    const priorOther = await routeWith(
      "Sell covered calls on AAPL",
      {
        symbols: ["AAPL"],
        costBasis: 300,
        costBasisSource: { turn: 0, span: "$300", kind: "per_share" },
      },
      { priorTurns: [{ role: "user", text: "My MSFT cost basis is $300" }] },
      { workflow: "options_screener" },
    );

    expect(twoHoldings.entities.costBasis).toBeUndefined();
    expect(priorOther.entities.costBasis).toBeUndefined();
  });

  it("keeps the plain covered-call basis and records its citation for the underlying", async () => {
    const result = await routeWith(
      "I own 100 AAPL at $150, covered call?",
      { symbols: ["AAPL"], costBasis: 150, costBasisSource: current("at $150") },
      {},
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisCitation).toMatchObject({
      symbol: "AAPL",
      text: "I own 100 AAPL at $150, covered call?",
    });
  });

  it("has no basis without a holding", async () => {
    const result = await routeWith("My cost basis is $150. What should I do?", {
      symbols: [],
      costBasis: 150,
      costBasisSource: current("$150"),
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis provenance: which amount in a turn is the basis is the router's reading (#248)", () => {
  const cases: Array<[string, string, number]> = [
    [
      "I own 100 shares of AAPL at a $300 cost basis. Should I sell the $360 covered call expiring in January?",
      "$300 cost basis",
      300,
    ],
    ["My AAPL cost basis is $150, should I sell the $170 covered call?", "cost basis is $150", 150],
    [
      "I bought AAPL at $120 and want at least $2 premium on a covered call.",
      "bought AAPL at $120",
      120,
    ],
    ["My AAPL basis is $250 and I want $500 a month from covered calls.", "basis is $250", 250],
    ["My AAPL cost basis is $140 a share, not $160. Covered calls?", "$140 a share", 140],
  ];

  it.each(cases)("keeps the cited basis in %j", async (text, span, basis) => {
    const result = await routeWith(text, {
      symbols: ["AAPL"],
      costBasis: basis,
      costBasisSource: current(span),
    });

    expect(result.entities.costBasis).toBe(basis);
  });
});

describe("cost basis provenance: ownership by clause in a turn naming several holdings (#248)", () => {
  const each = async (text: string, symbol: string, basis: number, span: string) =>
    (
      await routeWith(text, {
        symbols: [symbol],
        costBasis: basis,
        costBasisSource: current(span),
      })
    ).entities.costBasis;

  it("keeps each holding's own amount", async () => {
    const own = "I own AAPL at $150 and MSFT at $300";
    const paid = "I paid $150 for my AAPL and $300 for my MSFT shares";

    expect(await each(own, "AAPL", 150, "AAPL at $150")).toBe(150);
    expect(await each(own, "MSFT", 300, "MSFT at $300")).toBe(300);
    expect(await each(paid, "AAPL", 150, "$150 for my AAPL")).toBe(150);
    expect(await each(paid, "MSFT", 300, "$300 for my MSFT shares")).toBe(300);
  });

  it("drops either amount cited for the other holding", async () => {
    const own = "I own AAPL at $150 and MSFT at $300";
    const paid = "I paid $150 for my AAPL and $300 for my MSFT shares";

    expect(await each(own, "AAPL", 300, "MSFT at $300")).toBeUndefined();
    expect(await each(own, "MSFT", 150, "AAPL at $150")).toBeUndefined();
    expect(await each(paid, "AAPL", 300, "$300 for my MSFT shares")).toBeUndefined();
    expect(
      await each("I paid $150 for AAPL plus $300 for MSFT", "AAPL", 300, "AAPL plus $300"),
    ).toBeUndefined();
  });
});

describe("cost basis provenance: the latest verified statement wins (#248)", () => {
  const opening = "I own 100 AAPL shares at $150. Covered call?";
  const remembered = (costBasis: number, userTurns: string[], turn = 0): RememberedCostBasis => ({
    symbol: "AAPL",
    costBasis,
    source: { turn, span: `$${costBasis}`, kind: "per_share" },
    userTurns,
  });
  const priorTurns: Turns = [
    { role: "user", text: opening },
    { role: "assistant", text: "Sell the AAPL 160 call." },
  ];
  const followUp = (
    text: string,
    entities: Record<string, unknown>,
    memory: RememberedCostBasis[],
  ) =>
    routeWith(
      text,
      { symbols: ["AAPL"], ...entities },
      { priorTurns, rememberedCostBases: memory },
      { workflow: "options_screener" },
    );

  it("accepts a source-less basis equal to the latest remembered one, with its citation", async () => {
    const result = await followUp("What about 45 days out instead?", { costBasis: 150 }, [
      remembered(150, [opening]),
    ]);

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisFrom).toBe("earlier_turn");
    expect(result.entities.costBasisCitation).toMatchObject({ symbol: "AAPL", text: opening });
  });

  it("accepts an earlier-turn citation only when it equals the latest remembered basis", async () => {
    const same = await followUp(
      "What about 45 days out instead?",
      { costBasis: 150, costBasisSource: { turn: 0, span: "$150", kind: "per_share" } },
      [remembered(150, [opening])],
    );
    const stale = await followUp(
      "What about 45 days out instead?",
      { costBasis: 150, costBasisSource: { turn: 0, span: "$150", kind: "per_share" } },
      [remembered(140, [opening, "Actually it is $140."], 1)],
    );
    const nothingRemembered = await followUp(
      "What about 45 days out instead?",
      { costBasis: 150, costBasisSource: { turn: 0, span: "$150", kind: "per_share" } },
      [],
    );

    expect(same.entities.costBasis).toBe(150);
    expect(stale.entities.costBasis).toBeUndefined();
    expect(nothingRemembered.entities.costBasis).toBeUndefined();
  });

  it("carries the latest basis when the router returns none and nothing newer is stated", async () => {
    const result = await followUp("What about 45 days out instead?", {}, [
      remembered(150, [opening]),
    ]);

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisFrom).toBe("earlier_turn");
  });

  it.each([
    "actually it was 150",
    "my basis is really 150 - what about calls 45 days out?",
    "bought 100 more AAPL at 190",
  ])("stops the carry when a later turn states another price-like number: %j", async (text) => {
    const result = await followUp(text, {}, [remembered(140, [opening.replace("150", "140")])]);

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("prefers the latest user statement over a saved position", async () => {
    const result = await followUp("What about 45 days out instead?", { costBasis: 120 }, [
      remembered(150, [opening]),
    ]);
    const carried = await routeWith(
      "What about 45 days out instead?",
      { symbols: ["AAPL"] },
      {
        priorTurns,
        rememberedCostBases: [remembered(150, [opening])],
        portfolioPositions: [{ symbol: "AAPL", quantity: 100, costBasis: 120 }],
      },
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBeUndefined();
    expect(carried.entities.costBasis).toBe(150);
  });

  it("never fills a saved basis once the user stated one this session, even when the carry stops", async () => {
    const result = await routeWith(
      "Should I sell covered calls on my AAPL shares?",
      { symbols: ["AAPL"], heldSymbol: "AAPL" },
      {
        // The statements have left the router's window; the session still has them.
        priorTurns: [],
        rememberedCostBases: [remembered(150, [opening, "actually it was 140"])],
        portfolioPositions: [{ symbol: "AAPL", quantity: 100, costBasis: 120 }],
      },
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis provenance: a correction with no ticker is recorded for its holding (#248)", () => {
  it("records the correction for the holding earlier user turns name", async () => {
    const result = await routeWith(
      "Actually, my cost basis is $150 a share",
      {
        symbols: [],
        costBasis: 150,
        costBasisSource: { turn: 2, span: "$150 a share", kind: "per_share" },
      },
      {
        priorTurns: [
          { role: "user", text: "I own 100 AMD shares at $140. Covered call?" },
          { role: "assistant", text: "Sell the AMD 160 call; ATM, 35 DTE." },
        ],
      },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisCitation).toMatchObject({
      symbol: "AMD",
      text: "Actually, my cost basis is $150 a share",
    });
  });
});

describe("cost basis provenance: the router's slot agrees with the basis (#248)", () => {
  const slot = { cost_basis: { value: 160, source: "user", confidence: "high" } };

  it("removes the slot when the basis is dropped", async () => {
    const result = await routeWith(
      "Tell me about AAPL covered calls.",
      { symbols: ["AAPL"], costBasis: 160 },
      {},
      { slots: slot },
    );

    expect(result.entities.costBasis).toBeUndefined();
    expect(result.slots.cost_basis).toBeUndefined();
    expect(buildAssumptionsBlockFromRouter(result.slots)).not.toMatch(/cost/i);
  });

  it("rewrites the slot for a basis carried from an earlier turn", async () => {
    const opening = "I own 100 AAPL shares at $150. Covered call?";
    const result = await routeWith(
      "What about 45 days out?",
      { symbols: ["AAPL"] },
      {
        priorTurns: [{ role: "user", text: opening }],
        rememberedCostBases: [
          {
            symbol: "AAPL",
            costBasis: 150,
            source: { turn: 0, span: "$150", kind: "per_share" },
            userTurns: [opening],
          },
        ],
      },
      { slots: slot },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(result.slots.cost_basis).toMatchObject({ value: 150, source: "prior_context" });
  });

  it("leaves the slot of a basis kept as the router stated it", async () => {
    const result = await routeWith(
      "My AAPL cost basis is $160. Covered calls?",
      { symbols: ["AAPL"], costBasis: 160, costBasisSource: current("$160") },
      {},
      { slots: slot },
    );

    expect(result.slots.cost_basis).toMatchObject({ value: 160, source: "user" });
  });
});

describe("cost basis provenance: assumption labels (#248)", () => {
  const label = (costBasisFrom?: "earlier_turn" | "saved_position") => {
    const resolution = resolveOptionsScreenerSlots(
      { symbols: ["AAPL"], optionStrategy: "covered_call", costBasis: 150, costBasisFrom },
      {},
    );
    return buildDisclosureBlock(
      { costBasis: resolution.resolved.costBasis },
      { costBasis: resolution.sources.costBasis },
    );
  };

  it("labels a basis by where it came from", () => {
    expect(label()).toContain("User-specified: cost basis (150)");
    expect(label("earlier_turn")).toContain("From prior context: cost basis (150)");
    expect(label("saved_position")).toContain("From memory: cost basis (150)");
  });
});

describe("cost basis provenance: the check and the workflow share one underlying (#248)", () => {
  const opening = "I own 100 AAPL at $160 a share. Covered calls 30 days out?";
  const aaplRemembered: RememberedCostBasis = {
    symbol: "AAPL",
    costBasis: 160,
    source: { turn: 0, span: "$160 a share", kind: "per_share" },
    userTurns: [opening],
  };
  const catalystFirst = {
    symbols: ["AAPL", "MSFT"],
    heldSymbol: "MSFT",
    catalystSymbols: ["AAPL"],
  };

  /** The symbol the options workflow runs on, read the way dispatch reads it. */
  const workflowUnderlying = (output: Awaited<ReturnType<typeof routeWith>>) =>
    resolveOptionsScreenerSlots(workflowEntities(output), {}).resolved.symbol;

  it("does not carry one holding's basis into a covered call on another listed after it", async () => {
    const result = await routeWith(
      "Covered calls on MSFT ahead of AAPL earnings?",
      catalystFirst,
      {
        priorTurns: [
          { role: "user", text: opening },
          { role: "assistant", text: "Sell the AAPL 175 call." },
        ],
        rememberedCostBases: [aaplRemembered],
      },
      { workflow: "options_screener" },
    );

    expect(workflowUnderlying(result)).toBe("MSFT");
    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops another holding's amount cited in the same turn as the underlying's", async () => {
    const result = await routeWith(
      "I've got MSFT shares at $300 and AAPL at $150. With AAPL earnings next week, covered calls on MSFT?",
      { ...catalystFirst, costBasis: 150, costBasisSource: current("AAPL at $150") },
      {},
      { workflow: "options_screener" },
    );

    expect(workflowUnderlying(result)).toBe("MSFT");
    expect(result.entities.costBasis).toBeUndefined();
  });

  it.each<[string, string, Record<string, unknown>, Record<string, unknown>]>([
    [
      "held symbol listed after a catalyst",
      "I've got MSFT shares at $300 and AAPL at $150. With AAPL earnings next week, covered calls on MSFT?",
      { ...catalystFirst, costBasis: 300, costBasisSource: current("MSFT shares at $300") },
      {},
    ],
    [
      "underlying named only in a symbol slot",
      "My AAPL basis is $150. Covered calls?",
      { symbols: [], costBasis: 150, costBasisSource: current("$150") },
      { symbol: { value: "AAPL", source: "user", confidence: "high" } },
    ],
    [
      "symbol slot listing more holdings than the entities",
      "My AAPL basis is $150 and MSFT is $300. Covered calls?",
      { symbols: ["MSFT"], costBasis: 300, costBasisSource: current("MSFT is $300") },
      { symbols: { value: ["AAPL", "MSFT"], source: "user", confidence: "high" } },
    ],
    [
      "extracted held symbol",
      "I own 100 shares of AAPL at $150. Covered calls with MSFT earnings coming?",
      { symbols: ["MSFT", "AAPL"], costBasis: 150, costBasisSource: current("$150") },
      {},
    ],
  ])(
    "records any basis for the symbol the workflow runs on: %s",
    async (_name, text, entities, slots) => {
      const result = await routeWith(text, entities, {}, { workflow: "options_screener", slots });

      if (result.entities.costBasis !== undefined) {
        expect(result.entities.costBasisCitation?.symbol).toBe(workflowUnderlying(result));
      }
      expect(optionUnderlying(workflowEntities(result))).toBe(workflowUnderlying(result));
    },
  );
});

describe("cost basis provenance: only what the user typed is the user's words (#248)", () => {
  const typed = "I own 100 AAPL. Which covered call should I sell?";
  const withBlock = (words: string, kind: string, lines: string[]) =>
    [words, attachedBlock(kind, lines)].join("\n\n");

  it("drops a figure cited from an attached report or portfolio", async () => {
    const report = await routeWith(
      withBlock(typed, "report", ["AAPL closed at $231.40"]),
      { symbols: ["AAPL"], costBasis: 231.4, costBasisSource: current("AAPL closed at $231.40") },
      {},
      { workflow: "options_screener" },
    );
    const portfolio = await routeWith(
      withBlock(typed, "portfolio", ["- AAPL: 100 @ $120.00, cost basis $12,000.00"]),
      { symbols: ["AAPL"], costBasis: 120, costBasisSource: current("100 @ $120.00") },
      {},
      { workflow: "options_screener" },
    );
    const extractedFromBlock = await routeWith(
      withBlock(typed, "report", ["Analyst note: cost basis is $231.40"]),
      { symbols: ["AAPL"] },
      {},
      { workflow: "options_screener" },
    );

    expect(report.entities.costBasis).toBeUndefined();
    expect(portfolio.entities.costBasis).toBeUndefined();
    expect(extractedFromBlock.entities.costBasis).toBeUndefined();
  });

  it("keeps a basis the user typed alongside an attachment and records the typed words", async () => {
    const words = "My AAPL basis is $150. Covered call?";
    const result = await routeWith(
      withBlock(words, "report", ["AAPL closed at $231.40"]),
      { symbols: ["AAPL"], costBasis: 150, costBasisSource: current("$150") },
      {},
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisCitation?.text).toBe(words);
  });
});

describe("cost basis provenance: the extractor's reading passes the same check (#248)", () => {
  it("drops an extracted basis stated for another holding", async () => {
    const other = await routeWith(
      "My MSFT basis is $300. Covered calls on AAPL?",
      { symbols: ["AAPL"] },
      {},
      { workflow: "options_screener" },
    );
    const firstOfTwo = await routeWith(
      "My AAPL basis is $150 and MSFT basis is $300. Covered calls on MSFT?",
      { symbols: ["MSFT"] },
      {},
      { workflow: "options_screener" },
    );

    expect(other.entities.costBasis).toBeUndefined();
    expect(firstOfTwo.entities.costBasis).toBeUndefined();
  });

  it("keeps an extracted basis for the underlying and cites the words it read", async () => {
    const words = "My AAPL basis is $150. Covered calls?";
    const result = await routeWith(
      words,
      { symbols: ["AAPL"] },
      {},
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisCitation).toMatchObject({ symbol: "AAPL", text: words });
  });

  it("checks the basis of the minimal fallback route the same way", async () => {
    const failing: RouterLlmClient = {
      async complete() {
        return "not json";
      },
    };
    const input = (text: string) => ({
      text,
      priorTurns: [] as Turns,
      profileSnapshot: {},
      recentWorkflowRuns: [],
    });
    const own = await route(input("My AAPL basis is $150. Covered calls?"), failing);
    const attached = await route(
      input(
        [
          "Which covered call on AAPL should I sell?",
          attachedBlock("report", ["Analyst note: AAPL cost basis is $231.40"]),
        ].join("\n\n"),
      ),
      failing,
    );

    expect(own.entities.costBasis).toBe(150);
    expect(own.entities.costBasisCitation?.symbol).toBe("AAPL");
    expect(attached.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis provenance: a repeat of the remembered basis stops at a later correction (#248)", () => {
  const opening = "I own 100 AAPL at $160 a share. Covered calls 30 days out?";
  const remembered: RememberedCostBasis = {
    symbol: "AAPL",
    costBasis: 160,
    source: { turn: 0, span: "$160 a share", kind: "per_share" },
    userTurns: [opening, "Actually my basis was 140, not 160."],
  };
  const priorTurns: Turns = [
    { role: "user", text: opening },
    { role: "assistant", text: "Sell the AAPL 175 call." },
    { role: "user", text: "Actually my basis was 140, not 160." },
    { role: "assistant", text: "Noted." },
  ];

  it.each<[string, Record<string, unknown>]>([
    ["no source", { costBasis: 160 }],
    [
      "citing the stale turn",
      { costBasis: 160, costBasisSource: { turn: 0, span: "$160 a share", kind: "per_share" } },
    ],
  ])("drops the old basis repeated with %s", async (_name, entities) => {
    const result = await routeWith(
      "What about 45 days out?",
      { symbols: ["AAPL"], ...entities },
      { priorTurns, rememberedCostBases: [remembered] },
      { workflow: "options_screener" },
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it.each([
    "What about 45 days out instead?",
    "What about 30 days to expiry?",
    "And in 2 weeks?",
    "What if I sell 3 contracts?",
    "Only on 100 shares?",
  ])("a number followed by a time or count unit is not price-like: %j", async (text) => {
    const memory: RememberedCostBasis = { ...remembered, userTurns: [opening] };
    const repeated = await routeWith(
      text,
      { symbols: ["AAPL"], costBasis: 160 },
      { priorTurns: priorTurns.slice(0, 2), rememberedCostBases: [memory] },
      { workflow: "options_screener" },
    );
    const carried = await routeWith(
      text,
      { symbols: ["AAPL"] },
      { priorTurns: priorTurns.slice(0, 2), rememberedCostBases: [memory] },
      { workflow: "options_screener" },
    );

    expect(repeated.entities.costBasis).toBe(160);
    expect(carried.entities.costBasis).toBe(160);
  });
});

describe("cost basis provenance: totals and lots read whole (#248)", () => {
  it("does not split a clause inside a thousands separator", async () => {
    const result = await routeWith(
      "I paid $15,000 for 100 AAPL shares and $30,000 for 100 MSFT shares.",
      {
        symbols: ["AAPL", "MSFT"],
        costBasis: 150,
        costBasisSource: {
          turn: 0,
          span: "$15,000 for 100 AAPL shares",
          kind: "total",
          quantity: 100,
        },
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("judges lots by the sentence that holds them", async () => {
    const result = await routeWith("My AAPL lots: 100 at $140 and 50 at $170. MSFT is at $300.", {
      symbols: ["AAPL", "MSFT"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span: "100 at $140 and 50 at $170",
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("pairs a total with the share count in its own span", async () => {
    const text = "I own 200 AAPL shares; the first 100 cost me $15,000.";
    const span = "the first 100 cost me $15,000";
    const misScaled = await routeWith(text, {
      symbols: ["AAPL"],
      costBasis: 75,
      costBasisSource: { turn: 0, span, kind: "total", quantity: 200 },
    });
    const paired = await routeWith(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span, kind: "total", quantity: 100 },
    });

    expect(misScaled.entities.costBasis).toBeUndefined();
    expect(paired.entities.costBasis).toBe(150);
  });
});
