import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ModelRuntime,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { isAnalystSplit, parseAnalystOutput, parseDebateOutput } from "../analysts/contracts.js";
import { buildAnalystVoteTallyBlock } from "../analysts/orchestrator.js";
import type { FreshnessStamp } from "../infra/freshness.js";
import { MarketStateService } from "../market-state/service.js";
import {
  formatJsonSummary,
  formatLatestReportSummary,
  formatPortfolioSummary,
  formatWatchlistSummary,
} from "../market-state/summaries.js";
import { MemoryStorage } from "../memory/storage.js";

/**
 * Alias for the session-manager handle extensions receive via
 * `ExtensionContext`. `ReadonlySessionManager` is defined inside pi-coding-
 * agent but is not re-exported from the package's `.` entry, so we derive
 * the shape we need from the public `ExtensionContext` type.
 */
type ReadonlySessionManager = ExtensionContext["sessionManager"];

import type { FilteredMemoryEntry } from "../memory/manager.js";
import { MemoryManager } from "../memory/manager.js";
import { extractPreferences } from "../memory/preference-extractor.js";
import { userOverriddenSlots } from "../memory/preference-suppression.js";
import type { MemoryEntry } from "../memory/types.js";
import { type FallbackContext, PromptContextBuilder } from "../prompts/context-builder.js";
import type { SymbolValidationCache } from "../prompts/symbol-preflight.js";
import { parseCostBasisSource } from "../routing/router.js";
import type { RememberedCostBasis, RouterRouteKind } from "../routing/router-types.js";
import type { ResolvedTurnContext } from "../routing/turn-context.js";
import type { CostBasisCitation } from "../routing/types.js";
import { typedInput } from "./attached-input.js";
import { dcfCurrencyDisclosure, latestDcfOutcomes } from "./dcf-currency-notice.js";
import type { EvidenceRecord } from "./evidence.js";
import { classifyToolOutcome } from "./evidence.js";
import {
  EVIDENCE_GAP_NOTICE_TYPE,
  UNMET_REQUEST_NOTICE_TYPE,
  withEvidenceGaps,
} from "./evidence-gap-notice.js";
import { collectToolNumbers, extractNumericClaims } from "./numeric-claims.js";
import type { PromptOutputNotice, WorkflowDefinition } from "./prompt-step.js";
import {
  captureToolEvidence,
  extractAssistantText,
  promptStepOutput,
  toStepDefinitions,
} from "./prompt-step.js";
import { ProviderTracker } from "./provider-tracker.js";
import { extractQuoteStatusSummary } from "./quote-freshness.js";
import { OPTION_QUOTE_NOTICE_TYPE, quoteNoticeForRun } from "./quote-notice.js";
import type { StateDatabase } from "./state-database.js";
import {
  extractAssetIdentity,
  extractAssetMix,
  extractDcfCurrencyRefusal,
  extractOptionChainSummary,
  extractRiskStats,
  serializeToolValue,
  truncateToolValue,
} from "./tool-evidence-utils.js";
import { checkNumberMatch } from "./validation.js";
import { WorkflowEventLogger } from "./workflow-events.js";
import { WorkflowRunner } from "./workflow-runner.js";
import type { AnalystOutput, StepOutput, WorkflowRun } from "./workflow-types.js";

const PROMPT_SETTLE_POLL_MS = 25;
const IMMEDIATE_IDLE_GRACE_MS = 100;

interface ActiveWorkflowRunRef {
  active: boolean;
  /** The tracker tools of this run record provider failures in, until it is stopped. */
  providerTracker?: ProviderTracker;
  /**
   * Set when a run is terminated by something other than its own steps —
   * today, the session it is bound to being replaced or disposed. A run that
   * carries a reason is reported as failed, never as a silent cancellation.
   */
  interruptedReason?: string;
}

interface ActiveStepCapture {
  evidence: EvidenceRecord[];
  pendingTools: Map<string, { tool: string; args: unknown; startedAt: string }>;
  rawText: string;
}

export interface SessionCoordinatorOptions {
  /**
   * Runtime-owned durable state factory. Browser-hosted and test compositions
   * can intentionally return null while the WASM database is unavailable.
   */
  stateDatabaseFactory?: () => StateDatabase | null;
  setupRunner?: SessionSetupRunner;
  addonToolDescriptionsFactory?: () => ReadonlyArray<{
    name: string;
    description: string;
  }>;
  toolDefaultsFactory?: (
    database: StateDatabase | null,
  ) => ReadonlyMap<string, Record<string, unknown>>;
}

export type SessionSetupRunner = (
  pi: ExtensionAPI,
  ctx: ExtensionContext | ExtensionCommandContext,
  options: { mode: "startup" | "manual" },
  modelRuntime?: ModelRuntime,
) => Promise<"ready" | "shutdown" | "cancelled">;

function parseMaybeJson(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

type QueueContext =
  | ExtensionCommandContext
  | {
      isIdle(): boolean;
      hasPendingMessages?(): boolean;
      ui?: { notify(message: string, level?: string): void };
      sessionManager?: {
        getEntries?(): SessionEntry[];
        getBranch?(): SessionEntry[];
      };
    };

function hasPendingMessages(ctx: QueueContext): boolean {
  return ctx.hasPendingMessages?.() ?? false;
}

function isReadyForNextPrompt(ctx: QueueContext): boolean {
  return ctx.isIdle() && !hasPendingMessages(ctx);
}

function readSessionEntries(ctx: QueueContext): SessionEntry[] {
  const manager = "sessionManager" in ctx ? ctx.sessionManager : undefined;
  const entries = manager?.getEntries?.() ?? manager?.getBranch?.();
  return Array.isArray(entries) ? entries : [];
}

/** The current session branch, for judging chains earlier turns fetched. */
function readSessionBranch(ctx: QueueContext): SessionEntry[] {
  const manager = "sessionManager" in ctx ? ctx.sessionManager : undefined;
  const entries = manager?.getBranch?.() ?? manager?.getEntries?.();
  return Array.isArray(entries) ? [...entries] : [];
}

function canObserveSessionEntries(ctx: QueueContext): boolean {
  const manager = "sessionManager" in ctx ? ctx.sessionManager : undefined;
  return typeof manager?.getEntries === "function" || typeof manager?.getBranch === "function";
}

function messageContentText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const record = part as { type?: unknown; text?: unknown };
      return record.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .join("")
    .trim();
}

/**
 * Outcome of the expected prompt's assistant turns so far.
 *
 * - `success`: the latest terminal assistant message stopped normally.
 * - `aborted`: the prompt was aborted. Pi never auto-retries an abort, so this
 *   is final as soon as it is observed.
 * - `error`: the latest terminal assistant message ended in an error. Pi may
 *   still be auto-retrying it (the session stays busy during the backoff and
 *   retry), so this is only final once the session is idle.
 */
type PromptTerminalOutcome = "success" | "aborted" | "error";

