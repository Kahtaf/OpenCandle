import type { CostBasisSource, ExtractedEntities, SlotSource, WorkflowType } from "./types.js";

export type RouterRouteKind = "workflow_dispatch" | "agent_task" | "clarification" | "pass_through";

export type ToolBundleName =
  | "core_market"
  | "options"
  | "macro"
  | "sentiment"
  | "sec"
  | "clarification";

export type RouterConfidence = "high" | "medium" | "low";

export interface RouterSlot {
  value: unknown;
  source: SlotSource;
  confidence: RouterConfidence;
}

export interface RouterPreferenceUpdate {
  key: string;
  value: string;
  confidence: RouterConfidence;
  source: "inferred";
}

export interface RouterDiagnostic {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Structured output from the LLM router. Mirrors existing types
 * (`ClassificationResult`, `ExtractedEntities`, `SlotSource`) so downstream
 * consumers can branch without a new vocabulary.
 *
 * `workflow` is only meaningful when `routeKind === "workflow_dispatch"`. For
 * every other route kind, `workflow_type` at the storage layer is the sentinel
 * `"fallback"`.
 */
export interface RouterOutput {
  routeKind: RouterRouteKind;
  workflow?: Exclude<WorkflowType, "unclassified">;
  entities: ExtractedEntities;
  slots: Record<string, RouterSlot>;
  preference_updates: RouterPreferenceUpdate[];
  missing_required: string[];
  tool_bundles: ToolBundleName[];
  diagnostics: RouterDiagnostic[];
  reasoning: string;
}

/**
 * A cost basis the router kept on an earlier turn of this session, with the
 * session's user turns so it is checked again before it carries into a turn
 * that states none.
 */
export interface RememberedCostBasis {
  symbol: string;
  costBasis: number;
  /** Where the user stated it; `turn` indexes `userTurns`. */
  source: CostBasisSource;
  /** The user's words of every prior turn in the session, oldest first. */
  userTurns: string[];
}

/** Context passed into the router on each turn. */
export interface RouterInputContext {
  /** Raw user text from `pi.on("input")`. */
  text: string;
  /** Last 5 user/assistant turns (most recent last). */
  priorTurns: Array<{ role: "user" | "assistant"; text: string }>;
  /** Current investor_profile snapshot retrieved from preferences storage. */
  profileSnapshot: Record<string, unknown>;
  /** Canonical saved portfolio lots from MarketStateService. */
  portfolioPositions?: Array<{
    symbol: string;
    quantity: number;
    costBasis?: number;
    currency?: string;
  }>;
  /**
   * Per holding, the latest cost basis the router kept in this session from
   * the user's words, re-derived from the session branch each turn.
   */
  rememberedCostBases?: RememberedCostBasis[];
  /** Last 3 workflow_runs, compact summaries (most recent last). */
  recentWorkflowRuns: Array<{
    workflowType: string;
    turnType: string;
    resolvedSlots?: Record<string, unknown>;
    createdAt: string;
  }>;
}

/**
 * Abstract LLM client used by the router. Injected by callers so unit tests
 * can supply a deterministic mock. The real implementation (see
 * `src/routing/router-llm-client.ts`) wraps pi-ai's `completeSimple`.
 */
export interface RouterLlmClient {
  /**
   * Run a single prompt → text completion. Router parses the returned text
   * as JSON; the client is not responsible for structured-output parsing.
   *
   * `signal` carries the run's cancellation. Real clients must forward it to
   * the underlying HTTP request so a stopped run closes the connection; callers
   * that omit it keep the previous behavior.
   */
  complete(prompt: string, signal?: AbortSignal): Promise<string>;
}
