import type { PlanningEnvelope } from "../../src/routing/planning.js";
import { route } from "../../src/routing/router.js";
import type { RouterInputContext, RouterLlmClient } from "../../src/routing/router-types.js";
import type { ResolvedTurnContext } from "../../src/routing/turn-context.js";
import type {
  CompareAssetsSlots,
  OptionsScreenerSlots,
  PortfolioSlots,
  SlotResolution,
} from "../../src/routing/types.js";

type Sources<T> = SlotResolution<T>["sources"];

function resolution<T>(resolved: T, sources: Sources<T>): SlotResolution<T> {
  const defaultsUsed = Object.keys(sources).filter((key) => sources[key as keyof T] === "default");
  return { resolved, sources, defaultsUsed, missingRequired: [] };
}

export function portfolioResolution(
  overrides: Partial<PortfolioSlots> = {},
  sources: Sources<PortfolioSlots> = {},
): SlotResolution<PortfolioSlots> {
  return resolution(
    {
      budget: 10_000,
      riskProfile: "balanced",
      timeHorizon: "1y_plus",
      assetScope: "diversified_etf_building_blocks",
      positionCount: 6,
      maxSinglePositionPct: 20,
      ...overrides,
    },
    {
      budget: "user",
      riskProfile: "default",
      timeHorizon: "default",
      assetScope: "default",
      positionCount: "default",
      maxSinglePositionPct: "default",
      ...sources,
    },
  );
}

export function optionsResolution(
  overrides: Partial<OptionsScreenerSlots> = {},
  sources: Sources<OptionsScreenerSlots> = {},
): SlotResolution<OptionsScreenerSlots> {
  return resolution(
    {
      symbol: "MSFT",
      direction: "bullish",
      dteTarget: "25_to_45_days",
      objective: "balanced_leverage_and_probability",
      moneynessPreference: "atm_to_slightly_otm",
      liquidityMinimum: "high_open_interest_and_tight_spread",
      ...overrides,
    },
    {
      symbol: "user",
      direction: "user",
      dteTarget: "default",
      objective: "default",
      moneynessPreference: "default",
      liquidityMinimum: "default",
      ...sources,
    },
  );
}

export function compareResolution(
  resolved: CompareAssetsSlots,
  sources: Sources<CompareAssetsSlots> = {},
): SlotResolution<CompareAssetsSlots> {
  return resolution(resolved, { symbols: "user", ...sources });
}

/** A "decision" plan whose policy, evidence plan and contract are named after the task family. */
export function planningEnvelope(
  taskFamily: PlanningEnvelope["taskFamily"],
  overrides: Partial<PlanningEnvelope> = {},
): PlanningEnvelope {
  return {
    version: "planning-v1",
    taskFamily,
    commitmentMode: "decision",
    policyCardId: taskFamily,
    evidencePlanId: `placeholder_${taskFamily}`,
    answerContractId: taskFamily,
    structuredCheckIds: [],
    capabilityGapIds: [],
    behaviorMode: "replacement_active",
    workspacePlaceholderIds: [],
    artifactPlaceholderIds: [],
    diagnostics: [],
    ...overrides,
  } as PlanningEnvelope;
}

/** The context of a resolved general finance turn about `symbols`. */
export function turnContext(
  symbols: string[],
  overrides: Partial<ResolvedTurnContext> = {},
): ResolvedTurnContext {
  const { routeKind = "agent_task", workflow = "general_finance_qa" } = overrides;
  return {
    priorTurns: [],
    routeKind,
    workflow,
    entities: { symbols },
    slots: {},
    missingRequired: [],
    toolBundles: [],
    activeToolNames: [],
    memoryQueryPlan: {
      routeKind,
      workflow,
      categories: ["investor_profile", "workflow_history"],
      symbols,
      slotKeys: [],
    },
    memoryProvenance: [],
    promptPlaybook: routeKind,
    diagnostics: [],
    ...overrides,
  } as ResolvedTurnContext;
}

/** A router model that answers with `reply` on top of an otherwise empty agent-task reply. */
export function routerReply(reply: Record<string, unknown>): RouterLlmClient {
  const text = JSON.stringify({
    routeKind: "agent_task",
    slots: {},
    preference_updates: [],
    missing_required: [],
    reasoning: "test",
    ...reply,
  });
  return { complete: async () => text };
}

/** Routes `text` in a session without history, with the router model answering `reply`. */
export function routeText(
  text: string,
  reply: Record<string, unknown>,
  context: Partial<RouterInputContext> = {},
) {
  return route(
    { text, priorTurns: [], profileSnapshot: {}, recentWorkflowRuns: [], ...context },
    routerReply(reply),
  );
}