function terminalAssistantOutcomeAfterPrompt(
  ctx: QueueContext,
  entryCount: number,
  expectedPrompt?: string,
): PromptTerminalOutcome | undefined {
  const entries = readSessionEntries(ctx);
  const promptIndex = entries.findIndex((entry, index) => {
    if (index < entryCount || entry.type !== "message") return false;
    const message = entry.message as { role?: unknown; content?: unknown };
    if (message.role !== "user") return false;
    return (
      expectedPrompt === undefined || messageContentText(message.content) === expectedPrompt.trim()
    );
  });
  if (promptIndex < 0) return undefined;

  // Evaluate the latest terminal assistant message for this prompt, not the
  // first: Pi keeps an auto-retried error in the transcript and appends the
  // retry's messages after it.
  let outcome: PromptTerminalOutcome | undefined;
  for (let index = promptIndex + 1; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    const message = entry.message as { role?: unknown; stopReason?: unknown };
    if (message.role === "user") break;
    if (message.role !== "assistant") continue;
    if (message.stopReason === "aborted") return "aborted";
    if (message.stopReason === "stop" || message.stopReason === "length") outcome = "success";
    else if (message.stopReason === "error") outcome = "error";
    else outcome = undefined;
  }
  return outcome;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPromptSettlement(
  ctx: QueueContext,
  isCurrentRun: () => boolean,
  options: {
    entriesBeforePrompt?: number;
    expectedPrompt?: string;
    requireActivity?: boolean;
  } = {},
): Promise<boolean> {
  let sawBusyOrPending = !isReadyForNextPrompt(ctx);
  // Browser-hosted composition exposes getEntries(), while Pi's canonical
  // extension context exposes its read-only getBranch() view. If neither is
  // available, retain the queue-only fallback rather than deadlocking an
  // extension host that cannot provide transcript observation at all.
  const requiresObservableActivity = options.requireActivity && canObserveSessionEntries(ctx);
  const startedAt = Date.now();

  while (isCurrentRun()) {
    const ready = isReadyForNextPrompt(ctx);
    const terminalOutcome =
      options.entriesBeforePrompt !== undefined &&
      !hasPendingMessages(ctx) &&
      terminalAssistantOutcomeAfterPrompt(ctx, options.entriesBeforePrompt, options.expectedPrompt);
    // An error is terminal only once Pi is idle: until then it may be
    // auto-retrying the failed turn, and the retry's answer is what counts.
    if (terminalOutcome === "aborted" || (terminalOutcome === "error" && ready)) {
      throw new Error("workflow_prompt_failed");
    }
    if (!ready) {
      sawBusyOrPending = true;
    }

    if (requiresObservableActivity) {
      // When Pi's transcript is observable, only the expected prompt's own
      // terminal assistant outcome proves it ran. A prior turn's busy-to-idle
      // transition can otherwise settle a queued prompt (for example a repair)
      // that Pi has not dequeued yet, which re-validates stale/empty output and
      // fails the run before that prompt ever executes.
      //
      // The terminal outcome alone is also insufficient: Pi persists the
      // assistant message before the run releases the session (its
      // `_emitAgentSettled` sets the run-inactive flag in `_runAgentPrompt`'s
      // finally, independently of this coordinator). Sending a follow-up prompt
      // without a `deliverAs` mode into that still-busy session is rejected and
      // swallowed, so the repair/next prompt is never dispatched. Require the
      // queue to report idle with no pending messages as well.
      if (terminalOutcome === "success" && ready) {
        return true;
      }
    } else if ((sawBusyOrPending && ready) || terminalOutcome === "success") {
      return true;
    }

    if (
      !requiresObservableActivity &&
      !sawBusyOrPending &&
      ready &&
      Date.now() - startedAt >= IMMEDIATE_IDLE_GRACE_MS
    ) {
      return true;
    }

    await sleep(PROMPT_SETTLE_POLL_MS);
  }

  return false;
}

/**
 * Coordinates session lifecycle, memory, workflow execution,
 * and prompt assembly. The extension delegates to this.
 */
export class SessionCoordinator {
  private db: StateDatabase | null = null;
  private storage: MemoryStorage | null = null;
  private memoryManager: MemoryManager | null = null;
  private eventLogger: WorkflowEventLogger | null = null;
  private runner: WorkflowRunner;
  private providerTracker: ProviderTracker;
  private activeWorkflowRunRef: ActiveWorkflowRunRef | null = null;
  private activeWorkflowPromise: Promise<void> | null = null;
  private activeWorkflowType: string | undefined;
  /** Slots the user set in the request that started the run; later steps carry no route context. */
  private activeWorkflowOverriddenSlots: string[] = [];
  private activeStepCapture: ActiveStepCapture | null = null;
  private workflowEventCaptureInstalled = false;
  /**
   * Set when a workflow step throws after its output validation still failed
   * following the single repair attempt. `finishWorkflowRun` uses it to emit a
   * user-visible terminal notice so an unvalidated draft is never presented as
   * a successful answer.
   */
  private outputValidationFailure: { workflowType: string; stepType: string } | null = null;
  private tickerValidationCache: SymbolValidationCache = new Map();
  private sessionId = "unknown";

  constructor(private readonly options: SessionCoordinatorOptions = {}) {
    // Runner is always available — event logger is optional and added after session init
    this.providerTracker = new ProviderTracker();
    this.runner = new WorkflowRunner({ providerTracker: this.providerTracker });
  }

  getStorage(): MemoryStorage | null {
    return this.storage;
  }

  getRunner(): WorkflowRunner {
    return this.runner;
  }

  getTickerValidationCache(): SymbolValidationCache {
    return this.tickerValidationCache;
  }

  clearTickerValidationCache(): void {
    this.tickerValidationCache.clear();
  }

  /** Initialize session: database, memory, event logger, workflow runner. */
  initSession(sessionId: string): void {
    this.db = this.options.stateDatabaseFactory?.() ?? null;
    this.storage = this.db ? new MemoryStorage(this.db) : null;
    this.memoryManager = this.storage ? new MemoryManager(this.storage) : null;
    this.eventLogger = this.db ? new WorkflowEventLogger(this.db) : null;
    this.providerTracker = new ProviderTracker();
    this.runner = new WorkflowRunner({
      eventLogger: this.eventLogger ?? undefined,
      providerTracker: this.providerTracker,
    });
    this.sessionId = sessionId;
  }

  /** Run setup flow. */
  async runSetup(
    pi: ExtensionAPI,
    ctx: ExtensionContext | ExtensionCommandContext,
    options: { mode: "startup" | "manual" },
    modelRuntime?: ModelRuntime,
  ): Promise<"ready" | "shutdown" | "cancelled"> {
    return this.options.setupRunner?.(pi, ctx, options, modelRuntime) ?? "ready";
  }

  /** Extract and persist user preferences from natural language. */
  extractAndStorePreferences(text: string): void {
    if (!this.storage) return;
    for (const pref of extractPreferences(text)) {
      this.storage.upsertPreference({
        key: pref.key,
        valueJson: JSON.stringify(pref.value),
        confidence: pref.confidence,
        source: "inferred",
      });
    }
  }

  /** Record a workflow run in storage. */
  recordWorkflowRun(
    workflowType: string,
    entities: object,
    resolved: object,
    defaultsUsed: unknown[],
    turnType = "workflow",
  ): void {
    this.storage?.insertWorkflowRun({
      sessionId: this.sessionId,
      workflowType,
      inputSlotsJson: JSON.stringify(entities),
      resolvedSlotsJson: JSON.stringify(resolved),
      defaultsUsedJson: JSON.stringify(defaultsUsed),
      turnType,
    });
  }

  /**
   * Extract the last `max` user/assistant turns from the session branch as
   * `{role, text}` pairs, oldest→newest. Walks `sessionManager.getBranch()`
   * (root→leaf order) and filters per the intent-routing spec:
   *
   * - Keep only `type === "message"` entries whose `message.role` is
   *   `"user"` or `"assistant"`. Compaction, branch_summary, custom, label,
   *   thinking_level_change, model_change, and session_info entries are
   *   skipped. Tool-result messages (`role === "toolResult"`) are skipped.
   * - Extract concatenated text-block content. User `content` may be a
   *   plain string; assistant `content` is always an array of blocks, from
   *   which only `type === "text"` blocks contribute.
   * - Drop entries whose resulting text is empty or whitespace-only
   *   (handles aborted assistant turns and tool-only assistant turns).
   * - User turns are the user's own words: a turn a workflow transform
   *   expanded reads its `opencandle-user-input` original (written before or
   *   right after the expanded message), and a workflow's later step prompts
   *   are skipped. A step prompt is a user message inside an
   *   `opencandle-workflow` run that no input-hook record precedes; the input
   *   hook writes router records or an original-input marker before every
   *   message the user typed. A marker written before its message is dropped
   *   when a stopped run (`opencandle-run-cancelled`) or an answer comes
   *   before any user message.
   * - Consecutive assistant messages collapse to the last, the turn's answer,
   *   so a workflow's step outputs cannot push the user's turn out of the
   *   window.
   * - Slice to the last `max` qualifying entries.
   *
   * Privacy note: conversational text in priorTurns is NOT filtered by
   * `NEVER_TRUST_FROM_MEMORY` (which governs structured memory keys). A
   * future `/forget` command is the designated scrubbing primitive — see
   * `openspec/changes/router-context-and-observability/` for the follow-up.
   */
  buildPriorTurns(
    sessionManager: ReadonlySessionManager,
    max = 5,
  ): Array<{ role: "user" | "assistant"; text: string }> {
    return conversationTurns(sessionManager).slice(-max);
  }

  /**
   * Per holding, the latest cost basis the router kept in this session from
   * the user's words (#248). Re-derived from the session branch's
   * `opencandle-router` records on every turn, so a reload of the session
   * finds the same bases and another session finds none. A basis whose cited
   * words are no longer a user turn on the branch is forgotten; the session's
   * user turns come along so the router can check the basis again before
   * carrying it.
   */
  buildRememberedCostBases(sessionManager: ReadonlySessionManager): RememberedCostBasis[] {
    // The typed words, the same representation the router cites.
    const userTexts = conversationTurns(sessionManager)
      .filter(({ role }) => role === "user")
      .map(({ text }) => typedInput(text));
    const latest = new Map<string, { costBasis: number; citation: CostBasisCitation }>();
    for (const entry of sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      if ((entry as { customType?: unknown }).customType !== "opencandle-router") continue;
      const entities = (entry as { data?: { output?: { entities?: Record<string, unknown> } } })
        .data?.output?.entities;
      const costBasis = entities?.costBasis;
      const citation = parseCitation(entities?.costBasisCitation);
      if (typeof costBasis === "number" && costBasis > 0 && citation) {
        latest.set(citation.symbol, { costBasis, citation });
      }
    }
    return [...latest.values()].flatMap(({ costBasis, citation }) => {
      const at = userTexts.lastIndexOf(citation.text);
      if (at < 0) return [];
      return [
        {
          symbol: citation.symbol,
          costBasis,
          source: { ...citation.source, turn: at },
          userTurns: userTexts,
        },
      ];
    });
  }

  /**
   * Expose prior turns + recent runs + profile snapshot for the router
   * input context. Fixed-window per design.md §7 (last 5 turns, 3 runs).
   * `priorTurns` is derived from the session branch at call time; see
   * `buildPriorTurns` for the filter rules.
   */
  buildRouterContextBase(sessionManager: ReadonlySessionManager): {
    profileSnapshot: Record<string, unknown>;
    portfolioPositions: Array<{ symbol: string; quantity: number; costBasis?: number }>;
    recentWorkflowRuns: Array<{
      workflowType: string;
      turnType: string;
      resolvedSlots?: Record<string, unknown>;
      createdAt: string;
    }>;
    priorTurns: Array<{ role: "user" | "assistant"; text: string }>;
    rememberedCostBases: RememberedCostBasis[];
  } {
    const priorTurns = this.buildPriorTurns(sessionManager);
    const rememberedCostBases = this.buildRememberedCostBases(sessionManager);
    if (!this.storage) {
      return {
        profileSnapshot: {},
        portfolioPositions: [],
        recentWorkflowRuns: [],
        priorTurns,
        rememberedCostBases,
      };
    }
    const prefs = this.storage.getPreferencesByNamespace("global");
    const profileSnapshot: Record<string, unknown> = {};
    for (const p of prefs) {
      const key = String(p.key);
      const rawValue = p.value_json;
      if (typeof rawValue === "string") {
        try {
          profileSnapshot[key] = JSON.parse(rawValue);
        } catch {
          profileSnapshot[key] = rawValue;
        }
      }
    }
    // Storage returns newest first; the router reads runs, like turns, oldest first.
    const runs = this.storage
      .getRecentWorkflowRuns(3)
      .reverse()
      .map((r) => ({
        workflowType: String(r.workflow_type ?? ""),
        turnType: String(r.turn_type ?? "workflow"),
        resolvedSlots: parseMaybeJson(r.resolved_slots_json),
        createdAt: String(r.created_at ?? ""),
      }));
    const portfolioPositions = this.db
      ? new MarketStateService(this.db).listPortfolioLots().map((lot) => ({
          symbol: lot.symbol,
          quantity: lot.quantity,
          costBasis: lot.avgCost,
          currency: lot.currency,
        }))
      : [];
    return {
      profileSnapshot,
      portfolioPositions,
      recentWorkflowRuns: runs,
      priorTurns,
      rememberedCostBases,
    };
  }

  retrieveMemoryForRoute(
    routeKind: RouterRouteKind,
    workflowType?: string,
    overriddenSlots?: string[],
  ): { entries: MemoryEntry[]; filtered: FilteredMemoryEntry[] } {
    if (!this.memoryManager) return { entries: [], filtered: [] };
    return this.memoryManager.retrieveDetailed(workflowType ?? routeKind, overriddenSlots);
  }

  /** Build system prompt using composable sections. */
  buildSystemPrompt(
    basePrompt: string,
    workflowType?: string,
    fallbackContext?: FallbackContext,
    resolvedTurnContext?: ResolvedTurnContext,
  ): string {
    const builder = new PromptContextBuilder();

    const addonTools = this.options.addonToolDescriptionsFactory?.() ?? [];
    const addonDescriptions =
      addonTools.length > 0 ? addonTools.map((t) => `${t.name}: ${t.description}`) : undefined;

    const memoryContext = this.memoryManager
      ? this.memoryManager.buildContext(
          resolvedTurnContext?.workflow ??
            workflowType ??
            resolvedTurnContext?.routeKind ??
            "unclassified",
          resolvedTurnContext
            ? userOverriddenSlots(resolvedTurnContext.slots)
            : workflowType
              ? this.activeWorkflowOverriddenSlots
              : undefined,
        )
      : undefined;
    const savedMarketStateContext =
      this.db &&
      shouldIncludeSavedMarketStateContext(workflowType, resolvedTurnContext, fallbackContext)
        ? buildSavedMarketStateContext(this.db)
        : "";
    const combinedMemoryContext = [savedMarketStateContext, memoryContext]
      .filter((part) => part && part.trim().length > 0)
      .join("\n\n");

    builder.populateFromOptions({
      workflowType,
      memoryContext: combinedMemoryContext || undefined,
      addonToolDescriptions: addonDescriptions,
      fallbackContext,
      resolvedTurnContext,
    });

    let toolDefaults: string[] = [];
    try {
      toolDefaults = formatToolDefaultsForPrompt(
        this.options.toolDefaultsFactory?.(this.db) ?? new Map(),
      );
    } catch {
      toolDefaults = [];
    }
    const defaultsSection =
      toolDefaults.length > 0 ? `\n\n## User Tool Defaults\n${toolDefaults.join("\n")}` : "";

    return `${basePrompt}\n\n${builder.build()}${defaultsSection}`;
  }

  /**
   * Stash a pending fallback context so the very next `before_agent_start`
   * hook can slot it into the system prompt. Cleared after consumption so
   * subsequent turns do not inherit stale fallback directives.
   */
  private pendingFallbackContext: FallbackContext | null = null;
  private pendingResolvedTurnContext: ResolvedTurnContext | null = null;

  setPendingFallbackContext(ctx: FallbackContext | null): void {
    this.pendingFallbackContext = ctx;
  }

  setPendingResolvedTurnContext(ctx: ResolvedTurnContext | null): void {
    this.pendingResolvedTurnContext = ctx;
  }

  consumePendingFallbackContext(): FallbackContext | null {
    const ctx = this.pendingFallbackContext;
    this.pendingFallbackContext = null;
    return ctx;
  }

  consumePendingResolvedTurnContext(): ResolvedTurnContext | null {
    const ctx = this.pendingResolvedTurnContext;
    this.pendingResolvedTurnContext = null;
    return ctx;
  }

  /**
   * Execute a workflow definition through the WorkflowRunner,
   * sending prompts via Pi with settlement-based sequencing.
   */
  executeWorkflow(pi: ExtensionAPI, definition: WorkflowDefinition, ctx: QueueContext): void {
    this.startWorkflowRun(pi, definition, ctx, "send");
  }

  /**
   * Start workflow tracking for an input handler that will return a Pi
   * transform result. The current prompt becomes the first workflow prompt;
   * only later steps are sent through Pi.
   */
  /** Workflow type of the in-flight run, for prompt context on workflow turns. */
  getActiveWorkflowType(): string | undefined {
    return this.activeWorkflowRunRef?.active ? this.activeWorkflowType : undefined;
  }

  /** ProviderTracker for tool calls made while this session's workflow runs. */
  getActiveProviderTracker(): ProviderTracker | undefined {
    return this.activeWorkflowRunRef?.providerTracker;
  }

  /** Wait until the current workflow, including every queued Pi prompt, is terminal. */
  async waitForActiveWorkflow(): Promise<void> {
    while (this.activeWorkflowPromise) {
      const pending = this.activeWorkflowPromise;
      await pending;
      if (this.activeWorkflowPromise === pending) return;
    }
  }

  transformWorkflowInput(
    pi: ExtensionAPI,
    definition: WorkflowDefinition,
    ctx: QueueContext,
  ): string | undefined {
    if (definition.steps.length === 0) return undefined;
    this.startWorkflowRun(pi, definition, ctx, "transform");
    return definition.steps[0].prompt;
  }

  private startWorkflowRun(
    pi: ExtensionAPI,
    definition: WorkflowDefinition,
    ctx: QueueContext,
    firstPromptMode: "send" | "transform",
  ): void {
    if (definition.steps.length === 0) return;
    this.installWorkflowEventCapture(pi);

    const runner = this.runner;
    if (this.activeWorkflowRunRef) {
      this.activeWorkflowRunRef.active = false;
    }
    runner.cancel();
    this.activeWorkflowType = definition.workflowType;
    this.activeWorkflowOverriddenSlots = userOverriddenSlots(
      this.pendingResolvedTurnContext?.slots,
    );
    this.outputValidationFailure = null;

    const [firstStep] = definition.steps;
    // The branch before the run's first prompt: its route context and the
    // chains earlier turns fetched, for the run's quote notice.
    const branchBeforeRun = readSessionBranch(ctx);
    let entriesBeforeActivePrompt = readSessionEntries(ctx).length;
    let activePrompt = firstPromptMode === "send" ? firstStep.prompt : undefined;

    if (firstPromptMode === "send") {
      const startedBusy = !isReadyForNextPrompt(ctx);
      if (startedBusy) {
        pi.sendUserMessage(firstStep.prompt, { deliverAs: "followUp" });
        ctx.ui?.notify?.("Analysis queued as follow-up.", "info");
      } else {
        pi.sendUserMessage(firstStep.prompt);
      }
    }

    const runRef: ActiveWorkflowRunRef = { active: true, providerTracker: this.providerTracker };
    this.activeWorkflowRunRef = runRef;
    // Disclosures of evidence gaps that steps completed with, in step order.
    const evidenceGaps: string[] = [];
    // Notices of user requests that steps completed without meeting.
    const unmetRequests: string[] = [];
    // Notices owed for validated step outputs, built from their structured records.
    const outputNotices: PromptOutputNotice[] = [];
    // The DCF currency disclosure in evidenceGaps per symbol, from its latest DCF.
    const dcfGapBySymbol = new Map<string, string>();

    // Start the runner in the background for state tracking
    const stepDefs = toStepDefinitions(definition.steps);
    const workflowPromise = runner
      .start(
        definition.workflowType,
        stepDefs,
        async (step, stepIndex, priorStepEvidence, context) => {
          try {
            let entriesBeforeStep = entriesBeforeActivePrompt;
            const eventCapture = this.startStepCapture();

            // First step was already sent above — later steps are sent here.
            if (stepIndex > 0) {
              const settled = await waitForPromptSettlement(ctx, () => runRef.active, {
                entriesBeforePrompt: entriesBeforeActivePrompt,
                expectedPrompt: activePrompt,
              });
              if (!settled || !runRef.active) {
                throw new Error("run_cancelled");
              }
              if (shouldSkipRebuttal(runner.getActiveRun(), step.stepType)) {
                this.appendWorkflowEvent(pi, "step_skipped", {
                  stepType: step.stepType,
                  reason: "analyst_consensus",
                });
                throw new Error("analyst_consensus");
              }
              entriesBeforeStep = readSessionEntries(ctx).length;
              entriesBeforeActivePrompt = entriesBeforeStep;
              const prompt = withEvidenceGaps(
                this.prepareWorkflowPrompt(
                  pi,
                  definition.steps[stepIndex].prompt,
                  step.stepType,
                  runner.getActiveRun(),
                ),
                evidenceGaps,
              );
              activePrompt = prompt;
              pi.sendUserMessage(prompt);
            }

            const settled = await waitForPromptSettlement(ctx, () => runRef.active, {
              entriesBeforePrompt: entriesBeforeStep,
              expectedPrompt: activePrompt,
              // Pi accepts follow-up messages asynchronously. Do not interpret a
              // briefly idle queue as a completed workflow step before that
              // prompt is actually observed; doing so queues every remaining
              // workflow instruction without any assistant/tool events between
              // them.
              requireActivity: true,
            });
            if (!settled || !runRef.active) {
              throw new Error("run_cancelled");
            }

            let stepEntries = readSessionEntries(ctx).slice(entriesBeforeStep);
            let rawText = capturedText(eventCapture, stepEntries);
            let output = promptStepOutput(stepIndex, step.stepType, {
              evidence: capturedEvidence(eventCapture, stepEntries),
              rawText,
            });

            if (
              isStructuredAnalystStep(step.stepType) &&
              !hasStructuredContract(step.stepType, rawText)
            ) {
              const entriesBeforeRetry = readSessionEntries(ctx).length;
              entriesBeforeActivePrompt = entriesBeforeRetry;
              // The retry replaces the rejected answer; only its text is parsed.
              eventCapture.rawText = "";
              const retryPrompt =
                "Please revise your previous response to include the exact required final output format from the stage prompt. Do not add new tool calls.";
              activePrompt = retryPrompt;
              pi.sendUserMessage(retryPrompt);
              const retrySettled = await waitForPromptSettlement(ctx, () => runRef.active, {
                entriesBeforePrompt: entriesBeforeRetry,
                expectedPrompt: retryPrompt,
                requireActivity: true,
              });
              if (!retrySettled || !runRef.active) {
                throw new Error("run_cancelled");
              }
              const allStepEntries = readSessionEntries(ctx);
              stepEntries = allStepEntries.slice(entriesBeforeRetry);
              rawText = capturedText(eventCapture, stepEntries);
              output = promptStepOutput(stepIndex, step.stepType, {
                // Tool evidence still spans the whole step.
                evidence: capturedEvidence(eventCapture, allStepEntries.slice(entriesBeforeStep)),
                rawText,
              });
            }

            const outputValidation = definition.steps[stepIndex].outputValidation;
            const validationContext = {
              stepType: step.stepType,
              currentEvidence: output.evidence,
              priorEvidence: priorStepEvidence,
            };
            let validationErrors = outputValidation?.validate(rawText, validationContext) ?? [];
            let finalValidationContext = validationContext;
            if (outputValidation && validationErrors.length > 0) {
              this.appendWorkflowEvent(pi, "output_validation_failed", {
                stepType: step.stepType,
                errors: validationErrors,
              });
              const entriesBeforeRepair = readSessionEntries(ctx).length;
              entriesBeforeActivePrompt = entriesBeforeRepair;
              eventCapture.rawText = "";
              const repairPrompt = outputValidation.repairPrompt(
                validationErrors,
                validationContext,
              );
              activePrompt = repairPrompt;
              pi.sendUserMessage(repairPrompt);
              const repairSettled = await waitForPromptSettlement(ctx, () => runRef.active, {
                entriesBeforePrompt: entriesBeforeRepair,
                expectedPrompt: repairPrompt,
                requireActivity: true,
              });
              if (!repairSettled || !runRef.active) {
                throw new Error("run_cancelled");
              }
              const allStepEntries = readSessionEntries(ctx);
              stepEntries = allStepEntries.slice(entriesBeforeRepair);
              rawText = capturedText(eventCapture, stepEntries);
              output = promptStepOutput(stepIndex, step.stepType, {
                // Evidence spans the whole step (original attempt + repair);
                // the repair-only slice would drop the original attempt's
                // session-entry evidence. Live capture already accumulates
                // every attempt, and the complete step slice lists each
                // session-entry tool event once.
                evidence: capturedEvidence(eventCapture, allStepEntries.slice(entriesBeforeStep)),
                rawText,
              });
              const repairedContext = {
                stepType: step.stepType,
                // Re-validation sees the complete step evidence (original
                // attempt + repair), from live capture or session entries.
                currentEvidence: output.evidence,
                priorEvidence: priorStepEvidence,
              };
              validationErrors = outputValidation.validate(rawText, repairedContext);
              finalValidationContext = repairedContext;
              const disclosure =
                validationErrors.length > 0
                  ? outputValidation.evidenceGap?.(repairedContext, rawText)
                  : undefined;
              const unmetRequest =
                validationErrors.length > 0 && !disclosure
                  ? outputValidation.unmetRequest?.(repairedContext, rawText)
                  : undefined;
              if (disclosure) {
                this.appendWorkflowEvent(pi, "evidence_gap_disclosed", {
                  stepType: step.stepType,
                  errors: validationErrors,
                  disclosure,
                });
                evidenceGaps.push(disclosure);
              } else if (unmetRequest) {
                this.appendWorkflowEvent(pi, "unmet_request_disclosed", {
                  stepType: step.stepType,
                  errors: validationErrors,
                  notice: unmetRequest,
                });
                unmetRequests.push(unmetRequest);
              } else if (validationErrors.length > 0) {
                this.appendWorkflowEvent(pi, "output_validation_failed", {
                  stepType: step.stepType,
                  errors: validationErrors,
                  repairAttempted: true,
                });
                this.outputValidationFailure = {
                  workflowType: definition.workflowType,
                  stepType: step.stepType,
                };
                throw new Error(
                  `workflow_output_validation_failed: ${validationErrors.join("; ")}`,
                );
              } else {
                this.appendWorkflowEvent(pi, "output_validation_passed", {
                  stepType: step.stepType,
                  repairAttempted: true,
                });
              }
            }
            // Only output that passed validation is recorded; a disclosed gap
            // or a failure leaves no structured record behind.
            const outputRecord =
              validationErrors.length === 0
                ? outputValidation?.record?.(rawText, finalValidationContext)
                : undefined;
            if (outputRecord) pi.appendEntry(outputRecord.customType, outputRecord.data);
            const outputNotice =
              validationErrors.length === 0
                ? outputValidation?.notice?.(rawText, finalValidationContext)
                : undefined;
            if (outputNotice) outputNotices.push(outputNotice);

            // A DCF that refused a currency comparison is an evidence gap: later
            // steps are told not to fill it in, and the run ends with the notice.
            // A later DCF for the same symbol supersedes it, so a success drops it.
            for (const [symbol, refusal] of latestDcfOutcomes(output.evidence)) {
              const previous = dcfGapBySymbol.get(symbol);
              const disclosure = refusal ? dcfCurrencyDisclosure(refusal) : undefined;
              if (previous === disclosure) continue;
              if (previous !== undefined) {
                evidenceGaps.splice(evidenceGaps.indexOf(previous), 1);
                dcfGapBySymbol.delete(symbol);
                this.appendWorkflowEvent(pi, "evidence_gap_resolved", {
                  stepType: step.stepType,
                  errors: ["dcf_currency_refused"],
                  disclosure: previous,
                });
              }
              if (disclosure === undefined) continue;
              this.appendWorkflowEvent(pi, "evidence_gap_disclosed", {
                stepType: step.stepType,
                errors: ["dcf_currency_refused"],
                disclosure,
              });
              evidenceGaps.push(disclosure);
              dcfGapBySymbol.set(symbol, disclosure);
            }

            for (const record of output.evidence) {
              const value = isPlainObject(record.value) ? record.value : {};
              this.eventLogger?.log(context.runId, stepIndex, "tool_called", {
                stepType: step.stepType,
                tool: value.tool,
                args: value.args,
                resultDigest: value.resultDigest,
              });
            }

            if (this.activeStepCapture === eventCapture) {
              this.activeStepCapture = null;
            }

            const structuredOutput = attachStructuredOutput(pi, output);
            if (step.stepType === "synthesis") {
              this.emitSynthesisValidation(
                pi,
                context.runId,
                stepIndex,
                runner.getActiveRun(),
                structuredOutput,
              );
            }

            return structuredOutput;
          } catch (error) {
            // Replacing or disposing the session under a running workflow makes
            // every session-bound accessor on the captured pi/ctx throw. Retire
            // the run here instead of letting the runner skip a skippable step
            // and queue the next prompt into a session that no longer exists.
            if (isStaleExtensionContextError(error)) {
              this.markWorkflowInterrupted(runRef, "session_replaced");
            }
            throw error;
          }
        },
      )
      .then((completedRun) =>
        this.finishWorkflowRun(
          pi,
          runRef,
          completedRun,
          { evidenceGaps, unmetRequests, outputNotices },
          branchBeforeRun,
        ),
      )
      .finally(() => {
        if (this.activeWorkflowRunRef === runRef) {
          this.activeStepCapture = null;
          this.activeWorkflowRunRef = null;
        }
        if (this.activeWorkflowPromise === workflowPromise) {
          this.activeWorkflowPromise = null;
        }
      });
    this.activeWorkflowPromise = workflowPromise;
  }

  /**
   * Retire the active workflow at a session-replacement boundary.
   *
   * Pi awaits an extension's `session_shutdown` handler before it disposes the
   * outgoing session, so the `pi` handed to this call is still bound to the
   * session the run belongs to: the run is stopped, its terminal marker is
   * written into that session, and only then does the caller return and let Pi
   * invalidate the context.
   */
  async endActiveWorkflowForSessionShutdown(reason: string): Promise<void> {
    const runRef = this.activeWorkflowRunRef;
    const pending = this.activeWorkflowPromise;
    if (!runRef || !pending) return;
    this.markWorkflowInterrupted(runRef, reason);
    await pending;
  }

  private markWorkflowInterrupted(runRef: ActiveWorkflowRunRef, reason: string): void {
    runRef.interruptedReason ??= reason;
    // Settle loops poll `runRef.active`; clearing it retires the run without
    // reading the session context again.
    runRef.active = false;
    // Writes `workflow_cancelled` to the durable workflow-event log, which
    // survives even when the session context can no longer be appended to.
    this.runner.cancel();
  }

  /**
   * Persist the workflow's terminal marker. Validation is only emitted by
   * synthesis, so every completed, failed, or interrupted run needs a neutral
   * marker for transcript consumers to close the workflow group before an
   * ordinary later turn.
   */
  private finishWorkflowRun(
    pi: ExtensionAPI,
    runRef: ActiveWorkflowRunRef,
    completedRun: WorkflowRun,
    notices: {
      evidenceGaps: readonly string[];
      unmetRequests: readonly string[];
      outputNotices: readonly PromptOutputNotice[];
    },
    branchBeforeRun: readonly SessionEntry[],
  ): void {
    const { evidenceGaps, unmetRequests, outputNotices } = notices;
    if (this.activeWorkflowRunRef !== runRef) return;
    const reason = runRef.interruptedReason;
    const validationFailure = this.outputValidationFailure;
    this.outputValidationFailure = null;
    // An interrupted run is a failed run: it never reached its answer, so it
    // must not settle as a silent cancellation with no terminal marker.
    const status =
      completedRun.status === "completed" ? "completed" : reason ? "failed" : completedRun.status;
    if (status !== "completed" && status !== "failed") return;

    try {
      if (reason) {
        this.appendWorkflowEvent(pi, "workflow_interrupted", { reason });
      }
      pi.appendEntry("opencandle-workflow-complete", {
        workflow: completedRun.workflowType,
        status,
        ...(reason ? { reason } : {}),
      });
      // A run that completed with an evidence gap gets a fixed notice built
      // from the gap disclosures, so the unchecked evidence is flagged even
      // when the model's answer understates it.
      if (status === "completed" && !reason && evidenceGaps.length > 0) {
        pi.sendMessage(
          {
            customType: EVIDENCE_GAP_NOTICE_TYPE,
            content: [{ type: "text", text: evidenceGaps.join(" ") }],
            display: true,
            details: { reason: "evidence_gap" },
          },
          { triggerTurn: false },
        );
      }
      // A run that completed without meeting a user request gets its own
      // fixed notice, built from the measured table rather than the answer.
      if (status === "completed" && !reason && unmetRequests.length > 0) {
        pi.sendMessage(
          {
            customType: UNMET_REQUEST_NOTICE_TYPE,
            content: [{ type: "text", text: unmetRequests.join(" ") }],
            display: true,
            details: { reason: "unmet_request" },
          },
          { triggerTurn: false },
        );
      }
      // A validated answer can owe a fixed notice computed from its structured
      // record and the fetched evidence, such as a covered call whose
      // assignment would realize a loss against the stated cost basis.
      if (status === "completed" && !reason) {
        for (const notice of outputNotices) {
          pi.sendMessage(
            {
              customType: notice.customType,
              content: [{ type: "text", text: notice.text }],
              display: true,
              details: { reason: "validated_output_notice" },
            },
            { triggerTurn: false },
          );
        }
      }
      // Answers built from non-live option chains get a fixed notice derived
      // from the chain's own quote status, never from the model's wording:
      // the chains the run fetched, plus earlier chains carried for routed
      // symbols it did not fetch, judged as the free-form turn notice is.
      // finishWorkflowRun runs once per run, so the notice is never repeated.
      if (!reason) {
        const notice = quoteNoticeForRun(
          branchBeforeRun,
          [...completedRun.stepOutputs.values()].flatMap((output) => output.evidence),
        );
        if (notice) {
          pi.sendMessage(
            {
              customType: OPTION_QUOTE_NOTICE_TYPE,
              content: [{ type: "text", text: notice }],
              display: true,
              details: { reason: "non_live_option_quotes" },
            },
            { triggerTurn: false },
          );
        }
      }
      // A clean terminal output-validation rejection leaves the fabricated
      // draft as the last assistant message. Emit a deterministic, visible
      // notice (no new model turn) so that draft is not presented as a
      // validated answer. The failed terminal marker and the captured draft
      // remain in the forensic trace.
      if (status === "failed" && !reason && validationFailure) {
        pi.sendMessage(
          {
            customType: "Workflow validation failed",
            content: [
              {
                type: "text",
                text: buildWorkflowValidationFailureText(validationFailure.workflowType),
              },
            ],
            display: true,
            details: {
              workflow: validationFailure.workflowType,
              reason: "output_validation_failed",
            },
          },
          { triggerTurn: false },
        );
      }
    } catch (error) {
      // A workflow can outlive its session context when the session is disposed
      // without Pi's awaited `session_shutdown` handoff. The transcript marker
      // is unreachable then, so record the outcome in the durable workflow-event
      // log rather than losing it, and never let a stale-context assertion tear
      // down the surrounding runtime.
      if (!isStaleExtensionContextError(error)) throw error;
      this.eventLogger?.log(completedRun.runId, completedRun.currentStepIndex, "step_failed", {
        stepType: "workflow_terminal_marker",
        error: reason ?? "stale_extension_context",
      });
    }
  }

  /** Cancel any active workflow. */
  cancelActiveWorkflow(): void {
    const activeRef = this.activeWorkflowRunRef;
    if (activeRef) {
      // Keep the ref so the workflow promise's terminal path
      // (finishWorkflowRun) still runs: it records the durable
      // `workflow_interrupted` closure and appends the failed terminal marker
      // instead of leaving a silent stop with no transcript trace.
      this.markWorkflowInterrupted(activeRef, "stopped");
      activeRef.providerTracker = undefined;
    } else {
      this.runner?.cancel();
    }
    this.activeStepCapture = null;
  }

  private startStepCapture(): ActiveStepCapture {
    const capture: ActiveStepCapture = {
      evidence: [],
      pendingTools: new Map(),
      rawText: "",
    };
    this.activeStepCapture = capture;
    return capture;
  }

  private installWorkflowEventCapture(pi: ExtensionAPI): void {
    const on = (pi as { on?: unknown }).on;
    if (this.workflowEventCaptureInstalled || typeof on !== "function") return;
    this.workflowEventCaptureInstalled = true;

    pi.on("message_update", (event) => {
      const capture = this.activeStepCapture;
      if (!capture || event.assistantMessageEvent.type !== "text_delta") return;
      capture.rawText += event.assistantMessageEvent.delta;
    });

    pi.on("tool_execution_start", (event) => {
      const capture = this.activeStepCapture;
      if (!capture) return;
      capture.pendingTools.set(event.toolCallId, {
        tool: event.toolName,
        args: event.args ?? {},
        startedAt: new Date().toISOString(),
      });
    });

    pi.on("tool_execution_end", (event) => {
      const capture = this.activeStepCapture;
      if (!capture) return;
      const completedAt = new Date().toISOString();
      const pending = capture.pendingTools.get(event.toolCallId);
      capture.pendingTools.delete(event.toolCallId);
      const tool = pending?.tool ?? event.toolName;
      if (!tool) return;
      capture.evidence.push(
        toolEvidenceRecord({
          tool,
          args: pending?.args ?? {},
          result: event.result,
          startedAt: pending?.startedAt ?? completedAt,
          completedAt,
          isError: event.isError === true,
        }),
      );
    });
  }

  private prepareWorkflowPrompt(
    pi: ExtensionAPI,
    prompt: string,
    stepType: string,
    run: WorkflowRun | null,
  ): string {
    if (stepType !== "synthesis") return prompt;
    const parsedAnalysts = collectParsedAnalystOutputs(run);
    const tallyBlock = buildAnalystVoteTallyBlock(parsedAnalysts);
    if (!tallyBlock) {
      this.eventLogger?.log(run?.runId ?? "unknown", run?.currentStepIndex ?? 0, "tally_skipped", {
        reason: "tally_skipped",
        parsedAnalystCount: parsedAnalysts.length,
      });
      this.appendWorkflowEvent(pi, "tally_skipped", {
        reason: "fewer_than_2_parsed_analysts",
        parsedAnalystCount: parsedAnalysts.length,
      });
      return prompt;
    }
    this.eventLogger?.log(run?.runId ?? "unknown", run?.currentStepIndex ?? 0, "tally_injected", {
      tallyBlock,
      parsedAnalystCount: parsedAnalysts.length,
    });
    this.appendWorkflowEvent(pi, "tally_injected", {
      tallyBlock,
      parsedAnalystCount: parsedAnalysts.length,
    });
    return `${tallyBlock}\n\n${prompt}`;
  }

  private emitSynthesisValidation(
    pi: ExtensionAPI,
    runId: string,
    stepIndex: number,
    run: WorkflowRun | null,
    currentOutput: StepOutput,
  ): void {
    const validationInput = collectValidationInput(run, currentOutput);
    const mismatches = checkNumberMatch(
      validationInput.evidence,
      validationInput.toolResults,
    ).filter((entry) => entry.type === "failure");
    // With no claim compared to a tool number there is no verdict to report.
    const passed = validationInput.evidence.length === 0 ? null : mismatches.length === 0;
    const eventType =
      passed === null ? "validation_skipped" : passed ? "validation_passed" : "validation_failed";
    const details = { mismatches, skipped_unparsed: validationInput.skippedUnparsed };
    this.eventLogger?.log(runId, stepIndex, eventType, details);
    pi.appendEntry("opencandle-validation", { passed, ...details });
    this.appendWorkflowEvent(pi, eventType, details);
  }

  private appendWorkflowEvent(
    pi: ExtensionAPI,
    eventType: string,
    payload: Record<string, unknown>,
  ): void {
    pi.appendEntry("opencandle-workflow-event", {
      eventType,
      ...payload,
    });
  }
}

function isStaleExtensionContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("extension ctx is stale");
}

