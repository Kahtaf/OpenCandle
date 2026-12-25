/**
 * End-to-end integration test for the orchestration layer.
 *
 * Tests the full pipeline: user input → extract entities → resolve slots →
 * build prompt → apply persisted preferences. Route classification itself belongs to the LLM router and is
 * covered by `tests/unit/routing/router.test.ts` and the router fixtures.
 *
 * Session lifecycle, chat history, and tool-call tracking are handled
 * by Pi's native session persistence — not tested here.
 *
 * Does NOT require a live LLM — exercises all orchestration logic in isolation.
 */

import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initDatabase } from "../../src/memory/sqlite.js";
import { MemoryStorage } from "../../src/memory/storage.js";
import { extractEntities } from "../../src/routing/entity-extractor.js";
import {
  resolveOptionsScreenerSlots,
  resolvePortfolioSlots,
} from "../../src/routing/slot-resolver.js";
import { buildOptionsScreenerWorkflowDefinition } from "../../src/workflows/options-screener.js";
import { buildPortfolioWorkflowDefinition } from "../../src/workflows/portfolio-builder.js";

function workflowPrompts(definition: { steps: { prompt: string }[] }): {
  initialPrompt: string;
  followUps: string[];
} {
  return {
    initialPrompt: definition.steps[0]?.prompt ?? "",
    followUps: definition.steps.slice(1).map((step) => step.prompt),
  };
}

