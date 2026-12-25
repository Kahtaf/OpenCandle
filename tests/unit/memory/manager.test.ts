import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryManager } from "../../../src/memory/manager.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import type { MemoryEntry } from "../../../src/memory/types.js";
import { isStale } from "../../../src/memory/types.js";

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