/**
 * User-visible terminal notice for a workflow that failed because a step's
 * output could not be validated against captured evidence. Deliberately says
 * nothing about the specific validation or provider failure.
 */
function buildWorkflowValidationFailureText(workflowType: string): string {
  const subject = workflowType === "portfolio_builder" ? "portfolio" : "workflow result";
  return [
    `This ${subject} draft failed validation, so I can't stand behind its figures.`,
    `Treat any ${subject} draft above as unverified and do not rely on its allocations, prices, or risk metrics.`,
  ].join(" ");
}

function capturedText(capture: ActiveStepCapture, entries: SessionEntry[]): string {
  return capture.rawText.trim() || extractAssistantText(entries);
}

function capturedEvidence(capture: ActiveStepCapture, entries: SessionEntry[]): EvidenceRecord[] {
  return capture.evidence.length > 0 ? [...capture.evidence] : captureToolEvidence(entries);
}

function collectParsedAnalystOutputs(run: WorkflowRun | null): AnalystOutput[] {
  if (!run) return [];
  const outputs: AnalystOutput[] = [];
  for (const output of run.stepOutputs.values()) {
    if (output.parsed === true && output.analystOutput) {
      outputs.push(output.analystOutput);
    }
  }
  return outputs;
}

function shouldSkipRebuttal(run: WorkflowRun | null, stepType: string): boolean {
  if (stepType !== "debate_rebuttal") return false;
  const parsedAnalysts = collectParsedAnalystOutputs(run);
  // Degradation rule: with fewer than two parsed analyst outputs there is no
  // trustworthy consensus signal to gate on — run the rebuttal exactly as the
  // status quo instead of skipping because isAnalystSplit([]) is false.
  if (parsedAnalysts.length < 2) return false;
  return !isAnalystSplit(parsedAnalysts);
}

