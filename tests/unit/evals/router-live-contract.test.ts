import { describe, expect, it } from "vitest";
import type { RouterOutput } from "../../../src/routing/router-types.js";
import { stripNonContract } from "../../evals/router-live-contract.js";
import simpleQuoteFixture from "../../fixtures/router/007-fallback-data-fetch.json";

function output(overrides: Partial<RouterOutput>): RouterOutput {
  return {
    routeKind: "workflow_dispatch",
    workflow: "compare_assets",
    entities: { symbols: [] },
    slots: {},
    preference_updates: [],
    missing_required: [],
    tool_bundles: [],
    diagnostics: [],
    reasoning: "test",
    ...overrides,
  };
}

describe("router-live contract normalization", () => {
  it("accepts a simple main-agent request with its ticker in entities and no duplicate slot", () => {
    const expected = simpleQuoteFixture.expectedRouterOutput as RouterOutput;
    const contract = {
      slotKeys: Object.keys(expected.slots),
      toolBundles: expected.tool_bundles,
    };
    const actual = output({
      routeKind: "agent_task",
      entities: { symbols: ["AAPL"] },
      tool_bundles: ["core_market"],
    });
    expect(stripNonContract(actual, contract)).toEqual(stripNonContract(expected, contract));
  });

  it.each([
    { entities: { symbols: [] } },
    { entities: { symbols: ["MSFT"] } },
    { routeKind: "pass_through" as const },
    { tool_bundles: [] },
  ])("keeps ticker, route, and required tools contractual for simple requests: %j", (override) => {
    const expected = simpleQuoteFixture.expectedRouterOutput as RouterOutput;
    const contract = {
      slotKeys: Object.keys(expected.slots),
      toolBundles: expected.tool_bundles,
    };
    const actual = output({
      routeKind: "agent_task",
      entities: { symbols: ["AAPL"] },
      tool_bundles: ["core_market"],
      ...override,
    });
    expect(stripNonContract(actual, contract)).not.toEqual(stripNonContract(expected, contract));
  });

  it("does not deduplicate distinct Alphabet share classes", () => {
    const normalized = stripNonContract(
      output({
        entities: { symbols: ["MSFT", "GOOG", "GOOGL"] },
        slots: {
          symbols: {
            value: ["MSFT", "GOOG", "GOOGL"],
            source: "user",
            confidence: "high",
          },
        },
      }),
    );

    expect(normalized).toMatchObject({
      entities: { symbols: ["MSFT", "GOOG", "GOOGL"] },
      slots: { symbols: ["MSFT", "GOOG", "GOOGL"] },
    });
  });

  it("uses the canonical DTE slot instead of duplicate options horizon prose and slots", () => {
    const normalized = stripNonContract(
      output({
        workflow: "options_screener",
        entities: { symbols: ["AMD"], timeHorizon: "1-2 weeks" },
        slots: {
          time_horizon: { value: "1-2 weeks", source: "user", confidence: "high" },
          dte_target: { value: "7_to_14_days", source: "user", confidence: "high" },
        },
      }),
      { slotKeys: ["time_horizon", "dte_target"], toolBundles: [] },
    ) as { entities: object; slots: object };

    expect(normalized.entities).toEqual({ symbols: ["AMD"] });
    expect(normalized.slots).toEqual({ dte_target: "7_to_14_days" });
  });

  it("ignores volunteered horizon prose and empty catalyst lists", () => {
    const normalized = stripNonContract(
      output({
        routeKind: "agent_task",
        workflow: "general_finance_qa",
        entities: { symbols: ["QQQ", "SPY"], timeHorizon: "long", catalystSymbols: [] },
      }),
      { slotKeys: [], toolBundles: [] },
    );

    expect((normalized as { entities: object }).entities).not.toHaveProperty("timeHorizon");
    expect((normalized as { entities: object }).entities).not.toHaveProperty("catalystSymbols");
  });

  it("keeps every expected tool bundle contractual while ignoring extras", () => {
    const normalized = stripNonContract(
      output({ tool_bundles: ["core_market", "sentiment", "sec", "options"] }),
      { slotKeys: [], toolBundles: ["core_market", "sentiment", "sec"] },
    );

    expect(normalized).toMatchObject({ tool_bundles: ["core_market", "sec", "sentiment"] });
  });
});
