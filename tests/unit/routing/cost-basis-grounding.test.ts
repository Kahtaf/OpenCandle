import { describe, expect, it } from "vitest";
import {
  postProcessRouterOutput,
  route,
  validateRouterOutput,
} from "../../../src/routing/router.js";
import type {
  RememberedCostBasis,
  RouterInputContext,
  RouterLlmClient,
} from "../../../src/routing/router-types.js";

// User contract (#248): a cost basis the router returns reaches the answer only
// when the router cites the user's own words for it, and those words state that
// value for that holding. Anything else is dropped, so the answer discloses the
// missing basis instead of computing return-if-assigned from a wrong number.

const BASE_INPUT: RouterInputContext = {
  text: "analyze AAPL",
  priorTurns: [],
  profileSnapshot: {},
  recentWorkflowRuns: [],
};

function outputFor(entities: Record<string, unknown>, workflow?: string): RouterLlmClient {
  const body = JSON.stringify({
    routeKind: workflow ? "workflow_dispatch" : "agent_task",
    ...(workflow ? { workflow } : {}),
    entities,
    slots: {},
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

type Turns = RouterInputContext["priorTurns"];

/** The latest basis the user stated for a holding, as the session coordinator derives it. */
function latestBasis(
  symbol: string,
  costBasis: number,
  userTurns: string[],
  source: { turn: number; span: string; kind: "per_share" },
): RememberedCostBasis {
  return { symbol, costBasis, source, userTurns };
}

async function basisFor(
  text: string,
  entities: Record<string, unknown>,
  priorTurns: Turns = [],
  extra: Partial<RouterInputContext> = {},
) {
  return route({ ...BASE_INPUT, ...extra, text, priorTurns }, outputFor(entities));
}

describe("cost basis source spans: the two known misses (#248)", () => {
  const correctionTurns: Turns = [
    { role: "user", text: "My AAPL cost basis is $100." },
    { role: "assistant", text: "Got it." },
  ];
  const correction = "Actually, it is $150. Use that for covered calls on AAPL.";

  it("keeps a cross-turn correction the router cites from the correcting turn", async () => {
    const result = await basisFor(
      correction,
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: { turn: 2, span: "Actually, it is $150", kind: "per_share" },
      },
      correctionTurns,
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops the stale basis when the router cites the turn the user later corrected", async () => {
    const result = await basisFor(
      correction,
      {
        symbols: ["AAPL"],
        costBasis: 100,
        costBasisSource: { turn: 0, span: "My AAPL cost basis is $100", kind: "per_share" },
      },
      correctionTurns,
    );

    expect(result.entities.costBasis).toBeUndefined();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "cost_basis_not_grounded" }),
    );
  });

  it("drops the stale basis when the router cites the correction but returns the old value", async () => {
    const result = await basisFor(
      correction,
      {
        symbols: ["AAPL"],
        costBasis: 100,
        costBasisSource: { turn: 2, span: "Actually, it is $150", kind: "per_share" },
      },
      correctionTurns,
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps a basis derived from a total purchase price and its share count", async () => {
    const result = await basisFor(
      "The total purchase price of 100 AAPL shares was $15,000. Covered call ideas?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: {
          turn: 0,
          span: "The total purchase price of 100 AAPL shares was $15,000",
          kind: "total",
          quantity: 100,
        },
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a total-derived basis whose quotient misses the stated numbers by more than 0.5%", async () => {
    const result = await basisFor(
      "The total purchase price of 100 AAPL shares was $15,000. Covered call ideas?",
      {
        symbols: ["AAPL"],
        costBasis: 151,
        costBasisSource: {
          turn: 0,
          span: "The total purchase price of 100 AAPL shares was $15,000",
          kind: "total",
          quantity: 100,
        },
      },
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a total-derived basis when the cited share count is not in the span", async () => {
    const result = await basisFor("I paid $15,000 for my AAPL shares. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span: "I paid $15,000 for my AAPL shares",
        kind: "total",
        quantity: 100,
      },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: spelled-out amounts (#248)", () => {
  it("keeps a per-share basis the user spelled out in words", async () => {
    const result = await basisFor(
      "I bought AAPL at a hundred and fifty dollars a share. Covered call ideas?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: {
          turn: 0,
          span: "I bought AAPL at a hundred and fifty dollars a share",
          kind: "per_share",
        },
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a basis derived from a spelled-out total", async () => {
    const result = await basisFor(
      "I paid fifteen thousand dollars for 100 shares of AAPL. Covered call ideas?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: {
          turn: 0,
          span: "I paid fifteen thousand dollars for 100 shares of AAPL",
          kind: "total",
          quantity: 100,
        },
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps spelled-out lots without merging numbers across a comma", async () => {
    const span = "a hundred at a hundred forty, fifty at a hundred seventy";
    const result = await basisFor(`I hold AAPL: ${span}. Covered call ideas?`, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span,
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a value the spelled-out words do not state", async () => {
    const result = await basisFor(
      "I bought AAPL at a hundred and fifty dollars a share. Covered call ideas?",
      {
        symbols: ["AAPL"],
        costBasis: 105,
        costBasisSource: {
          turn: 0,
          span: "I bought AAPL at a hundred and fifty dollars a share",
          kind: "per_share",
        },
      },
    );

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: multi-lot averages (#248)", () => {
  const text = "I bought 100 AAPL at $140 and 50 at $170. Covered call ideas?";
  const span = "I bought 100 AAPL at $140 and 50 at $170";

  it("keeps the share-weighted average of the lots the user stated", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span,
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a simple (unweighted) average of the lot prices", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 155,
      costBasisSource: {
        turn: 0,
        span,
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops an average built from a lot the span does not state", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span,
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
          { quantity: 0.0001, price: 9999 },
        ],
      },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a single per-share lot price returned as the position basis", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 140,
      costBasisSource: {
        turn: 0,
        span,
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: adversarial spans (#248)", () => {
  it("drops a span cited from an assistant turn", async () => {
    const result = await basisFor(
      "Covered calls on it?",
      {
        symbols: ["NVDA"],
        costBasis: 450,
        costBasisSource: { turn: 1, span: "NVDA is trading around $450", kind: "per_share" },
      },
      [
        { role: "user", text: "tell me about NVDA" },
        { role: "assistant", text: "NVDA is trading around $450." },
      ],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops assistant or tool text cited under a user turn's index", async () => {
    const result = await basisFor(
      "Covered calls on NVDA?",
      {
        symbols: ["NVDA"],
        costBasis: 450,
        costBasisSource: { turn: 0, span: "trading around $450", kind: "per_share" },
      },
      [
        { role: "user", text: "tell me about NVDA" },
        { role: "assistant", text: "Quote tool: NVDA is trading around $450." },
      ],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a span whose value was edited from the user's words", async () => {
    const result = await basisFor("My AAPL cost basis is $100. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 105,
      costBasisSource: { turn: 0, span: "My AAPL cost basis is $105", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a value the verbatim span does not contain", async () => {
    const result = await basisFor("My AAPL cost basis is $100. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 105,
      costBasisSource: { turn: 0, span: "My AAPL cost basis is $100", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a span that states another holding's basis", async () => {
    const text = "I own MSFT at $300 and AAPL at $150. Covered calls on AAPL?";
    const other = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 300,
      costBasisSource: { turn: 0, span: "I own MSFT at $300", kind: "per_share" },
    });
    const bareInMixedTurn = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 300,
      costBasisSource: { turn: 0, span: "$300", kind: "per_share" },
    });
    const own = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "AAPL at $150", kind: "per_share" },
    });

    expect(other.entities.costBasis).toBeUndefined();
    expect(bareInMixedTurn.entities.costBasis).toBeUndefined();
    expect(own.entities.costBasis).toBe(150);
  });

  it("drops a basis cited from a prior turn about another holding", async () => {
    const result = await basisFor(
      "Covered calls on AAPL?",
      {
        symbols: ["AAPL"],
        costBasis: 300,
        costBasisSource: { turn: 0, span: "I bought MSFT at $300", kind: "per_share" },
      },
      [{ role: "user", text: "I bought MSFT at $300." }],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a basis for a holding no turn names", async () => {
    // The router may infer the holding from memory, but nothing in the
    // conversation ties the user's figure to it.
    const result = await basisFor("Covered calls on my shares? I paid $150 each.", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "I paid $150 each", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("drops a basis with no source, an out-of-range turn, or an empty span", async () => {
    const text = "I bought AAPL at $150. Covered call ideas?";
    const noSource = await basisFor(text, { symbols: ["AAPL"], costBasis: 150 });
    const outOfRange = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 3, span: "I bought AAPL at $150", kind: "per_share" },
    });
    const emptySpan = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "", kind: "per_share" },
    });

    expect(noSource.entities.costBasis).toBeUndefined();
    expect(outOfRange.entities.costBasis).toBeUndefined();
    expect(emptySpan.entities.costBasis).toBeUndefined();
  });

  it("drops a share count returned as a total-derived basis without a separate total", async () => {
    const result = await basisFor("I own 100 shares of AAPL. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 1,
      costBasisSource: {
        turn: 0,
        span: "I own 100 shares of AAPL",
        kind: "total",
        quantity: 100,
      },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: provenance that stands (#248)", () => {
  it("keeps a bare reply to an assistant question about the same holding", async () => {
    const result = await basisFor(
      "$150",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: { turn: 2, span: "$150", kind: "per_share" },
      },
      [
        { role: "user", text: "Covered calls on AAPL?" },
        { role: "assistant", text: "What is your cost basis for AAPL?" },
      ],
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("drops a bare reply when the conversation is about another holding", async () => {
    const result = await basisFor(
      "$150",
      {
        symbols: ["MSFT"],
        costBasis: 150,
        costBasisSource: { turn: 2, span: "$150", kind: "per_share" },
      },
      [
        { role: "user", text: "Covered calls on AAPL?" },
        { role: "assistant", text: "What is your cost basis for AAPL?" },
      ],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps an earlier-turn basis that is the latest one the user stated", async () => {
    const opening = "I own 100 AAPL at $150. Covered call ideas?";
    const priorTurns: Turns = [
      { role: "user", text: opening },
      { role: "assistant", text: "Here are AAPL covered calls." },
    ];
    const source = { turn: 0, span: "I own 100 AAPL at $150", kind: "per_share" as const };
    const latest = { rememberedCostBases: [latestBasis("AAPL", 150, [opening], source)] };
    const cited = await basisFor(
      "What about 2 weeks out?",
      { symbols: ["AAPL"], costBasis: 150, costBasisSource: source },
      priorTurns,
      latest,
    );
    const carried = await basisFor(
      "What about 2 weeks out?",
      { symbols: ["AAPL"] },
      priorTurns,
      latest,
    );
    const unremembered = await basisFor(
      "What about 2 weeks out?",
      { symbols: ["AAPL"], costBasis: 150, costBasisSource: source },
      priorTurns,
    );

    expect(cited.entities.costBasis).toBe(150);
    expect(cited.entities.costBasisFrom).toBe("earlier_turn");
    expect(carried.entities.costBasis).toBe(150);
    expect(unremembered.entities.costBasis).toBeUndefined();
  });

  it("drops an earlier-turn basis once a later turn about the holding names another money amount", async () => {
    // Fail safe: the later amount may be a correction, so the earlier basis no
    // longer stands on its own. The user restating it brings it back.
    const result = await basisFor(
      "What about at $500?",
      {
        symbols: ["NVDA"],
        costBasis: 400,
        costBasisSource: {
          turn: 0,
          span: "I bought 100 shares of NVDA at $400",
          kind: "per_share",
        },
      },
      [{ role: "user", text: "I bought 100 shares of NVDA at $400." }],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("carries an earlier basis past a later turn that names only another holding's amount", async () => {
    const opening = "I bought AAPL at $150.";
    const result = await basisFor(
      "Covered calls on AAPL please.",
      { symbols: ["AAPL"] },
      [
        { role: "user", text: opening },
        { role: "assistant", text: "Noted." },
        { role: "user", text: "I also bought MSFT at $300." },
        { role: "assistant", text: "Noted." },
      ],
      {
        rememberedCostBases: [
          latestBasis("AAPL", 150, [opening, "I also bought MSFT at $300."], {
            turn: 0,
            span: "I bought AAPL at $150",
            kind: "per_share",
          }),
        ],
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("has no basis for a bare reply when no holding is named", async () => {
    const result = await basisFor(
      "$150",
      {
        symbols: [],
        costBasis: 150,
        costBasisSource: { turn: 1, span: "$150", kind: "per_share" },
      },
      [{ role: "assistant", text: "What was your purchase price?" }],
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("checks a correction naming no ticker against the holding the user's turns name", async () => {
    const turns: Turns = [
      { role: "user", text: "I paid $150 a share for AAPL." },
      { role: "assistant", text: "Noted." },
    ];
    const corrected = await basisFor(
      "Actually 160 dollars. Covered calls?",
      {
        symbols: [],
        costBasis: 160,
        costBasisSource: { turn: 2, span: "160 dollars", kind: "per_share" },
      },
      turns,
    );
    const noHolding = await basisFor(
      "Actually 160 dollars. Covered calls?",
      {
        symbols: [],
        costBasis: 160,
        costBasisSource: { turn: 2, span: "160 dollars", kind: "per_share" },
      },
      [
        { role: "user", text: "I paid $150 a share." },
        { role: "assistant", text: "Noted." },
      ],
    );

    expect(corrected.entities.costBasis).toBe(160);
    expect(corrected.entities.costBasisCitation?.symbol).toBe("AAPL");
    expect(noHolding.entities.costBasis).toBeUndefined();
  });

  it("stops a carry at a currency amount, but not at a held ticker or a restatement", async () => {
    const opening = "I bought AAPL at $150.";
    const turns: Turns = [
      { role: "user", text: opening },
      { role: "assistant", text: "Noted." },
    ];
    const latest = {
      rememberedCostBases: [
        latestBasis("AAPL", 150, [opening], {
          turn: 0,
          span: "I bought AAPL at $150",
          kind: "per_share",
        }),
      ],
    };
    const currency = await basisFor(
      "Sorry, it was 160 EUR. Covered calls on AAPL?",
      { symbols: ["AAPL"] },
      turns,
      latest,
    );
    const ticker = await basisFor(
      "I also hold 100 AMD. Covered calls on AAPL?",
      { symbols: ["AAPL", "AMD"] },
      turns,
      latest,
    );
    const restated = await basisFor(
      "Still $150 for AAPL. Covered calls?",
      { symbols: ["AAPL"] },
      turns,
      latest,
    );

    expect(currency.entities.costBasis).toBeUndefined();
    expect(ticker.entities.costBasis).toBe(150);
    expect(restated.entities.costBasis).toBe(150);
  });

  it("matches a span across line breaks and typographic apostrophes", async () => {
    const result = await basisFor("Covered calls on AAPL?\nI’ve   got\nshares bought at $150.", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "I've got shares bought at $150", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a basis for the held underlying when the router listed only the catalyst", async () => {
    const result = await route(
      { ...BASE_INPUT, text: "NVDA earnings are next week; I own AMD at $150, covered calls?" },
      outputFor(
        {
          symbols: ["NVDA"],
          costBasis: 150,
          costBasisSource: { turn: 0, span: "I own AMD at $150", kind: "per_share" },
        },
        "options_screener",
      ),
    );

    expect(result.entities.symbols[0]).toBe("AMD");
    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a router basis that matches the saved position without a span", async () => {
    const result = await basisFor(
      "should I add to my AMD position?",
      { symbols: ["AMD"], costBasis: 52 },
      [],
      { portfolioPositions: [{ symbol: "AMD", quantity: 100, costBasis: 52, currency: "USD" }] },
    );

    expect(result.entities.costBasis).toBe(52);
  });

  it("keeps the verified source on the routed entities for tracing", async () => {
    const source = { turn: 0, span: "I bought AAPL at $150", kind: "per_share" };
    const result = await basisFor("I bought AAPL at $150. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: source,
    });

    expect(result.entities.costBasisSource).toEqual(source);
  });
});

describe("cost basis source spans: number and symbol forms (#248)", () => {
  const perShare = (turn: number, span: string) => ({ turn, span, kind: "per_share" });
  const total = (turn: number, span: string, quantity: number) => ({
    turn,
    span,
    kind: "total",
    quantity,
  });

  it("reads grouped, decimal and k-suffixed amounts", async () => {
    const decimal = await basisFor("I bought 1,000 AAPL at $150.25. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150.25,
      costBasisSource: perShare(0, "I bought 1,000 AAPL at $150.25"),
    });
    const scaled = await basisFor("I paid 15k for 100 shares of AAPL. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: total(0, "I paid 15k for 100 shares of AAPL", 100),
    });

    const millions = await basisFor("I paid $1.5m for 10,000 shares of AAPL. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: total(0, "I paid $1.5m for 10,000 shares of AAPL", 10_000),
    });

    expect(decimal.entities.costBasis).toBe(150.25);
    expect(scaled.entities.costBasis).toBe(150);
    expect(millions.entities.costBasis).toBe(150);
  });

  it("matches a lowercase ticker in the span to the holding", async () => {
    const result = await basisFor("I paid $15,000 for 100 aapl shares. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: total(0, "I paid $15,000 for 100 aapl shares", 100),
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("reads a currency code after an amount as a currency, not another holding", async () => {
    const result = await basisFor("I bought AAPL at 150 INR. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: perShare(0, "I bought AAPL at 150 INR"),
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("still reads a ticker that is also a currency code as a holding", async () => {
    const other = await basisFor("I own AMD at $120 and also own AAPL. Covered calls on AAPL?", {
      symbols: ["AAPL"],
      costBasis: 120,
      costBasisSource: perShare(0, "I own AMD at $120"),
    });
    const own = await basisFor("I paid $15,000 for 100 AMD. Covered calls?", {
      symbols: ["AMD"],
      costBasis: 150,
      costBasisSource: total(0, "I paid $15,000 for 100 AMD", 100),
    });

    expect(other.entities.costBasis).toBeUndefined();
    expect(own.entities.costBasis).toBe(150);
  });

  it("keeps a same-turn correction through the existing-position rewrite", async () => {
    const result = await route(
      {
        ...BASE_INPUT,
        text: "I own AAPL; my cost basis is $100, but actually $150; covered calls?",
      },
      outputFor(
        {
          symbols: ["AAPL"],
          heldSymbol: "AAPL",
          costBasis: 150,
          costBasisSource: perShare(0, "actually $150"),
        },
        "options_screener",
      ),
    );

    expect(result.entities.costBasis).toBe(150);
  });

  it("checks the basis against symbols recovered from the prior turn", async () => {
    const opening = "I bought 100 shares of NVDA at $400.";
    const source = perShare(0, "NVDA at $400");
    const result = await basisFor(
      "what about 2 weeks out?",
      { symbols: [], costBasis: 400, costBasisSource: source },
      [{ role: "user", text: opening }],
      { rememberedCostBases: [latestBasis("NVDA", 400, [opening], source)] },
    );

    expect(result.entities.symbols).toEqual(["NVDA"]);
    expect(result.entities.costBasis).toBe(400);
  });

  it("drops a router basis that fails the check rather than falling back to the extractor", async () => {
    // The extractor alone would read 51 here; once the router returns a basis,
    // its citation decides, so a misread is disclosed as missing.
    const misread = await basisFor("Sell a covered call on DRAM; cost basis is $51.", {
      symbols: ["DRAM"],
      costBasis: 510,
      costBasisSource: perShare(0, "cost basis is $51"),
    });
    const silent = await basisFor("Sell a covered call on DRAM; cost basis is $51.", {
      symbols: ["DRAM"],
    });

    expect(misread.entities.costBasis).toBeUndefined();
    expect(silent.entities.costBasis).toBe(51);
  });

  it("drops a router basis that is not a positive amount", async () => {
    const result = await basisFor("I bought AAPL at $0. Covered call ideas?", {
      symbols: ["AAPL"],
      costBasis: 0,
      costBasisSource: perShare(0, "I bought AAPL at $0"),
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("validateRouterOutput costBasisSource parsing (#248)", () => {
  function parse(costBasisSource: unknown) {
    return validateRouterOutput(
      JSON.stringify({
        routeKind: "agent_task",
        entities: { symbols: ["AAPL"], costBasis: 150, costBasisSource },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "test",
      }),
    ).entities.costBasisSource;
  }

  it("parses a well-formed source of each kind", () => {
    expect(parse({ turn: 0, span: "at $150", kind: "per_share" })).toEqual({
      turn: 0,
      span: "at $150",
      kind: "per_share",
    });
    expect(
      parse({ turn: 1, span: "$15,000 for 100 shares", kind: "total", quantity: 100 }),
    ).toEqual({ turn: 1, span: "$15,000 for 100 shares", kind: "total", quantity: 100 });
    expect(parse({ turn: 0, span: "x", kind: "lots", lots: [{ quantity: 1, price: 2 }] })).toEqual({
      turn: 0,
      span: "x",
      kind: "lots",
      lots: [{ quantity: 1, price: 2 }],
    });
  });

  it("omits a malformed source instead of failing the route", () => {
    expect(parse({ turn: -1, span: "at $150", kind: "per_share" })).toBeUndefined();
    expect(parse({ turn: 0.5, span: "at $150", kind: "per_share" })).toBeUndefined();
    expect(parse({ turn: 0, span: 150, kind: "per_share" })).toBeUndefined();
    expect(parse({ turn: 0, span: "at $150", kind: "guess" })).toBeUndefined();
    expect(parse({ turn: 0, span: "$15,000", kind: "total" })).toBeUndefined();
    expect(parse({ turn: 0, span: "x", kind: "lots", lots: [] })).toBeUndefined();
    expect(
      parse({ turn: 0, span: "x", kind: "lots", lots: [{ quantity: 1, price: "2" }] }),
    ).toBeUndefined();
    expect(parse({ turn: 0, span: "x", kind: "lots", lots: [null] })).toBeUndefined();
    expect(parse([{ turn: 0, span: "at $150", kind: "per_share" }])).toBeUndefined();
    expect(parse("at $150")).toBeUndefined();
  });
});

describe("cost basis source spans: a saved basis never overrides the user (#248 fix round)", () => {
  const saved = { portfolioPositions: [{ symbol: "AAPL", quantity: 100, costBasis: 100 }] };
  const text = "My AAPL cost basis is now $150. Should I sell covered calls on my AAPL shares?";
  const coveredCall = (entities: Record<string, unknown>) =>
    route({ ...BASE_INPUT, ...saved, text }, outputFor(entities, "options_screener"));

  it("drops a router basis equal to the saved one when the user states another amount", async () => {
    const noSource = await coveredCall({ symbols: ["AAPL"], heldSymbol: "AAPL", costBasis: 100 });
    const citesNewer = await coveredCall({
      symbols: ["AAPL"],
      heldSymbol: "AAPL",
      costBasis: 100,
      costBasisSource: { turn: 0, span: "My AAPL cost basis is now $150", kind: "per_share" },
    });

    expect(noSource.entities.costBasis).toBeUndefined();
    expect(citesNewer.entities.costBasis).toBeUndefined();
  });

  it("does not substitute the saved basis for a router basis dropped as ungrounded", async () => {
    const noSource = await coveredCall({ symbols: ["AAPL"], heldSymbol: "AAPL", costBasis: 150 });
    const paraphrased = await coveredCall({
      symbols: ["AAPL"],
      heldSymbol: "AAPL",
      costBasis: 150,
      costBasisSource: { turn: 0, span: "basis of $150", kind: "per_share" },
    });

    expect(noSource.entities.costBasis).toBeUndefined();
    expect(paraphrased.entities.costBasis).toBeUndefined();
  });

  it("does not fill the saved basis when the user states another amount and the router gives none", async () => {
    const result = await coveredCall({ symbols: ["AAPL"], heldSymbol: "AAPL" });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps the basis the user states over the saved one", async () => {
    const result = await coveredCall({
      symbols: ["AAPL"],
      heldSymbol: "AAPL",
      costBasis: 150,
      costBasisSource: { turn: 0, span: "My AAPL cost basis is now $150", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBe(150);
    expect(result.entities.costBasisFrom).toBeUndefined();
  });

  it("marks a saved basis used when the user stated nothing as saved", async () => {
    const result = await route(
      { ...BASE_INPUT, ...saved, text: "Should I sell covered calls on my AAPL shares?" },
      outputFor({ symbols: ["AAPL"], heldSymbol: "AAPL" }, "options_screener"),
    );

    expect(result.entities.costBasis).toBe(100);
    expect(result.entities.costBasisFrom).toBe("saved_position");
  });
});

describe("cost basis source spans: the cited number's own kind (#248 fix round)", () => {
  const perShare = (span: string) => ({ turn: 0, span, kind: "per_share" });

  it("never grounds a per-share basis in a share count", async () => {
    const text = "I bought 150 AAPL shares at $100. Covered call ideas?";
    const count = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: perShare("I bought 150 AAPL shares at $100"),
    });
    const shares = await basisFor("I own 150 shares of AAPL at $100. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: perShare("I own 150 shares of AAPL at $100"),
    });
    const price = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 100,
      costBasisSource: perShare("I bought 150 AAPL shares at $100"),
    });

    expect(count.entities.costBasis).toBeUndefined();
    expect(shares.entities.costBasis).toBeUndefined();
    expect(price.entities.costBasis).toBe(100);
  });

  it("never grounds a per-share basis in a year, a date fragment or a percentage", async () => {
    const year = await basisFor("I bought AAPL in 2020 at $100. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 2020,
      costBasisSource: perShare("I bought AAPL in 2020 at $100"),
    });
    const date = await basisFor("I bought AAPL on 1/15 at $100. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 15,
      costBasisSource: perShare("I bought AAPL on 1/15 at $100"),
    });
    const isoDate = await basisFor("I bought AAPL on 2025-01-15 at $100. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 15,
      costBasisSource: perShare("I bought AAPL on 2025-01-15 at $100"),
    });
    const percent = await basisFor("I bought AAPL at $100 and it is up 12%. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 12,
      costBasisSource: perShare("I bought AAPL at $100 and it is up 12%"),
    });
    const price = await basisFor("I bought AAPL in 2020 at $100. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 100,
      costBasisSource: perShare("I bought AAPL in 2020 at $100"),
    });

    expect(year.entities.costBasis).toBeUndefined();
    expect(date.entities.costBasis).toBeUndefined();
    expect(isoDate.entities.costBasis).toBeUndefined();
    expect(percent.entities.costBasis).toBeUndefined();
    expect(price.entities.costBasis).toBe(100);
  });

  it("reads a year with a currency marker as an amount", async () => {
    const result = await basisFor("I bought AAPL at $2020 a share. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 2020,
      costBasisSource: perShare("I bought AAPL at $2020 a share"),
    });

    expect(result.entities.costBasis).toBe(2020);
  });
});

describe("cost basis source spans: amount ownership by position (#248 fix round)", () => {
  const text = "I paid $150 for AAPL plus $300 for MSFT. Covered calls on AAPL?";

  it("drops another holding's amount reached through a trimmed span", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 300,
      costBasisSource: { turn: 0, span: "AAPL plus $300", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("keeps the target's own amount in a turn naming two holdings", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "I paid $150 for AAPL", kind: "per_share" },
    });
    const wholeSentence = await basisFor(
      "I own MSFT at $300 and AAPL at $150. Covered calls on AAPL?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: {
          turn: 0,
          span: "I own MSFT at $300 and AAPL at $150",
          kind: "per_share",
        },
      },
    );

    expect(result.entities.costBasis).toBe(150);
    expect(wholeSentence.entities.costBasis).toBe(150);
  });

  it("drops an amount equally near two holdings", async () => {
    const result = await basisFor("AAPL $150 MSFT. Covered calls on AAPL?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "$150", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: share count beside the span (#248 fix round)", () => {
  it("takes a total's share count from the cited turn when that turn is about the holding alone", async () => {
    const result = await basisFor(
      "I own 100 AAPL shares and my cost basis is $2,500 in total. Covered calls?",
      {
        symbols: ["AAPL"],
        costBasis: 25,
        costBasisSource: { turn: 0, span: "$2,500", kind: "total", quantity: 100 },
      },
    );

    expect(result.entities.costBasis).toBe(25);
  });

  it("takes lot share counts from the cited turn too", async () => {
    const result = await basisFor("I bought 100 AAPL at $140 and 50 at $170. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: {
        turn: 0,
        span: "at $140 and 50 at $170",
        kind: "lots",
        lots: [
          { quantity: 100, price: 140 },
          { quantity: 50, price: 170 },
        ],
      },
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("still drops a share count outside the span in a turn naming two holdings", async () => {
    const result = await basisFor(
      "I own 100 AAPL shares and MSFT; I paid $2,500 for the AAPL. Covered calls on AAPL?",
      {
        symbols: ["AAPL"],
        costBasis: 25,
        costBasisSource: { turn: 0, span: "$2,500 for the AAPL", kind: "total", quantity: 100 },
      },
    );

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("still drops a share count no user turn states", async () => {
    const result = await basisFor("My AAPL cost basis is $2,500 in total. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 25,
      costBasisSource: { turn: 0, span: "$2,500", kind: "total", quantity: 100 },
    });

    expect(result.entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: case-insensitive matching (#248 fix round)", () => {
  it("matches a span whose letter case differs from the user's words", async () => {
    const result = await basisFor("i bought aapl at $150. covered calls on AAPL?", {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: { turn: 0, span: "I bought AAPL at $150", kind: "per_share" },
    });

    expect(result.entities.costBasis).toBe(150);
  });
});

describe("cost basis source spans: post-processing without router context (#248 fix round)", () => {
  it("checks the cited span against the current turn alone", () => {
    const text = "I bought AAPL at $150. Covered calls?";
    const output = (costBasis: number) =>
      validateRouterOutput(
        JSON.stringify({
          routeKind: "agent_task",
          entities: {
            symbols: ["AAPL"],
            costBasis,
            costBasisSource: { turn: 0, span: "AAPL at $150", kind: "per_share" },
          },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "test",
        }),
      );

    expect(postProcessRouterOutput(text, output(150)).entities.costBasis).toBe(150);
    expect(postProcessRouterOutput(text, output(160)).entities.costBasis).toBeUndefined();
  });
});

describe("cost basis source spans: a turn with several amounts (#248 Codex)", () => {
  const text = "I own AAPL; my cost basis is $100, but actually $150; covered calls?";
  const perShare = (span: string) => ({ turn: 0, span, kind: "per_share" });

  it("keeps whichever amount the router cites: which one is the basis is its reading", async () => {
    const stale = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 100,
      costBasisSource: perShare("my cost basis is $100"),
    });
    const spanWithCorrection = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 100,
      costBasisSource: perShare("my cost basis is $100, but actually $150"),
    });

    expect(stale.entities.costBasis).toBe(100);
    expect(spanWithCorrection.entities.costBasis).toBe(100);
  });

  it("keeps the last amount the turn states", async () => {
    const result = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 150,
      costBasisSource: perShare("actually $150"),
    });

    expect(result.entities.costBasis).toBe(150);
  });

  it("keeps a basis followed by a quote of the same holding", async () => {
    const result = await basisFor("I bought AAPL at $100, now trading at $190. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 100,
      costBasisSource: perShare("I bought AAPL at $100"),
    });

    expect(result.entities.costBasis).toBe(100);
  });

  it("keeps a basis followed by another holding's amount", async () => {
    const result = await basisFor(
      "I paid $150 for AAPL plus $300 for MSFT. Covered calls on AAPL?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: perShare("I paid $150 for AAPL"),
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });
});

describe("cost basis source spans: each lot pairs its own count and price (#248 Codex)", () => {
  const lots = (span: string, pairs: Array<[number, number]>) => ({
    turn: 0,
    span,
    kind: "lots",
    lots: pairs.map(([quantity, price]) => ({ quantity, price })),
  });

  it("drops lots whose counts and prices are swapped between purchases", async () => {
    const text = "I bought 100 AAPL shares at $100 and 200 AAPL shares at $200. Covered calls?";
    const span = "I bought 100 AAPL shares at $100 and 200 AAPL shares at $200";
    const swapped = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 133.33,
      costBasisSource: lots(span, [
        [200, 100],
        [100, 200],
      ]),
    });
    const paired = await basisFor(text, {
      symbols: ["AAPL"],
      costBasis: 166.67,
      costBasisSource: lots(span, [
        [100, 100],
        [200, 200],
      ]),
    });

    expect(swapped.entities.costBasis).toBeUndefined();
    expect(paired.entities.costBasis).toBe(166.67);
  });

  it("drops lot prices moved onto the other purchase's count", async () => {
    const result = await basisFor("I bought 100 AAPL at $140 and 50 at $170. Covered calls?", {
      symbols: ["AAPL"],
      costBasis: 160,
      costBasisSource: lots("I bought 100 AAPL at $140 and 50 at $170", [
        [100, 170],
        [50, 140],
      ]),
    });

    expect(result.entities.costBasis).toBeUndefined();
  });

  it("pairs a price written before its count", async () => {
    const result = await basisFor(
      "I paid $140 for 100 AAPL shares and $170 for 50 more. Covered calls?",
      {
        symbols: ["AAPL"],
        costBasis: 150,
        costBasisSource: lots("I paid $140 for 100 AAPL shares and $170 for 50 more", [
          [100, 140],
          [50, 170],
        ]),
      },
    );

    expect(result.entities.costBasis).toBe(150);
  });
});

describe("cost basis source spans: scope comes from user turns only (#248)", () => {
  const priorTurns: Turns = [
    {
      role: "user",
      text: "I own 100 AMD shares with a cost basis of $160 a share. What covered call should I sell?",
    },
    {
      role: "assistant",
      text: "Top AMD calls: prefer ATM to slightly OTM, 35 DTE, IV 73%. Compare NVDA if you like.",
    },
  ];

  it("keeps a bare correction after an answer that names other tickers", async () => {
    const result = await basisFor(
      "Actually, my cost basis is $140 a share.",
      {
        symbols: ["AMD"],
        costBasis: 140,
        costBasisSource: { turn: 2, span: "$140 a share", kind: "per_share" },
      },
      priorTurns,
    );

    expect(result.entities.costBasis).toBe(140);
  });

  it("keeps a correction that names the old amount after the new one", async () => {
    const result = await basisFor(
      "Actually, my cost basis is $140 a share, not $160.",
      {
        symbols: ["AMD"],
        costBasis: 140,
        costBasisSource: { turn: 2, span: "$140 a share", kind: "per_share" },
      },
      priorTurns,
    );

    expect(result.entities.costBasis).toBe(140);
  });
});