function collectValidationInput(
  run: WorkflowRun | null,
  currentOutput?: StepOutput,
): {
  evidence: EvidenceRecord[];
  toolResults: Map<string, number>;
  skippedUnparsed: string[];
} {
  const evidence: EvidenceRecord[] = [];
  const toolResults = new Map<string, number>();
  const skippedUnparsed: string[] = [];
  const outputs = run ? [...run.stepOutputs.values()] : [];
  if (currentOutput) {
    outputs.push(currentOutput);
  }

  for (const output of outputs) {
    if (output.stepType.startsWith("analyst_") && output.parsed === false) {
      skippedUnparsed.push(output.stepType);
    }
    for (const record of output.evidence) {
      collectToolNumbers(record, toolResults);
    }
  }

  for (const output of outputs) {
    if (!output.rawText) continue;
    evidence.push(...extractNumericClaims(output.rawText, toolResults));
  }

  return { evidence, toolResults, skippedUnparsed };
}

function toolEvidenceRecord(input: {
  tool: string;
  args: unknown;
  result: unknown;
  startedAt: string;
  completedAt: string;
  isError: boolean;
}): EvidenceRecord {
  const serializedResult = serializeToolValue(input.result);
  const freshness = extractFreshness(input.result);
  const quoteStatus = extractQuoteStatusSummary(input.result);
  const asset = extractAssetIdentity(input.result);
  const assetMix = extractAssetMix(input.result);
  const riskStats = extractRiskStats(input.result);
  const optionChain =
    input.tool === "get_option_chain" ? extractOptionChainSummary(input.result) : undefined;
  const dcfCurrencyRefusal =
    input.tool === "compute_dcf" ? extractDcfCurrencyRefusal(input.result) : undefined;
  return {
    label: `tool:${input.tool}`,
    value: {
      tool: input.tool,
      args: truncateToolValue(serializeToolValue(input.args), 500),
      outcome: classifyToolOutcome(input.result, input.isError, input.tool),
      ...(freshness ? { freshness } : {}),
      ...(quoteStatus ? { quoteStatus } : {}),
      ...(asset ? { asset } : {}),
      ...(assetMix ? { assetMix } : {}),
      ...(riskStats ? { riskStats } : {}),
      ...(optionChain ? { optionChain } : {}),
      ...(dcfCurrencyRefusal !== undefined ? { dcfCurrencyRefusal } : {}),
      resultDigest: {
        preview: truncateToolValue(serializedResult, 500),
        totalLength: serializedResult.length,
      },
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
    provenance: {
      source: "computed",
      timestamp: freshness?.providerDataAt ?? freshness?.fetchedAt ?? input.completedAt,
      provider: input.tool,
      confidence: input.isError ? 0.5 : undefined,
    },
  };
}

function summarizeStepEvidence(evidence: EvidenceRecord[]): unknown[] {
  return evidence.map((record) => (isPlainObject(record.value) ? record.value : record));
}

function extractFreshness(value: unknown): FreshnessStamp | undefined {
  const record = isPlainObject(value) ? value : {};
  const direct = record.freshness;
  if (isFreshnessStamp(direct)) return direct;
  const details = isPlainObject(record.details) ? record.details : {};
  return isFreshnessStamp(details.freshness) ? details.freshness : undefined;
}

function isFreshnessStamp(value: unknown): value is FreshnessStamp {
  const record = isPlainObject(value) ? value : {};
  return (
    typeof record.fetchedAt === "string" &&
    typeof record.cacheStatus === "string" &&
    typeof record.marketSession === "string" &&
    typeof record.isStaleForSession === "boolean"
  );
}

function formatToolDefaultsForPrompt(
  defaultsByTool: ReadonlyMap<string, Record<string, unknown>>,
): string[] {
  return [...defaultsByTool]
    .filter(([, defaults]) => Object.keys(defaults).some((key) => key !== "__enabled"))
    .map(([toolName, defaults]) => {
      const pairs = flattenDefaults(defaults)
        .filter(([key]) => key !== "__enabled")
        .map(([key, value]) => `${key}: ${String(value)}`);
      return `- User has set defaults for \`${toolName}\` (${pairs.join(", ")}). You may override when the user's request requires it.`;
    });
}

function flattenDefaults(defaults: Record<string, unknown>, prefix = ""): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(defaults)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value)) {
      out.push(...flattenDefaults(value, path));
    } else {
      out.push([path, value]);
    }
  }
  return out;
}

