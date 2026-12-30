import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryManager } from "../../../src/memory/manager.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import type { MemoryEntry } from "../../../src/memory/types.js";
import { isStale } from "../../../src/memory/types.js";
import type { RouterOutput, RouterRouteKind } from "../../../src/routing/router-types.js";
import { buildMemoryQueryPlan } from "../../../src/routing/turn-context.js";

describe("MemoryManager", () => {
  let db: Database.Database;
  let storage: MemoryStorage;
  let manager: MemoryManager;

  beforeEach(() => {
    db = initDatabase(":memory:");
    storage = new MemoryStorage(db);
    manager = new MemoryManager(storage);
  });

  afterEach(() => {
    db.close();
  });

  it("retrieves investor profile preferences for portfolio workflow", () => {
    storage.upsertPreference({
      key: "risk_profile",
      valueJson: JSON.stringify("aggressive"),
      source: "explicit",
    });
    storage.upsertPreference({
      key: "time_horizon",
      valueJson: JSON.stringify("5y_plus"),
      source: "explicit",
    });

    const entries = manager.retrieve("portfolio_builder");
    const keys = entries.map((e) => e.key);
    expect(keys).toContain("risk_profile");
    expect(keys).toContain("time_horizon");
  });

  it("suppresses overridden slot preferences", () => {
    storage.upsertPreference({
      key: "risk_profile",
      valueJson: JSON.stringify("conservative"),
      source: "explicit",
    });

    const entries = manager.retrieve("portfolio_builder", ["riskProfile"]);
    const keys = entries.map((e) => e.key);
    expect(keys).not.toContain("risk_profile");
  });

  it("excludes never-trust keys like stock prices", () => {
    storage.upsertPreference({
      key: "stock_price",
      valueJson: JSON.stringify(185.5),
      source: "inferred",
    });
    storage.upsertPreference({
      key: "risk_profile",
      valueJson: JSON.stringify("moderate"),
      source: "explicit",
    });

    const entries = manager.retrieve("portfolio_builder");
    const keys = entries.map((e) => e.key);
    expect(keys).not.toContain("stock_price");
    expect(keys).toContain("risk_profile");
  });

  it("includes workflow history for relevant workflows", () => {
    storage.insertWorkflowRun({
      sessionId: "s1",
      workflowType: "portfolio_builder",
      inputSlotsJson: "{}",
      resolvedSlotsJson: "{}",
      defaultsUsedJson: "[]",
      outputSummary: "Built 5-position portfolio",
    });

    const entries = manager.retrieve("portfolio_builder");
    const historyEntries = entries.filter((e) => e.category === "workflow_history");
    expect(historyEntries).toHaveLength(1);
    expect(historyEntries[0].value).toContain("portfolio_builder");
  });

  it("limits workflow history per type", () => {
    for (let i = 0; i < 10; i++) {
      storage.insertWorkflowRun({
        sessionId: "s1",
        workflowType: "portfolio_builder",
        inputSlotsJson: "{}",
        resolvedSlotsJson: "{}",
        defaultsUsedJson: "[]",
        outputSummary: `Run ${i}`,
      });
    }

    const entries = manager.retrieve("portfolio_builder");
    const historyEntries = entries.filter((e) => e.category === "workflow_history");
    expect(historyEntries).toHaveLength(3);
  });

  it("builds compact context string", () => {
    storage.upsertPreference({
      key: "risk_profile",
      valueJson: JSON.stringify("balanced"),
      source: "explicit",
    });

    const context = manager.buildContext("portfolio_builder");
    expect(context).toContain("User Preferences:");
    expect(context).toContain("risk_profile: balanced");
  });
});

describe("memory loaded per route", () => {
  const PROFILE = ["investor_profile"];
  const PROFILE_AND_HISTORY = ["investor_profile", "workflow_history"];
  const BY_WORKFLOW = {
    portfolio_builder: PROFILE_AND_HISTORY,
    options_screener: PROFILE_AND_HISTORY,
    compare_assets: PROFILE_AND_HISTORY,
    single_asset_analysis: PROFILE,
    watchlist_or_tracking: PROFILE,
    general_finance_qa: PROFILE,
  };
  const BY_ROUTE_KIND: Record<RouterRouteKind, string[]> = {
    workflow_dispatch: PROFILE_AND_HISTORY,
    agent_task: PROFILE_AND_HISTORY,
    clarification: PROFILE_AND_HISTORY,
    pass_through: [],
  };
  const routes = (Object.keys(BY_ROUTE_KIND) as RouterRouteKind[]).flatMap((routeKind) => [
    { routeKind, workflow: undefined, expected: BY_ROUTE_KIND[routeKind] },
    ...Object.entries(BY_WORKFLOW).map(([workflow, expected]) => ({
      routeKind,
      workflow: workflow as RouterOutput["workflow"],
      expected,
    })),
  ]);

  function loadedCategories(key: string): string[] {
    const db = initDatabase(":memory:");
    try {
      const storage = new MemoryStorage(db);
      storage.upsertPreference({
        key: "risk_profile",
        valueJson: '"balanced"',
        source: "explicit",
      });
      storage.insertWorkflowRun({
        sessionId: "s1",
        workflowType: "portfolio_builder",
        inputSlotsJson: "{}",
        resolvedSlotsJson: "{}",
        defaultsUsedJson: "[]",
      });
      return new MemoryManager(storage).retrieve(key).map((entry) => entry.category);
    } finally {
      db.close();
    }
  }

  it.each(routes)(
    "loads $expected for $routeKind / $workflow",
    ({ routeKind, workflow, expected }) => {
      expect(loadedCategories(workflow ?? routeKind)).toEqual(expected);
    },
  );

  it.each([
    ["comprehensive_analysis", PROFILE_AND_HISTORY],
    ["unclassified", PROFILE],
  ])("loads memory for %s, which has no route", (key, expected) => {
    expect(loadedCategories(key)).toEqual(expected);
  });

  it.each(routes)(
    "reports the categories loaded for $routeKind / $workflow",
    ({ routeKind, workflow, expected }) => {
      const plan = buildMemoryQueryPlan({
        routeKind,
        workflow,
        entities: { symbols: [] },
        slots: {},
      } as unknown as RouterOutput);
      // Nothing stores interaction_feedback yet, so a plan that names it loads none.
      expect(plan.categories.filter((category) => category !== "interaction_feedback")).toEqual(
        expected,
      );
    },
  );
});

describe("isStale", () => {
  it.each([
    ["investor_profile", 30, false],
    ["investor_profile", 91, true],
    ["workflow_history", 8, true],
    ["interaction_feedback", 7, false],
  ] as const)("%s at %i days: stale = %s", (category, ageDays, expected) => {
    const now = new Date("2026-04-02T00:00:00Z");
    const entry: MemoryEntry = {
      key: "key",
      value: "value",
      category,
      recordedAt: new Date(now.getTime() - ageDays * 24 * 60 * 60 * 1000).toISOString(),
    };
    expect(isStale(entry, now)).toBe(expected);
  });
});