describe("E2E integration: full orchestration pipeline", () => {
  let db: Database.Database;
  let storage: MemoryStorage;

  beforeEach(() => {
    db = initDatabase(":memory:");
    storage = new MemoryStorage(db);
  });

  afterEach(() => {
    db.close();
  });

  // -----------------------------------------------------------------------
  // Scenario 1: "If I had $10k to invest today, what should I invest in?"
  // This was a hard failure before (generic refusal, zero tools).
  // -----------------------------------------------------------------------
  describe("Scenario 1: portfolio builder from ambiguous prompt", () => {
    const INPUT = "If I had $10k to invest today, what should I invest in?";

    it("resolves slots with defaults and produces a structured prompt", () => {
      const entities = extractEntities(INPUT);
      const resolution = resolvePortfolioSlots(entities);

      expect(resolution.resolved.budget).toBe(10_000);
      expect(resolution.resolved.riskProfile).toBe("balanced");
      expect(resolution.sources.budget).toBe("user");
      expect(resolution.sources.riskProfile).toBe("default");
      expect(resolution.defaultsUsed).toContain("riskProfile");

      const plan = workflowPrompts(buildPortfolioWorkflowDefinition(resolution));
      expect(plan.initialPrompt).toContain("$10,000");
      expect(plan.initialPrompt).toContain("balanced [DEFAULT]");
      expect(plan.initialPrompt).toContain("get_stock_quote");
      expect(plan.followUps.length).toBeGreaterThanOrEqual(1);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 2: "Give me the best MSFT call options that are a month out"
  // This was a hard failure before (asked for exact expiration, no tools).
  // -----------------------------------------------------------------------
  describe("Scenario 2: options screener from natural prompt", () => {
    const INPUT = "Give me the best MSFT call options that are a month out";

    it("resolves slots with defaults and produces a structured prompt", () => {
      const entities = extractEntities(INPUT);
      const resolution = resolveOptionsScreenerSlots(entities);

      expect(resolution.resolved.symbol).toBe("MSFT");
      expect(resolution.resolved.direction).toBe("bullish");
      expect(resolution.resolved.dteTarget).toBe("25_to_45_days");
      expect(resolution.sources.dteTarget).toBe("user"); // mapped from dteHint

      const plan = workflowPrompts(buildOptionsScreenerWorkflowDefinition(resolution, INPUT));
      expect(plan.initialPrompt).toContain("MSFT");
      expect(plan.initialPrompt).toContain("get_option_chain");
      expect(plan.followUps.length).toBeGreaterThanOrEqual(1);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 3: "Show me safer NVDA call options next month under $500 premium"
  // Tests max premium extraction and risk profile.
  // -----------------------------------------------------------------------
  describe("Scenario 3: options with premium cap", () => {
    const INPUT = "Show me safer NVDA call options next month under $500 premium";

    it("passes maxPremium through to resolved slots", () => {
      const entities = extractEntities(INPUT);
      const resolution = resolveOptionsScreenerSlots(entities);
      expect(resolution.resolved.maxPremium).toBe(500);
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 6: Persisted preference used in the next workflow.
  // -----------------------------------------------------------------------
  describe("Scenario 6: preference lifecycle", () => {
    it("persisted preferences override defaults in slot resolution", () => {
      // Persist a preference
      storage.upsertPreference({
        namespace: "global",
        key: "risk_profile",
        valueJson: JSON.stringify("conservative"),
      });

      // Simulate next turn: classify, get preferences, resolve
      const entities = extractEntities("invest $5k");

      const preferences = storage.getWorkflowPreferences("global");
      const resolution = resolvePortfolioSlots(entities, preferences);

      expect(resolution.resolved.riskProfile).toBe("conservative");
      expect(resolution.sources.riskProfile).toBe("preference");
      expect(resolution.defaultsUsed).not.toContain("riskProfile");
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 9: DTE hint to target mapping
  // -----------------------------------------------------------------------
  describe("Scenario 9: DTE hint resolution", () => {
    it.each([
      ["weekly AAPL puts", "7_to_14_days", "user"],
      ["LEAPS on MSFT", "180_plus_days", "user"],
      ["AAPL calls", "25_to_45_days", "default"],
    ])("'%s' → %s DTE (%s)", (input, dteTarget, source) => {
      const resolution = resolveOptionsScreenerSlots(extractEntities(input));
      expect(resolution.resolved.dteTarget).toBe(dteTarget);
      expect(resolution.sources.dteTarget).toBe(source);
    });

    it("covered call prompt carries strategy and cost basis into the options workflow", () => {
      const request =
        "Sell a covered call on MSFT. Cost basis 123.45. Best return for something 1 or 2 weeks out?";
      const resolution = resolveOptionsScreenerSlots(extractEntities(request));
      const plan = workflowPrompts(buildOptionsScreenerWorkflowDefinition(resolution, request));

      expect(resolution.resolved.optionStrategy).toBe("covered_call");
      expect(resolution.resolved.costBasis).toBe(123.45);
      expect(plan.initialPrompt).toContain("Option strategy: covered_call");
      expect(plan.initialPrompt).toContain("Cost basis: $123.45");
      expect(plan.initialPrompt.toLowerCase()).toContain("premium received");
      expect(plan.followUps[0].toLowerCase()).toContain("return-if-assigned");
    });
  });

  // -----------------------------------------------------------------------
  // Scenario 11: Date grounding uses local timezone
  // -----------------------------------------------------------------------
  describe("Scenario 11: local timezone date grounding", () => {
    let originalTz: string | undefined;

    beforeEach(() => {
      originalTz = process.env.TZ;
      process.env.TZ = "America/Los_Angeles";
      // 18:00 on March 9 in Los Angeles, already March 10 in UTC.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T01:00:00Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    it("portfolio prompt date matches local date, not UTC", () => {
      const resolution = resolvePortfolioSlots(extractEntities("invest $10k"));
      const plan = workflowPrompts(buildPortfolioWorkflowDefinition(resolution));

      expect(plan.initialPrompt).toContain("Current date: 2026-03-09");
    });

    it("options prompt expiration window uses local dates", () => {
      const request = "MSFT calls a month out";
      const resolution = resolveOptionsScreenerSlots(extractEntities(request));
      const plan = workflowPrompts(buildOptionsScreenerWorkflowDefinition(resolution, request));

      expect(plan.initialPrompt).toContain("Target expiration window: 2026-04-03 to 2026-04-23");
    });
  });
});