function isStructuredAnalystStep(stepType: string): boolean {
  return stepType.startsWith("analyst_") || stepType.startsWith("debate_");
}

function hasStructuredContract(stepType: string, text: string): boolean {
  if (stepType.startsWith("analyst_")) {
    // The conviction range check must match extractConviction's 1-10
    // contract: parseAnalystOutput silently defaults out-of-range values to
    // 5, so accepting them here would record a fabricated conviction.
    const conviction = text.match(/CONVICTION:\s*(\d+)/i);
    const convictionInRange =
      conviction !== null && Number(conviction[1]) >= 1 && Number(conviction[1]) <= 10;
    return (
      /SIGNAL:\s*(BUY|HOLD|SELL)/i.test(text) && convictionInRange && /THESIS:\s*(.+)/i.test(text)
    );
  }
  if (stepType === "debate_bull") {
    return (
      /BULL THESIS:\s*(.+)/i.test(text) && /KEY RISK(?:\s+TO THIS THESIS)?:\s*(.+)/i.test(text)
    );
  }
  if (stepType === "debate_bear") {
    return /BEAR THESIS:\s*(.+)/i.test(text) && /WHAT WOULD CHANGE MY MIND:\s*(.+)/i.test(text);
  }
  if (stepType === "debate_rebuttal") {
    return (
      /^REBUTTAL SKIPPED/i.test(text.trim()) ||
      (/CONCESSIONS:\s*[\s\S]+/i.test(text) && /REMAINING CONVICTION:\s*(\d+)/i.test(text))
    );
  }
  return false;
}

function attachStructuredOutput(pi: ExtensionAPI, output: ReturnType<typeof promptStepOutput>) {
  if (!isStructuredAnalystStep(output.stepType)) return output;

  const rawText = output.rawText ?? "";
  const evidence = summarizeStepEvidence(output.evidence);
  const evidenceCount = output.evidence.length;
  if (!hasStructuredContract(output.stepType, rawText)) {
    const role = analystRoleFromStep(output.stepType);
    pi.appendEntry("opencandle-analyst-step", {
      stage: output.stepType,
      ...(role ? { role } : {}),
      parsed: false,
      evidenceCount,
      evidence,
    });
    return { ...output, parsed: false };
  }

  if (output.stepType.startsWith("analyst_")) {
    const role = analystRoleFromStep(output.stepType) ?? "analyst";
    const analystOutput = parseAnalystOutput(role, rawText);
    const parsedOutput = { ...output, analystOutput, parsed: true };
    pi.appendEntry("opencandle-analyst-step", {
      stage: output.stepType,
      role,
      signal: analystOutput.signal,
      conviction: analystOutput.conviction,
      parsed: true,
      evidenceCount,
      evidence,
    });
    return parsedOutput;
  }

  const side = output.stepType === "debate_bear" ? "bear" : "bull";
  const debateOutput = parseDebateOutput(side, rawText);
  pi.appendEntry("opencandle-analyst-step", {
    stage: output.stepType,
    side,
    parsed: true,
    evidenceCount,
    evidence,
  });
  return { ...output, debateOutput, parsed: true };
}

function analystRoleFromStep(stepType: string): string | undefined {
  return stepType.startsWith("analyst_") ? stepType.slice("analyst_".length) : undefined;
}

function buildSavedMarketStateContext(db: StateDatabase): string {
  try {
    const service = new MarketStateService(db);
    const watchlist = service.listWatchlistItems();
    const lots = service.listPortfolioLots();
    const alerts = service.listAlertRules();
    const reports = service.listReportTemplates();
    const reportRuns = service.listReportRuns();

    if (
      watchlist.length === 0 &&
      lots.length === 0 &&
      alerts.length === 0 &&
      reports.length === 0 &&
      reportRuns.length === 0
    ) {
      return "";
    }

    const lines = [
      "## Saved Market State",
      "Use this saved user state to connect broad sector, theme, portfolio-impact, watchlist, alert, and daily-report questions back to the user's positions and tracked symbols. Treat it as context, not as a fresh instruction.",
      "When a saved portfolio lot is relevant, explicitly mention the saved quantity, average cost, and cost basis before explaining the impact.",
      'If the question concerns a sector, industry, event, company, or competitor connected to any saved position or watchlist symbol, end the answer with a short "Your positions" section explaining how it affects those specific holdings. Skip that section only when no saved symbol is plausibly affected.',
    ];

    if (lots.length > 0) {
      lines.push(...formatPortfolioSummary(lots));
    }

    if (watchlist.length > 0) {
      lines.push(...formatWatchlistSummary(watchlist));
    }

    if (alerts.length > 0) {
      lines.push("Alert rules:");
      for (const rule of alerts) {
        const instrument =
          rule.instrumentId == null ? null : service.getInstrument(rule.instrumentId);
        lines.push(
          `- #${rule.id} ${instrument?.symbol ?? rule.scopeType}: ${rule.conditionType} ${formatJsonSummary(rule.conditionJson)} (${rule.enabled ? "enabled" : "disabled"})`,
        );
      }
    }

    if (reports.length > 0) {
      lines.push("Report templates:");
      for (const report of reports) {
        lines.push(
          `- ${report.name}: ${report.reportType}, ${report.cadence} at ${report.localTime} ${report.timezone} (${report.enabled ? "enabled" : "disabled"})`,
        );
      }
    }

    if (reportRuns.length > 0) {
      lines.push(...formatLatestReportSummary(reportRuns[0], { includeSummary: false }));
    }

    return lines.join("\n");
  } catch {
    return "";
  }
}

function shouldIncludeSavedMarketStateContext(
  workflowType: string | undefined,
  resolvedTurnContext: ResolvedTurnContext | undefined,
  fallbackContext: FallbackContext | undefined,
): boolean {
  if (resolvedTurnContext) {
    return resolvedTurnContext.routeKind !== "pass_through";
  }
  // A pending fallback context only exists for routed finance turns (rules-mode
  // general finance or LLM-router fallback), never for pass-through prompts.
  return workflowType != null || fallbackContext != null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every user/assistant turn on the branch, oldest first; see `buildPriorTurns` for the rules. */
function conversationTurns(
  sessionManager: ReadonlySessionManager,
): Array<{ role: "user" | "assistant"; text: string }> {
  const branch = sessionManager.getBranch();
  const turns: Array<{ role: "user" | "assistant"; text: string }> = [];
  let inWorkflow = false;
  let typedByUser = false;
  let pendingOriginal: string | undefined;
  let previous: SessionEntry | undefined;
  let previousUserTurn: { role: "user"; text: string } | undefined;

  for (const entry of branch) {
    const prior = previous;
    previous = entry;
    if (entry.type === "custom") {
      const customType = (entry as { customType?: unknown }).customType;
      if (customType === "opencandle-user-input") {
        const original = (entry as { data?: { original?: unknown } }).data?.original;
        if (typeof original !== "string" || original.trim().length === 0) continue;
        const followsUserMessage =
          prior?.type === "message" &&
          (prior as SessionEntry & { type: "message" }).message?.role === "user";
        if (followsUserMessage && previousUserTurn) previousUserTurn.text = original;
        else if (!followsUserMessage) pendingOriginal = original;
      } else if (customType === "opencandle-workflow") {
        inWorkflow = true;
      } else if (
        customType === "opencandle-workflow-complete" ||
        customType === "opencandle-workflow-aborted"
      ) {
        inWorkflow = false;
      } else if (
        customType === "opencandle-router" ||
        customType === "opencandle-route-context" ||
        customType === "opencandle-router-error"
      ) {
        typedByUser = true;
      } else if (customType === "opencandle-run-cancelled") {
        // A run stopped before dispatch leaves its original-input marker with
        // no user message; those words belong to no later turn.
        pendingOriginal = undefined;
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const msg = (entry as SessionEntry & { type: "message" }).message;
    if (!msg || typeof msg !== "object") continue;
    const role = (msg as { role?: unknown }).role;
    if (role !== "user" && role !== "assistant") continue;

    if (role === "user") {
      const original = pendingOriginal;
      const isStepPrompt = inWorkflow && original === undefined && !typedByUser;
      pendingOriginal = undefined;
      typedByUser = false;
      previousUserTurn = undefined;
      if (isStepPrompt) continue;
      const text = original ?? messageText(msg);
      if (text.trim().length === 0) continue;
      previousUserTurn = { role, text };
      turns.push(previousUserTurn);
      continue;
    }

    // An answer before any user message means a pending original-input
    // marker never got its message.
    pendingOriginal = undefined;
    const text = messageText(msg);
    if (text.trim().length === 0) continue;
    const last = turns.at(-1);
    if (last?.role === "assistant") last.text = text;
    else turns.push({ role, text });
  }

  return turns;
}

/** A stored `costBasisCitation`, or undefined when it is malformed. */
function parseCitation(raw: unknown): CostBasisCitation | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { symbol, text, source } = raw as Record<string, unknown>;
  const parsed = parseCostBasisSource(source);
  if (typeof symbol !== "string" || typeof text !== "string" || !parsed) return undefined;
  return { symbol, text, source: parsed };
}

/** Text blocks of a message: a plain string, or the `text` blocks of a block array. */
function messageText(message: object): string {
  const rawContent = (message as { content?: unknown }).content;
  if (typeof rawContent === "string") return rawContent;
  if (!Array.isArray(rawContent)) return "";
  let text = "";
  for (const block of rawContent) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      text += (block as { text: string }).text;
    }
  }
  return text;
}
