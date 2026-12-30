import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildComprehensiveAnalysisDefinition } from "../../../src/analysts/orchestrator.js";
import { resetConfigCache } from "../../../src/config.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { initDatabase, initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import {
  loadOnboardingState,
  markProviderNeverAsk,
  saveOnboardingState,
} from "../../../src/onboarding/state.js";
import {
  createSessionCancellationState,
  startSessionRun,
} from "../../../src/pi/session-cancellation.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import {
  resetRdtCommandRunnerForTests,
  setRdtCommandRunnerForTests,
} from "../../../src/providers/reddit-cli.js";
import {
  resetTwitterCliCommandRunnerForTests,
  setTwitterCliCommandRunnerForTests,
} from "../../../src/providers/twitter-cli.js";
import type { RouterLlmClient, RouterOutput } from "../../../src/routing/router-types.js";
import { DCF_CURRENCY_NOTICE_TYPE } from "../../../src/runtime/dcf-currency-notice.js";
import { OPTION_QUOTE_NOTICE_TYPE } from "../../../src/runtime/quote-notice.js";
import { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";
import afterHoursFixture from "../../fixtures/yahoo/options-AAPL-after-hours.json";
import { optionChainToolResult } from "../../helpers/option-chain-results.js";
import { loadExtension } from "../../support/extension-api.js";
import { routerReply } from "../../support/routing.js";
import { tempHome } from "../../support/temp-dir.js";

vi.mock("../../../src/memory/sqlite.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/memory/sqlite.js")>();
  return {
    ...actual,
    initDefaultDatabase: vi.fn(() => actual.initDatabase(":memory:")),
  };
});

interface FakeUi {
  notify: ReturnType<typeof vi.fn>;
}

interface FakeCommandContext {
  isIdle(): boolean;
  hasPendingMessages?(): boolean;
  ui: FakeUi;
  sessionManager?: { getBranch?: () => unknown[]; getEntries?: () => unknown[] };
}

function exactSymbolSearch(validSymbols: string[]) {
  const valid = new Set(validSymbols.map((symbol) => symbol.toUpperCase()));
  return async (query: string) =>
    valid.has(query.toUpperCase())
      ? [
          {
            symbol: query.toUpperCase(),
            name: query.toUpperCase(),
            quoteType: "EQUITY",
            assetType: "equity",
            exchange: "NMS",
            provider: "yahoo" as const,
            score: 1,
          },
        ]
      : [];
}

function comprehensiveAnalysisPrompts(symbol: string): string[] {
  return buildComprehensiveAnalysisDefinition(symbol).steps.map((step) => step.prompt);
}

/** The workflow prompts sent, in order, without the runtime blocks put before some of them. */
function sentWorkflowPrompts(send: ReturnType<typeof vi.fn>, prompts: string[]): string[] {
  return send.mock.calls.flatMap(
    ([sent]) => prompts.find((prompt) => (sent as string).endsWith(prompt)) ?? [],
  );
}

describe("opencandle extension", () => {
  beforeEach(() => {
    // Every test gets a fresh, empty OpenCandle home so the suite never reads
    // or writes the developer's real ~/.opencandle state.
    tempHome();
    vi.stubEnv("OPENCANDLE_ROUTER_MODE", "");
    resetConfigCache();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetConfigCache();
    vi.restoreAllMocks();
  });

  it("registers the finance tool surface and analyze command", () => {
    const fake = loadExtension();

    expect(fake.tools).toHaveLength(getOpenCandleToolDefinitions().length + 1);
    expect(fake.tools.map((tool) => tool.name)).toContain("screen_stocks");
    expect(fake.tools.map((tool) => tool.name)).toContain("analyze_holdings_overlap");
    expect(fake.tools.map((tool) => tool.name)).toContain("manage_alerts");
    expect(fake.tools.map((tool) => tool.name)).toContain("daily_watchlist_report");
    expect(fake.tools.map((tool) => tool.name)).toContain("manage_notifications");
    expect(fake.commands.has("analyze")).toBe(true);
    expect(fake.commands.has("setup")).toBe(true);
  });

  it("reports a completed /setup and stays quiet when setup is not finished", async () => {
    const runSetup = vi
      .spyOn(SessionCoordinator.prototype, "runSetup")
      .mockResolvedValueOnce("ready")
      .mockResolvedValueOnce("cancelled");
    const fake = loadExtension();
    const ctx: FakeCommandContext = { isIdle: () => true, ui: { notify: vi.fn() } };

    await fake.commands.get("setup")!.handler("", ctx);
    await fake.commands.get("setup")!.handler("", ctx);

    expect(runSetup).toHaveBeenCalledTimes(2);
    expect(runSetup.mock.calls[0]?.[2]).toEqual({ mode: "manual" });
    expect(ctx.ui.notify).toHaveBeenCalledTimes(1);
    expect(ctx.ui.notify).toHaveBeenCalledWith("OpenCandle setup complete.", "info");
    runSetup.mockRestore();
  });

  it("queues the comprehensive analysis prompt sequence for /analyze", async () => {
    const fake = loadExtension();

    const ctx: FakeCommandContext = {
      isIdle: () => true,
      ui: { notify: vi.fn() },
    };

    await fake.commands.get("analyze")!.handler("NVDA", ctx);
    expect(fake.api.appendEntry).toHaveBeenCalledWith("opencandle-workflow", {
      workflow: "comprehensive_analysis",
      resolvedSlots: { symbol: "NVDA" },
      analystsTotal: 5,
    });
    expect(fake.entries("opencandle-workflow")).toHaveLength(1);
    expect(fake.api.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(fake.api.sendUserMessage).toHaveBeenNthCalledWith(
      1,
      comprehensiveAnalysisPrompts("NVDA")[0],
    );

    await vi.runAllTimersAsync();

    // This fake yields no assistant text, so every structured step re-prompts
    // once (interleaved "revise" messages) and, with zero parsed analysts,
    // the rebuttal runs instead of being skipped as false consensus.
    const prompts = comprehensiveAnalysisPrompts("NVDA");
    expect(sentWorkflowPrompts(fake.api.sendUserMessage, prompts)).toEqual(prompts);
    expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-event",
      expect.objectContaining({ eventType: "step_skipped", stepType: "debate_rebuttal" }),
    );
  });

  it("retires an in-flight workflow on session_shutdown before Pi disposes the session", async () => {
    const fake = loadExtension();

    const ctx: FakeCommandContext = {
      isIdle: () => false,
      ui: { notify: vi.fn() },
    };
    await fake.commands.get("analyze")!.handler("NVDA", ctx);
    await vi.advanceTimersByTimeAsync(50);
    const promptsBeforeShutdown = fake.api.sendUserMessage.mock.calls.length;

    const shutdown = fake.fire("session_shutdown", { reason: "new" }, ctx);
    await vi.advanceTimersByTimeAsync(200);
    await shutdown;

    expect(fake.api.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "comprehensive_analysis",
      status: "failed",
      reason: "session_replaced",
    });
    // Nothing more may be queued into a session that is about to be disposed.
    expect(fake.api.sendUserMessage.mock.calls.length).toBe(promptsBeforeShutdown);
    await vi.runAllTimersAsync();
    expect(fake.api.sendUserMessage.mock.calls.length).toBe(promptsBeforeShutdown);
  });

  it("intercepts natural-language analyze input and queues the same prompt sequence", async () => {
    const fake = loadExtension();

    let idle = false;
    setTimeout(() => {
      idle = true;
    }, 5);

    const ctx = {
      isIdle: () => idle,
      hasPendingMessages: () => false,
      ui: { notify: vi.fn() },
    };

    const result = await fake.fire("input", { text: "analyze NVDA", source: "interactive" }, ctx);

    const prompts = comprehensiveAnalysisPrompts("NVDA");
    expect(result).toEqual({ action: "transform", text: prompts[0] });
    expect(fake.api.appendEntry).toHaveBeenCalledWith("opencandle-workflow", {
      workflow: "comprehensive_analysis",
      resolvedSlots: { symbol: "NVDA" },
      analystsTotal: 5,
    });
    expect(fake.entries("opencandle-workflow")).toHaveLength(1);

    await vi.runAllTimersAsync();
    // Same all-unparsed degradation semantics as the /analyze command test:
    // canonical follow-up prompts arrive in order with revise re-prompts
    // interleaved, and the rebuttal is dispatched (no consensus to gate on).
    const sentFollowUps = prompts.filter((_, index) => index !== 0);
    expect(sentWorkflowPrompts(fake.api.sendUserMessage, sentFollowUps)).toEqual(sentFollowUps);
    expect(ctx.ui.notify).not.toHaveBeenCalledWith("Analysis queued as follow-up.", "info");
    expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-event",
      expect.objectContaining({ eventType: "step_skipped", stepType: "debate_rebuttal" }),
    );
    expect(fake.api.appendEntry).toHaveBeenCalledWith("opencandle-user-input", {
      original: "analyze NVDA",
    });
  });

  it("does not duplicate an unconsumed server-written original-input marker", async () => {
    const fake = loadExtension();

    const ctx = {
      isIdle: () => true,
      hasPendingMessages: () => false,
      ui: { notify: vi.fn() },
      sessionManager: {
        getBranch: () => [
          {
            type: "custom",
            customType: "opencandle-user-input",
            data: {
              original: "analyze NVDA",
              attachments: [{ kind: "portfolio", label: "Portfolio" }],
            },
          },
        ],
      },
    };

    const result = await fake.fire("input", { text: "analyze NVDA", source: "interactive" }, ctx);

    expect(result).toMatchObject({ action: "transform" });
    expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-user-input",
      expect.anything(),
    );
  });

  it("records a new original user text after the previous marker has been consumed", async () => {
    const fake = loadExtension();

    const ctx = {
      isIdle: () => true,
      hasPendingMessages: () => false,
      ui: { notify: vi.fn() },
      sessionManager: {
        getBranch: () => [
          { type: "message", message: { role: "user", content: "expanded workflow prompt" } },
          {
            type: "custom",
            customType: "opencandle-user-input",
            data: { original: "analyze NVDA" },
          },
          { type: "message", message: { role: "assistant", content: "analysis" } },
        ],
      },
    };

    const result = await fake.fire("input", { text: "analyze MSFT", source: "interactive" }, ctx);

    expect(result).toMatchObject({ action: "transform" });
    expect(fake.api.appendEntry).toHaveBeenCalledWith("opencandle-user-input", {
      original: "analyze MSFT",
    });
  });

  it("appends the OpenCandle system prompt before agent start", async () => {
    const fake = loadExtension();

    const result = await fake.fire(
      "before_agent_start",
      { prompt: "What is AAPL doing?", systemPrompt: "BASE" },
      {},
    );

    expect(result.systemPrompt).toContain("BASE");
    expect(result.systemPrompt).toContain("OpenCandle");
    expect(result.systemPrompt).not.toMatch(/\bnot financial advice\b/i);
  });

  it("records a per-turn disclaimer entry (non-LLM-context) on final assistant turns", async () => {
    const fake = loadExtension();

    await fake.fire(
      "turn_end",
      {
        turnIndex: 0,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "committal response" }],
          stopReason: "stop",
        },
        toolResults: [],
      },
      {},
    );

    const appendCall = fake.entries("opencandle-disclaimer")[0];
    expect(appendCall).toBeDefined();
    const text = (appendCall as { text: string }).text;
    expect(text.length).toBeGreaterThan(0);
    // MUST NOT go via sendMessage (Pi maps CustomMessage → role:"user" in LLM context).
    const sent = fake.api.sendMessage.mock.calls.find(
      (c) => c[0]?.customType === "opencandle-disclaimer",
    );
    expect(sent).toBeUndefined();
  });

  describe("DCF currency notice at the settle boundary", () => {
    const refusalBranch = [
      {
        type: "message",
        id: "u1",
        parentId: null,
        timestamp: "2026-12-05T12:00:00.000Z",
        message: { role: "user", content: "Run a DCF on TM" },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-05T12:00:01.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "c1", name: "compute_dcf", arguments: { symbol: "TM" } },
          ],
        },
      },
      {
        type: "message",
        id: "t1",
        parentId: "a1",
        timestamp: "2026-12-05T12:00:02.000Z",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "compute_dcf",
          content: [{ type: "text", text: "**TM DCF Valuation**" }],
          details: {
            upside: null,
            currencyRefusal: {
              symbol: "TM",
              statementCurrency: "JPY",
              priceCurrency: "USD",
              reason:
                "London Strategic Edge statements report in JPY and the quote is in USD, and no current JPY→USD exchange rate was available",
              code: "unsupported_currency",
            },
          },
          isError: false,
        },
      },
    ];

    async function settle(outcome: string) {
      const fake = loadExtension();
      // Every settle handler in registration order, as Pi runs them: the
      // overflow retry registers ahead of the notice handler.
      const event = { type: "agent_before_settle", outcome, entries: [], continue: false };
      for (const handler of fake.handlers.get("agent_before_settle") ?? []) {
        await handler(event, { sessionManager: { getBranch: () => refusalBranch } });
      }
      return fake.api.sendMessage.mock.calls.filter(
        ([message]) => message?.customType === DCF_CURRENCY_NOTICE_TYPE,
      );
    }

    it("sends a fixed notice built from the tool's currency refusal", async () => {
      const sent = await settle("completed");
      expect(sent).toHaveLength(1);
      const [message, options] = sent[0];
      expect(message).toMatchObject({
        customType: DCF_CURRENCY_NOTICE_TYPE,
        display: true,
        details: { reason: "dcf_currency_refused" },
      });
      expect(message.content[0].text).toContain("TM");
      expect(options).toEqual({ triggerTurn: false });
    });

    it("sends the notice even when the run ended in an error", async () => {
      expect(await settle("error")).toHaveLength(1);
    });

    it("sends nothing when the user aborted the run", async () => {
      expect(await settle("aborted")).toEqual([]);
    });
  });

  describe("non-live option quote notice at the settle boundary", () => {
    async function afterHoursBranch() {
      const result = (await optionChainToolResult(afterHoursFixture)) as {
        content: unknown;
        details: unknown;
      };
      return [
        {
          type: "message",
          id: "u1",
          parentId: null,
          timestamp: "2026-05-21T02:04:00.000Z",
          message: { role: "user", content: "Quote the AAPL 210 call" },
        },
        {
          type: "message",
          id: "a1",
          parentId: "u1",
          timestamp: "2026-05-21T02:05:00.000Z",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "c1", name: "get_option_chain", arguments: {} }],
          },
        },
        {
          type: "message",
          id: "t1",
          parentId: "a1",
          timestamp: "2026-05-21T02:05:01.000Z",
          message: {
            role: "toolResult",
            toolCallId: "c1",
            toolName: "get_option_chain",
            content: result.content,
            details: result.details,
            isError: false,
          },
        },
      ];
    }

    // Settles once, running every settle handler in order the way Pi does,
    // and returns the option quote notices sent.
    async function settle(outcome: string, laterEntries: unknown[] = [], continued = false) {
      const fake = loadExtension();
      const handlers = fake.handlers.get("agent_before_settle") ?? [];
      expect(handlers.length).toBeGreaterThan(0);
      const branch = [...(await afterHoursBranch()), ...laterEntries];
      for (const handler of handlers) {
        const result = await handler(
          { type: "agent_before_settle", outcome, entries: [], continue: continued },
          { sessionManager: { getBranch: () => branch } },
        );
        // No boundary draft: the notice is persisted once, by sendMessage.
        expect(result).toBeUndefined();
      }
      return fake.api.sendMessage.mock.calls.filter(
        ([message]) => message?.customType === OPTION_QUOTE_NOTICE_TYPE,
      );
    }

    it("sends the fixed notice after a completed single-turn answer", async () => {
      const sent = await settle("completed");
      expect(sent).toHaveLength(1);
      const [message, options] = sent[0];
      expect(message).toMatchObject({ customType: OPTION_QUOTE_NOTICE_TYPE, display: true });
      expect(JSON.stringify(message.content)).toContain("not executable now");
      expect(options).toEqual({ triggerTurn: false });
    });

    it("never sends a second notice once one follows the user message", async () => {
      const notice = {
        type: "custom_message",
        id: "n1",
        parentId: "t1",
        timestamp: "2026-05-21T02:05:02.000Z",
        customType: OPTION_QUOTE_NOTICE_TYPE,
        content: [{ type: "text", text: "Option prices are not executable now." }],
        display: true,
      };
      expect(await settle("completed", [notice])).toEqual([]);
    });

    it("waits when another handler continues the run", async () => {
      expect(await settle("completed", [], true)).toEqual([]);
    });
  });

  it("does not record a disclaimer entry on intermediate tool-use turns", async () => {
    const fake = loadExtension();
    await fake.fire(
      "turn_end",
      {
        turnIndex: 0,
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "x", name: "get_stock_quote", input: {} }],
          stopReason: "toolUse",
        },
        toolResults: [],
      },
      {},
    );

    const appendCall = fake.entries("opencandle-disclaimer")[0];
    expect(appendCall).toBeUndefined();
  });

  describe("memory integration", () => {
    const stateDatabaseFactory = () => initDatabase(":memory:");

    it("provisions native persistence when loaded as a standalone Pi extension", async () => {
      vi.mocked(initDefaultDatabase).mockClear();
      const fake = loadExtension();
      const callsBeforeSessionStart = vi.mocked(initDefaultDatabase).mock.calls.length;

      await fake.startSession();

      expect(vi.mocked(initDefaultDatabase).mock.calls.length).toBe(callsBeforeSessionStart + 1);
    });

    it("records workflow runs after router dispatch", async () => {
      const workflowOutput = {
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [], budget: 10_000 },
        slots: {
          budget: { value: 10_000, source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        reasoning: "",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(workflowOutput),
        stateDatabaseFactory,
      });
      await fake.startSession();

      await fake.sendInput("invest $10k in balanced portfolio");

      // appendEntry should be called with workflow data
      expect(fake.api.appendEntry).toHaveBeenCalledWith(
        "opencandle-workflow",
        expect.objectContaining({ workflow: "portfolio_builder" }),
      );
    });

    it("injects memory context into system prompt after router preference writes", async () => {
      const fallbackOutput = {
        routeKind: "agent_task",
        entities: { symbols: [] },
        slots: {},
        preference_updates: [
          { key: "risk_profile", value: "conservative", confidence: "high", source: "inferred" },
        ],
        missing_required: [],
        reasoning: "",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(fallbackOutput),
        stateDatabaseFactory,
      });
      await fake.startSession();

      // Store a preference via a routed turn
      await fake.sendInput("I'm conservative");

      // Check system prompt includes the preference
      const result = await fake.fire(
        "before_agent_start",
        { prompt: "test", systemPrompt: "BASE" },
        {},
      );
      expect(result.systemPrompt).toContain("risk_profile");
      expect(result.systemPrompt).toContain("conservative");
    });
  });

  describe("saved preferences and the current request", () => {
    async function systemPromptsForPortfolioRequest(text: string, riskSource: string) {
      const database = initDatabase(":memory:");
      new MemoryStorage(database).upsertPreference({
        key: "risk_profile",
        valueJson: JSON.stringify("conservative"),
        confidence: "high",
        source: "inferred",
      });
      const riskProfile = riskSource === "user" ? "aggressive" : "conservative";
      const routed = {
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [], budget: 10_000, riskProfile },
        slots: {
          budget: { value: 10_000, source: "user", confidence: "high" },
          risk_profile: { value: riskProfile, source: riskSource, confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        reasoning: "",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(routed),
        stateDatabaseFactory: () => database,
      });
      await fake.startSession();
      await fake.sendInput(text);

      const prompts: string[] = [];
      // The routed prompt, then a later step of the same workflow run.
      for (const prompt of ["first step", "second step"]) {
        const result = await fake.fire("before_agent_start", { prompt, systemPrompt: "BASE" }, {});
        prompts.push(result.systemPrompt);
      }
      return prompts;
    }

    it("leaves out a saved risk profile the user overrides, for the whole workflow", async () => {
      const prompts = await systemPromptsForPortfolioRequest(
        "build me an aggressive portfolio with $10k",
        "user",
      );
      for (const prompt of prompts) expect(prompt).not.toContain("risk_profile: conservative");
    });

    it("keeps a saved risk profile that the request itself relies on", async () => {
      const prompts = await systemPromptsForPortfolioRequest(
        "build me a portfolio with $10k",
        "preference",
      );
      for (const prompt of prompts) expect(prompt).toContain("risk_profile: conservative");
    });
  });

  describe("router cancellation", () => {
    /** Starts a session whose user presses Stop while the router is answering `output`. */
    async function startCancelledDuringRoute(output: unknown) {
      const database = initDatabase(":memory:");
      const cancellation = createSessionCancellationState();
      const token = startSessionRun(cancellation);
      const fake = loadExtension({
        cancellation,
        routerLlmClient: {
          complete: async () => {
            token.cancel();
            return JSON.stringify(output);
          },
        },
        stateDatabaseFactory: () => database,
      });
      await fake.startSession();
      return { fake, database };
    }

    it("suppresses preference writes and router entries when cancelled during the route await", async () => {
      const fallbackOutput = {
        routeKind: "agent_task",
        entities: { symbols: [] },
        slots: {},
        preference_updates: [
          { key: "risk_profile", value: "conservative", confidence: "high", source: "inferred" },
        ],
        missing_required: [],
        reasoning: "",
      };
      const { fake, database } = await startCancelledDuringRoute(fallbackOutput);

      const result = await fake.sendInput("I'm conservative");

      expect(result).toEqual({ action: "handled" });
      expect(fake.api.appendEntry).toHaveBeenCalledWith(
        "opencandle-run-cancelled",
        expect.objectContaining({ text: "I'm conservative" }),
      );
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith("opencandle-router", expect.anything());
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
        "opencandle-route-context",
        expect.anything(),
      );
      const counts = database.prepare("SELECT COUNT(*) AS n FROM user_preferences").get() as {
        n: number;
      };
      expect(counts.n).toBe(0);
      database.close();
    });

    it("does not dispatch a workflow when cancelled during the route await", async () => {
      const workflowOutput = {
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [], budget: 10_000 },
        slots: { budget: { value: 10_000, source: "user", confidence: "high" } },
        preference_updates: [],
        missing_required: [],
        reasoning: "",
      };
      const { fake, database } = await startCancelledDuringRoute(workflowOutput);

      const result = await fake.sendInput("invest $10k in balanced portfolio");

      expect(result).toEqual({ action: "handled" });
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
        "opencandle-workflow",
        expect.anything(),
      );
      database.close();
    });

    it("does not start the analyst workflow when cancelled during the ticker lookup", async () => {
      const database = initDatabase(":memory:");
      const cancellation = createSessionCancellationState();
      const token = startSessionRun(cancellation);
      const search = exactSymbolSearch(["NVDA"]);
      const fake = loadExtension({
        cancellation,
        symbolSearch: async (query) => {
          token.cancel();
          return search(query);
        },
        stateDatabaseFactory: () => database,
      });
      await fake.startSession();

      const result = await fake.sendInput("analyze nvda");

      expect(result).toEqual({ action: "handled" });
      expect(fake.api.appendEntry).toHaveBeenCalledWith(
        "opencandle-run-cancelled",
        expect.objectContaining({ text: "analyze nvda" }),
      );
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
        "opencandle-workflow",
        expect.anything(),
      );
      database.close();
    });

    it("forwards the run AbortSignal so Stop closes a held router request", async () => {
      const database = initDatabase(":memory:");
      const cancellation = createSessionCancellationState();
      const token = startSessionRun(cancellation);
      let observedSignal: AbortSignal | undefined;
      let closedByAbort = false;
      const routerLlmClient: RouterLlmClient = {
        complete: (_prompt, signal) => {
          observedSignal = signal;
          return new Promise<string>((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => {
                closedByAbort = true;
                reject(Object.assign(new Error("router request aborted"), { name: "AbortError" }));
              },
              { once: true },
            );
          });
        },
      };
      const fake = loadExtension({
        cancellation,
        routerLlmClient,
        stateDatabaseFactory: () => database,
      });
      await fake.startSession();

      const pending = fake.sendInput("close the held router");

      // Stop must propagate to the held transport, not just flip a flag.
      token.cancel();
      const result = await pending;

      expect(observedSignal).toBe(token.signal);
      expect(closedByAbort).toBe(true);
      expect(result).toEqual({ action: "handled" });
      expect(fake.api.appendEntry).toHaveBeenCalledWith(
        "opencandle-run-cancelled",
        expect.objectContaining({ text: "close the held router" }),
      );
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith("opencandle-router", expect.anything());
      database.close();
    });

    it("does not dispatch a compare workflow when Stop lands during ticker preflight", async () => {
      const database = initDatabase(":memory:");
      const cancellation = createSessionCancellationState();
      const token = startSessionRun(cancellation);
      const held = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const compareOutput = {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["AAPL", "MSFT"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "compare requested assets",
      };
      let coordinator: SessionCoordinator | undefined;
      const fake = loadExtension({
        cancellation,
        routerLlmClient: routerReply(compareOutput),
        onCoordinatorCreated: (created) => {
          coordinator = created;
        },
        symbolSearch: async (query: string) => {
          started.resolve();
          await held.promise;
          return exactSymbolSearch(["AAPL", "MSFT"])(query);
        },
        stateDatabaseFactory: () => database,
      });
      await fake.startSession();

      const pending = fake.sendInput("compare AAPL and MSFT");

      // Stop lands while the ticker preflight is still awaiting the resolver.
      await started.promise;
      token.cancel();
      held.resolve();
      const result = await pending;

      expect(result).toEqual({ action: "handled" });
      // The workflow must never have been started after Stop, even though the
      // outer post-await guard already returns handled.
      expect(coordinator?.getActiveWorkflowType()).toBeUndefined();
      expect(fake.api.appendEntry).toHaveBeenCalledWith(
        "opencandle-run-cancelled",
        expect.objectContaining({ text: "compare AAPL and MSFT" }),
      );
      database.close();
    });
  });

  it("cancels stale follow-ups when a newer workflow starts", async () => {
    const fake = loadExtension();

    let idle = false;
    setTimeout(() => {
      idle = true;
    }, 5);
    const ctx = {
      isIdle: () => idle,
      hasPendingMessages: () => false,
      ui: { notify: vi.fn() },
    };

    const firstResult = await fake.fire(
      "input",
      { text: "analyze NVDA", source: "interactive" },
      ctx,
    );
    const secondResult = await fake.fire(
      "input",
      { text: "analyze AAPL", source: "interactive" },
      ctx,
    );

    await vi.runAllTimersAsync();

    const calls = fake.api.sendUserMessage.mock.calls.map((call) => call[0]);
    expect(firstResult).toEqual({
      action: "transform",
      text: comprehensiveAnalysisPrompts("NVDA")[0],
    });
    expect(secondResult).toEqual({
      action: "transform",
      text: comprehensiveAnalysisPrompts("AAPL")[0],
    });
    // The NVDA follow-ups should have been cancelled
    expect(calls).not.toContain(comprehensiveAnalysisPrompts("NVDA")[1]);
    // The AAPL follow-ups should proceed
    expect(calls).toContain(comprehensiveAnalysisPrompts("AAPL")[1]);
  });

  describe("llm router mode dispatch signal", () => {
    // Regression guard: in llm mode, when the router dispatches a workflow,
    // the input handler MUST transform the current prompt into the first
    // workflow prompt so Pi does not also forward the original user turn.
    // Fallback turns, by contrast, MUST return undefined so the main agent
    // runs on the user turn under the router-supplied fallback context.

    beforeEach(() => {
      vi.stubEnv("OPENCANDLE_ROUTER_MODE", "llm");
      resetConfigCache();
    });

    const fallbackOutput: RouterOutput = {
      routeKind: "agent_task",
      entities: { symbols: ["ASTS"], timeHorizon: "6mo" },
      slots: {
        symbols: { value: ["ASTS"], source: "user", confidence: "high" },
        timeHorizon: { value: "6mo", source: "user", confidence: "high" },
      },
      preference_updates: [],
      missing_required: [],
      reasoning: "",
    };

    it("dispatches portfolio workflows using budget supplied only by router slots", async () => {
      const slotOnlyBudgetOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "portfolio_builder",
        entities: { symbols: [] },
        slots: {
          budget: { value: 25_000, source: "preference", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "saved profile supplies budget",
      };
      const fake = loadExtension({ routerLlmClient: routerReply(slotOnlyBudgetOutput) });

      await fake.startSession();

      const result = await fake.sendInput("build me a portfolio like before");

      expect(result).toEqual(expect.objectContaining({ action: "transform" }));
      expect(result.text).toContain("Budget: $25,000");
      expect(result.text).toContain("From saved preferences: budget");
    });

    it("dispatches options workflows using a symbol supplied only by router slots", async () => {
      const slotOnlySymbolOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "options_screener",
        entities: { symbols: [], direction: "bullish" },
        slots: {
          symbol: { value: "msft", source: "prior_context", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "prior context supplies the underlying",
      };
      const fake = loadExtension({ routerLlmClient: routerReply(slotOnlySymbolOutput) });

      await fake.startSession();

      const result = await fake.sendInput("what about calls now?");

      expect(result).toEqual(expect.objectContaining({ action: "transform" }));
      expect(result.text).toContain("Screen and rank options contracts for MSFT");
      expect(result.text).toContain("From prior context: symbol");
    });

    it("lists slot-only budget and max premium with their values in the options assumptions", async () => {
      const fake = loadExtension({
        routerLlmClient: routerReply({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AAPL"], direction: "bullish", maxPremium: 300 },
          slots: {
            symbol: { value: "AAPL", source: "user", confidence: "high" },
            symbols: { value: ["AAPL"], source: "user", confidence: "high" },
            budget: { value: 500, source: "user", confidence: "high" },
          },
          preference_updates: [],
          missing_required: [],
          tool_bundles: [],
          diagnostics: [],
          reasoning: "options screen with a premium cap",
        }),
      });
      await fake.startSession();

      const result = await fake.sendInput("AAPL calls please");

      const userSpecified = /User-specified: (.*)/.exec(result.text)?.[1] ?? "";
      expect(userSpecified).toContain("budget ($500)");
      expect(userSpecified).toContain("max premium ($300)");
      expect(result.text).not.toContain("(undefined)");
    });

    it("dispatches compare workflows using symbols supplied only by router slots", async () => {
      const slotOnlySymbolsOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: [] },
        slots: {
          symbols: { value: ["spy", "qqq"], source: "memory", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "memory supplies comparison set",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(slotOnlySymbolsOutput),
        symbolSearch: exactSymbolSearch(["SPY", "QQQ"]),
      });

      await fake.startSession();

      const result = await fake.sendInput("compare them side by side");

      expect(result).toEqual(expect.objectContaining({ action: "transform" }));
      expect(result.text).toContain("Compare these assets side by side: SPY, QQQ");
      expect(result.text).toContain("From memory: symbols");
    });

    it("starts the analyst workflow for a lowercase word only when it is a listed ticker", async () => {
      const client = routerReply({
        routeKind: "agent_task",
        workflow: "single_asset_analysis",
        entities: { symbols: ["AAPL"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        tool_bundles: ["core_market"],
        diagnostics: [],
        reasoning: "company name",
      });
      const fake = loadExtension({
        routerLlmClient: client,
        symbolSearch: exactSymbolSearch(["AAPL", "NVDA"]),
      });
      await fake.startSession();
      const startedAnalyses = () =>
        fake.api.appendEntry.mock.calls
          .filter(([, data]) => data?.workflow === "comprehensive_analysis")
          .map(([, data]) => data.resolvedSlots.symbol);

      expect(await fake.sendInput("analyze apple")).toBeUndefined();
      expect(startedAnalyses()).toEqual([]);

      const result = await fake.sendInput("analyze nvda");
      expect(result).toEqual({
        action: "transform",
        text: comprehensiveAnalysisPrompts("NVDA")[0],
      });
      expect(startedAnalyses()).toEqual(["NVDA"]);
    });

    it("preflights compare workflow symbols before dispatch", async () => {
      const compareOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["AAPL", "XXFAKEXX", "MSFT"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "compare requested assets",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(compareOutput),
        symbolSearch: exactSymbolSearch(["AAPL", "MSFT"]),
      });

      await fake.startSession();

      const result = await fake.sendInput("compare AAPL, XXFAKEXX, MSFT");

      expect(result).toEqual(expect.objectContaining({ action: "transform" }));
      expect(result.text).toContain("[Pre-flight: dropped 1 unknown symbol - XXFAKEXX");
      expect(result.text).toContain("Compare these assets side by side: AAPL, MSFT");
      expect(result.text).not.toContain("AAPL, XXFAKEXX, MSFT");

      const call = fake.entries("opencandle-symbol-preflight-dropped")[0];
      expect(call).toBeDefined();
      expect(call).toMatchObject({
        symbol: "XXFAKEXX",
        reason: "no matching ticker found via resolver search",
      });
    });

    it("aborts compare workflow dispatch when preflight leaves too few symbols", async () => {
      const compareOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["ZZZBAD", "XXFAKEXX"] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "compare requested assets",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(compareOutput),
        symbolSearch: exactSymbolSearch([]),
      });

      await fake.startSession();

      const result = await fake.sendInput("compare ZZZBAD and XXFAKEXX");

      expect(result).toBeUndefined();
      const call = fake.entries("opencandle-workflow-aborted")[0];
      expect(call).toBeDefined();
      expect(call).toMatchObject({
        reason: "preflight-insufficient-symbols",
      });
      const promptResult = await fake.fire(
        "before_agent_start",
        { prompt: "test", systemPrompt: "BASE" },
        {},
      );
      expect(promptResult.systemPrompt).toContain("Fallback Playbook");
      expect(promptResult.systemPrompt).toContain(
        "ticker preflight left fewer than two valid symbols",
      );
      expect(promptResult.systemPrompt).not.toContain("compare_assets");
    });

    it("returns undefined for fallback turns so the main agent runs", async () => {
      const fake = loadExtension({ routerLlmClient: routerReply(fallbackOutput) });

      await fake.startSession();

      const result = await fake.sendInput("Give me entry levels on ASTS for a 6 month horizon");

      expect(result).toBeUndefined();
    });

    it("does not record pass-through turns as finance workflow history", async () => {
      const passThroughOutput: RouterOutput = {
        routeKind: "pass_through",
        entities: { symbols: [] },
        slots: {},
        preference_updates: [],
        missing_required: [],
        reasoning: "non-finance request",
        tool_bundles: [],
        diagnostics: [],
      };
      const recordSpy = vi.spyOn(SessionCoordinator.prototype, "recordWorkflowRun");
      const fake = loadExtension({ routerLlmClient: routerReply(passThroughOutput) });

      await fake.startSession();

      const result = await fake.sendInput("write a haiku");

      expect(result).toBeUndefined();
      expect(recordSpy).not.toHaveBeenCalled();
    });

    it("logs dropped medium/low-confidence preferences even when no storage is available", async () => {
      // Regression guard: observability must not silently drop when storage
      // is absent — task 8.2 logs `opencandle-router-prefs-dropped` on any
      // path where a low/medium-confidence extraction would have been skipped.
      const outputWithDrops: RouterOutput = {
        ...fallbackOutput,
        preference_updates: [
          { key: "risk_profile", value: "aggressive", confidence: "medium", source: "inferred" },
        ],
      };
      const fake = loadExtension({ routerLlmClient: routerReply(outputWithDrops) });
      // Deliberately skip session_start — storage stays null.

      await fake.sendInput("maybe aggressive");

      const call = fake.entries("opencandle-router-prefs-dropped")[0];
      expect(call).toBeDefined();
      expect((call as { dropped: unknown[] }).dropped).toHaveLength(1);
    });

    it("logs dropped LLM symbols and does not reintroduce them from router slots", async () => {
      const symbolDropOutput: RouterOutput = {
        routeKind: "workflow_dispatch",
        workflow: "compare_assets",
        entities: { symbols: ["IV", "ASTS"] },
        slots: {
          symbols: { value: ["IV", "ASTS"], source: "user", confidence: "high" },
        },
        preference_updates: [],
        missing_required: [],
        tool_bundles: [],
        diagnostics: [],
        reasoning: "compare assets",
      };
      const fake = loadExtension({
        routerLlmClient: routerReply(symbolDropOutput),
        symbolSearch: exactSymbolSearch(["IV", "ASTS"]),
      });

      await fake.startSession();

      const result = await fake.sendInput("Compare these assets: IV, ASTS");

      expect(result).toBeUndefined();
      expect(fake.api.appendEntry).not.toHaveBeenCalledWith(
        "opencandle-workflow",
        expect.objectContaining({ symbols: ["IV", "ASTS"] }),
      );
      const drop = fake.entries("opencandle-symbol-dropped")[0];
      expect(drop).toMatchObject({
        token: "IV",
        reason: "no positive ticker signal",
        source: "llm",
      });
    });
  });

  describe("soft-degradation accumulator wiring", () => {
    const SOFT_DEGRADED_TAG_BRAVE =
      '[OPENCANDLE_SOFT_DEGRADED provider=brave fallback=ddg remediation="run /connect search to enable Brave"]';
    const SOFT_DEGRADED_TAG_EXA =
      '[OPENCANDLE_SOFT_DEGRADED provider=exa fallback=keyless-mcp remediation="run /connect search to enable Exa"]';

    function toolResultEvent(text: string) {
      return {
        type: "tool_result" as const,
        toolCallId: "call-1",
        toolName: "web_search",
        content: [{ type: "text" as const, text }],
      };
    }

    it("flushes the combined annotation via appendEntry on turn_end", async () => {
      // 11.2 — after at least one soft-degraded tag this turn, the turn_end
      // handler should emit a single `opencandle-turn-gap` entry containing
      // a newline-joined list of [OPENCANDLE_SKIPPED ...] tags (one per
      // distinct provider recorded). Nothing is emitted when the accumulator
      // is empty.
      const fake = loadExtension();

      const ctx = { ui: { notify: vi.fn() } };
      // Soft-degraded results pass through unchanged and prompt nobody.
      expect(
        await fake.fire("tool_result", toolResultEvent(SOFT_DEGRADED_TAG_BRAVE), ctx),
      ).toBeUndefined();
      expect(fake.api.sendUserMessage).not.toHaveBeenCalled();
      await fake.fire("tool_result", toolResultEvent(SOFT_DEGRADED_TAG_EXA), ctx);

      fake.api.appendEntry.mockClear();
      await fake.fire("turn_end", { turnIndex: 0, message: {}, toolResults: [] }, ctx);

      expect(fake.api.appendEntry).toHaveBeenCalledTimes(1);
      const [customType, payload] = fake.api.appendEntry.mock.calls[0];
      expect(customType).toBe("opencandle-turn-gap");
      expect(payload.annotation).toContain("[OPENCANDLE_SKIPPED");
      expect(payload.annotation).toContain("provider=brave");
      expect(payload.annotation).toContain("provider=exa");
    });

    it("records every distinct soft-degraded provider from one multi-line tool result", async () => {
      // Regression: one tool result may carry a soft-degraded line per provider
      // (Brave and Exa both unconfigured). buildSoftDegradedPrefix joins them
      // with a single newline and then a blank line before the body, so the
      // recording pass must parse each contiguous leading tag line, not only
      // the first tag in the block.
      const fake = loadExtension();

      const ctx = { ui: { notify: vi.fn() } };
      await fake.fire(
        "tool_result",
        toolResultEvent(`${SOFT_DEGRADED_TAG_BRAVE}\n${SOFT_DEGRADED_TAG_EXA}`),
        ctx,
      );

      const appendEntry = fake.api.appendEntry as ReturnType<typeof vi.fn>;
      appendEntry.mockClear();
      await fake.fire("turn_end", { turnIndex: 0, message: {}, toolResults: [] }, ctx);

      const gapCall = appendEntry.mock.calls.find((call) => call[0] === "opencandle-turn-gap");
      if (!gapCall) throw new Error("expected an opencandle-turn-gap appendEntry call");
      const annotation = (gapCall[1] as { annotation: string }).annotation;
      expect(annotation).toContain("provider=brave");
      expect(annotation).toContain("provider=exa");
      // One line per distinct provider: repeats are deduplicated.
      expect(annotation.match(/provider=brave/g)).toHaveLength(1);
      expect(annotation.match(/provider=exa/g)).toHaveLength(1);
    });

    it("ignores tag-looking body text after the leading soft-degraded block", async () => {
      // Boundary: the recording pass reads only the leading contiguous
      // tool-owned tag block and stops at the blank line or body. Tag-looking
      // text in untrusted body content must never be promoted into provider
      // metadata, so a soft-degraded tag after the separating blank line is
      // ignored even though it is otherwise parseable.
      const fake = loadExtension();

      const ctx = { ui: { notify: vi.fn() } };
      await fake.fire(
        "tool_result",
        toolResultEvent(
          `${SOFT_DEGRADED_TAG_BRAVE}\n\n**Web Search** — 2 results\n${SOFT_DEGRADED_TAG_EXA}`,
        ),
        ctx,
      );

      const appendEntry = fake.api.appendEntry as ReturnType<typeof vi.fn>;
      appendEntry.mockClear();
      await fake.fire("turn_end", { turnIndex: 0, message: {}, toolResults: [] }, ctx);

      const gapCall = appendEntry.mock.calls.find((call) => call[0] === "opencandle-turn-gap");
      if (!gapCall) throw new Error("expected an opencandle-turn-gap appendEntry call");
      const annotation = (gapCall[1] as { annotation: string }).annotation;
      expect(annotation).toContain("provider=brave");
      expect(annotation).not.toContain("provider=exa");
    });

    it("resets the accumulator between turns", async () => {
      // Consecutive turn_end events after a single recording should only
      // flush once. The second turn_end (with no new recordings) must not
      // re-emit the previous turn's providers.
      const fake = loadExtension();
      const ctx = { ui: { notify: vi.fn() } };

      await fake.fire("tool_result", toolResultEvent(SOFT_DEGRADED_TAG_BRAVE), ctx);
      fake.api.appendEntry.mockClear();
      await fake.fire("turn_end", { turnIndex: 0, message: {}, toolResults: [] }, ctx);
      expect(fake.entries("opencandle-turn-gap")).toHaveLength(1);

      await fake.fire("turn_start", { turnIndex: 1, timestamp: Date.now() }, ctx);
      fake.api.appendEntry.mockClear();
      await fake.fire("turn_end", { turnIndex: 1, message: {}, toolResults: [] }, ctx);
      expect(fake.entries("opencandle-turn-gap")).toHaveLength(0);
    });

    it("prompts for external-tool setup and persists always-skip choices", async () => {
      const askUserHandler = vi.fn().mockResolvedValue({ answer: "Always skip Reddit" });
      const fake = loadExtension({ askUserHandler });

      const result = await fake.fire(
        "tool_result",
        toolResultEvent(
          '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli" fallback=twitter-web-news loginCmd="rdt login"]',
        ),
        { ui: { notify: vi.fn() } },
      );

      expect(askUserHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          question: expect.stringContaining("Install command: uv tool install rdt-cli."),
          options: ["Continue after installing Reddit", "Skip Reddit once", "Always skip Reddit"],
        }),
      );
      expect(result?.content[0]?.text).toContain("[OPENCANDLE_SKIPPED provider=reddit");
      expect(result?.content[0]?.text).toContain("silenced=true");
      expect(loadOnboardingState().providers.reddit?.status).toBe("never_ask");
    });

    it("gives hosted users provider-settings instructions instead of a dead connect flow", async () => {
      const askUserHandler = vi
        .fn()
        .mockResolvedValue({ answer: "Show provider setup instructions" });
      const fake = loadExtension({ askUserHandler });
      const input = vi.fn();

      const result = await fake.fire(
        "tool_result",
        toolResultEvent(
          '[OPENCANDLE_CREDENTIAL_REQUIRED provider=alpha_vantage reason=missing unlocks="fundamentals" fallback=none]',
        ),
        { hasUI: false, ui: { input, notify: vi.fn() } },
      );

      expect(askUserHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.arrayContaining(["Show provider setup instructions"]),
        }),
      );
      expect(input).not.toHaveBeenCalled();
      expect(result?.content[0]?.text).toContain("Providers settings");
    });

    it("keeps inline provider connection available in an interactive Pi UI", async () => {
      const askUserHandler = vi
        .fn()
        .mockResolvedValue({ answer: "Continue without Alpha Vantage for this run" });
      const fake = loadExtension({ askUserHandler });

      await fake.fire(
        "tool_result",
        toolResultEvent(
          '[OPENCANDLE_CREDENTIAL_REQUIRED provider=alpha_vantage reason=missing unlocks="fundamentals" fallback=none]',
        ),
        { hasUI: true, ui: { input: vi.fn(), notify: vi.fn() } },
      );

      expect(askUserHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.arrayContaining([expect.stringMatching(/^Connect now/)]),
        }),
      );
    });

    describe("hard-provider prompt cap", () => {
      const ALPHA_VANTAGE_TAG =
        '[OPENCANDLE_CREDENTIAL_REQUIRED provider=alpha_vantage reason=missing unlocks="fundamentals" fallback=none]';
      const FRED_TAG =
        '[OPENCANDLE_CREDENTIAL_REQUIRED provider=fred reason=missing unlocks="macro" fallback=none]';

      function setup() {
        const askUserHandler = vi.fn().mockResolvedValue({ answer: "Continue without it" });
        const fake = loadExtension({ askUserHandler });
        const ctx = {
          hasUI: false,
          isIdle: () => true,
          ui: { notify: vi.fn() },
          sessionManager: { getBranch: () => [], getEntries: () => [] },
        };
        const emit = async (name: string, event: unknown) => {
          for (const handler of fake.handlers.get(name) ?? []) await handler(event, ctx);
        };
        // Pi fires turn_start before every model request, not once per prompt.
        const toolRound = async (tag: string) => {
          await emit("turn_start", { turnIndex: 0, timestamp: 0 });
          await emit("tool_result", toolResultEvent(tag));
        };
        return { askUserHandler, fake, ctx, emit, toolRound };
      }

      it("prompts once across the model rounds and step prompts of one request", async () => {
        const { askUserHandler, emit, toolRound } = setup();

        await toolRound(ALPHA_VANTAGE_TAG);
        await emit("input", { type: "input", text: "next workflow step", source: "extension" });
        await toolRound(FRED_TAG);

        expect(askUserHandler).toHaveBeenCalledTimes(1);
      });

      it("allows a new prompt after the user's next message", async () => {
        const { askUserHandler, emit, toolRound } = setup();

        await toolRound(ALPHA_VANTAGE_TAG);
        await emit("input", {
          type: "input",
          text: "what is the fed doing",
          source: "interactive",
        });
        await toolRound(FRED_TAG);

        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });

      it("allows a new prompt after /analyze, which Pi runs without an input event", async () => {
        const { askUserHandler, fake, ctx, toolRound } = setup();

        await toolRound(ALPHA_VANTAGE_TAG);
        await fake.commands.get("analyze")!.handler("NVDA", ctx);
        await toolRound(FRED_TAG);

        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });
    });

    it.each([
      [
        "Never ask again",
        "fred",
        '[OPENCANDLE_CREDENTIAL_REQUIRED provider=fred reason=missing unlocks="macro" fallback=none]',
        "never_ask",
      ],
      [
        "Snooze 7 days",
        "fred",
        '[OPENCANDLE_CREDENTIAL_REQUIRED provider=fred reason=missing unlocks="macro" fallback=none]',
        "snoozed",
      ],
      [
        "Always skip Reddit",
        "reddit",
        '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli" fallback=none]',
        "never_ask",
      ],
    ] as const)(
      "keeps a choice saved while the '%s' prompt was open",
      async (answer, provider, tag, status) => {
        const askUserHandler = vi.fn(async () => {
          saveOnboardingState(markProviderNeverAsk(loadOnboardingState(), "twitter"));
          return { answer };
        });
        const fake = loadExtension({ askUserHandler });

        await fake.fire("tool_result", toolResultEvent(tag), {
          ui: { notify: vi.fn() },
        });

        const { providers } = loadOnboardingState();
        expect(providers[provider]?.status).toBe(status);
        expect(providers.twitter?.status).toBe("never_ask");
      },
    );

    it.each([
      ["Skip Reddit once", 1],
      ["Continue after installing Reddit", 2],
    ])("after '%s', repeated external-tool tags prompt %i time(s)", async (answer, prompts) => {
      const askUserHandler = vi.fn().mockResolvedValue({ answer });
      const fake = loadExtension({ askUserHandler });
      const event = toolResultEvent(
        '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli" fallback=twitter-web-news loginCmd="rdt login"]',
      );
      const ctx = { ui: { notify: vi.fn() } };

      await fake.fire("tool_result", event, ctx);
      const second = await fake.fire("tool_result", event, ctx);

      expect(askUserHandler).toHaveBeenCalledTimes(prompts);
      if (prompts === 1) {
        expect(second?.content[0]?.text).toContain("[OPENCANDLE_SKIPPED provider=reddit");
        expect(second?.content[0]?.text).not.toContain("silenced=true");
      }
    });

    it("asks an external-tool tag's question again when Stop dismissed it", async () => {
      const controller = new AbortController();
      const askUserHandler = vi.fn(async () => {
        controller.abort();
        return { cancelled: true };
      });
      const fake = loadExtension({ askUserHandler });
      const event = toolResultEvent(
        '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli" fallback=twitter-web-news loginCmd="rdt login"]',
      );

      await fake.fire("tool_result", event, { ui: { notify: vi.fn() }, signal: controller.signal });
      await fake.fire("tool_result", event, { ui: { notify: vi.fn() } });

      expect(askUserHandler).toHaveBeenCalledTimes(2);
    });

    describe("setup prompts asked inside the sentiment tools", () => {
      beforeEach(() => {
        vi.useRealTimers();
        vi.spyOn(rateLimiter, "acquire").mockResolvedValue(undefined);
        const missing = async () => {
          throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
        };
        setRdtCommandRunnerForTests(missing);
        setTwitterCliCommandRunnerForTests(missing);
      });

      afterEach(() => {
        resetRdtCommandRunnerForTests();
        resetTwitterCliCommandRunnerForTests();
      });

      function setup(answer: (question: string) => string | Promise<string>) {
        const askUserHandler = vi.fn(async ({ question }: { question: string }) => ({
          answer: await answer(question),
        }));
        const fake = loadExtension({ askUserHandler });
        const ctx = { hasUI: false, ui: { notify: vi.fn() } };
        const run = async (name: string, signal?: AbortSignal): Promise<string> => {
          const tool = fake.tools.find((candidate) => candidate.name === name);
          const result = await tool.execute("call", { query: "AAPL" }, signal, undefined, ctx);
          return result.content[0].text;
        };
        return { askUserHandler, fake, run };
      }

      const startSession = (fake: ReturnType<typeof loadExtension>, sessionId: string) =>
        fake.startSession(sessionId);

      const TOOLS = [
        ["get_reddit_sentiment", "reddit", "Reddit"],
        ["get_twitter_sentiment", "twitter", "X/Twitter"],
      ] as const;

      it.each(TOOLS)("%s asks once per session after a one-time skip", async (name, id, label) => {
        const { askUserHandler, fake, run } = setup(() => `Skip ${label} once`);

        await run(name);
        const second = await run(name);

        expect(askUserHandler).toHaveBeenCalledTimes(1);
        expect(second).toContain(`[OPENCANDLE_SKIPPED provider=${id}`);
        expect(second).not.toContain("silenced=true");
        expect(second).toContain("chose to skip");

        await startSession(fake, `next-session-${id}`);
        await run(name);
        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });

      // The GUI builds a new agent session for every message in a reopened chat.
      it.each(TOOLS)(
        "%s keeps a skip when the chat's session is rebuilt",
        async (name, id, label) => {
          const answer = () => `Skip ${label} once`;
          const [first, rebuilt, otherChat] = [setup(answer), setup(answer), setup(answer)];
          await startSession(first.fake, `chat-${id}`);
          await startSession(rebuilt.fake, `chat-${id}`);
          await startSession(otherChat.fake, `other-chat-${id}`);

          await first.run(name);
          await rebuilt.run(name);
          await otherChat.run(name);

          expect(first.askUserHandler).toHaveBeenCalledTimes(1);
          expect(rebuilt.askUserHandler).not.toHaveBeenCalled();
          expect(otherChat.askUserHandler).toHaveBeenCalledTimes(1);
        },
      );

      it.each(TOOLS)("%s may ask again after 'Continue'", async (name, _id, label) => {
        const { askUserHandler, run } = setup(() => `Continue after installing ${label}`);

        await run(name);
        await run(name);

        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });

      it.each(TOOLS)(
        "%s may ask again after 'Always skip' is reversed",
        async (name, _id, label) => {
          const { askUserHandler, run } = setup(() => `Always skip ${label}`);

          await run(name);
          await run(name);
          expect(askUserHandler).toHaveBeenCalledTimes(1);

          saveOnboardingState({ ...loadOnboardingState(), providers: {} });
          await run(name);
          expect(askUserHandler).toHaveBeenCalledTimes(2);
        },
      );

      it.each(TOOLS)("parallel %s calls share one question", async (name, id, label) => {
        const { askUserHandler, run } = setup(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return `Skip ${label} once`;
        });

        const texts = await Promise.all([run(name), run(name)]);

        expect(askUserHandler).toHaveBeenCalledTimes(1);
        for (const text of texts) expect(text).toContain(`[OPENCANDLE_SKIPPED provider=${id}`);
      });

      it.each(TOOLS)("%s asks again when Stop dismissed the question", async (name, _id, label) => {
        const controller = new AbortController();
        const { askUserHandler, run } = setup(() => {
          controller.abort();
          return `Skip ${label} once`;
        });

        await run(name, controller.signal);
        await run(name);

        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });

      it("the sentiment summary honours skips from the single-source tools", async () => {
        const { askUserHandler, run } = setup((question) =>
          question.startsWith("Reddit") ? "Skip Reddit once" : "Skip X/Twitter once",
        );
        vi.spyOn(globalThis, "fetch").mockImplementation(
          async () => new Response("", { status: 404 }),
        );

        await run("get_reddit_sentiment");
        await run("get_twitter_sentiment");
        await run("get_sentiment_summary");

        expect(askUserHandler).toHaveBeenCalledTimes(2);
      });
    });

    it("uses the requested external-tool provider in continue responses", async () => {
      const askUserHandler = vi
        .fn()
        .mockResolvedValue({ answer: "Continue after logging in to X/Twitter" });
      const fake = loadExtension({ askUserHandler });

      const result = await fake.fire(
        "tool_result",
        toolResultEvent(
          '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=twitter reason=session_missing installCmd="uv tool install twitter-cli" fallback=reddit-web-news loginCmd="log into x.com in a supported browser"]',
        ),
        { ui: { notify: vi.fn() } },
      );

      expect(result?.content[0]?.text).toContain("[OPENCANDLE_CONNECTED provider=twitter]");
      expect(result?.content[0]?.text).toContain("Re-run the original X / Twitter request now");
    });

    it("honors saved always-skip choices before prompting for external tools", async () => {
      saveOnboardingState(markProviderNeverAsk({ version: 2, providers: {} }, "reddit"));
      const askUserHandler = vi.fn();
      const fake = loadExtension({ askUserHandler });

      const result = await fake.fire(
        "tool_result",
        toolResultEvent(
          '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli" fallback=twitter-web-news loginCmd="rdt login"]',
        ),
        { ui: { notify: vi.fn() } },
      );

      expect(askUserHandler).not.toHaveBeenCalled();
      expect(result?.content[0]?.text).toContain("[OPENCANDLE_SKIPPED provider=reddit");
      expect(result?.content[0]?.text).toContain("silenced=true");
      expect(result?.content[0]?.text).toContain("previously asked not to be reminded");
    });
  });

  describe("llm session titles", () => {
    function chatBranch(userText = "what does a covered call actually do") {
      return [
        { type: "message", message: { role: "user", content: userText } },
        {
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "A covered call sells upside above the strike..." }],
            stopReason: "stop",
          },
        },
      ];
    }

    function titleCtx(branch: unknown[]) {
      return {
        hasUI: false,
        ui: { notify: vi.fn() },
        sessionManager: {
          getSessionId: () => "title-session",
          getBranch: () => branch,
        },
      };
    }

    const finalAssistantTurnEnd = {
      turnIndex: 0,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "A covered call sells upside above the strike..." }],
        stopReason: "stop",
      },
      toolResults: [],
    };

    /** Starts a titled session on `branch` and ends its turn `turns` times. */
    async function endTitledTurn({
      completion = "Covered Call Mechanics Explained",
      branch = chatBranch() as unknown[],
      currentName,
      event = finalAssistantTurnEnd as object,
      turns = 1,
    }: {
      completion?: string | Error;
      branch?: unknown[];
      currentName?: string;
      event?: object;
      turns?: number;
    } = {}) {
      const titleCompletion = vi.fn(async (_prompt: string) => {
        if (completion instanceof Error) throw completion;
        return completion;
      });
      const fake = loadExtension({ titleCompletion });
      fake.api.getSessionName.mockReturnValue(currentName);
      const ctx = titleCtx(branch);
      await fake.fire("session_start", {}, ctx);
      for (let turn = 0; turn < turns; turn += 1) {
        for (const handler of fake.handlers.get("turn_end") ?? []) await handler(event, ctx);
      }
      return { fake, titleCompletion };
    }

    it("sets a summarized session name after the first completed exchange", async () => {
      const { fake, titleCompletion } = await endTitledTurn();

      expect(titleCompletion).toHaveBeenCalledTimes(1);
      expect(titleCompletion.mock.calls[0]![0]).toContain("what does a covered call actually do");
      expect(fake.api.setSessionName).toHaveBeenCalledWith("Covered Call Mechanics Explained");
    });

    it("titles from the completed answer before the branch snapshot contains it", async () => {
      const { fake, titleCompletion } = await endTitledTurn({ branch: chatBranch().slice(0, 1) });

      expect(titleCompletion.mock.calls[0]![0]).toContain(
        "A covered call sells upside above the strike...",
      );
      expect(fake.api.setSessionName).toHaveBeenCalledWith("Covered Call Mechanics Explained");
    });

    it.each([false, true])(
      "keeps the placeholder for an empty exchange with user=%s",
      async (hasUser) => {
        const { fake, titleCompletion } = await endTitledTurn({
          completion: "Invented Session Title",
          branch: hasUser ? chatBranch().slice(0, 1) : [],
          event: {
            ...finalAssistantTurnEnd,
            message: { ...finalAssistantTurnEnd.message, content: [] },
          },
        });

        expect(titleCompletion).not.toHaveBeenCalled();
        expect(fake.api.setSessionName).not.toHaveBeenCalled();
      },
    );

    it("prefers the opencandle-user-input original over the expanded first user message", async () => {
      const branch = [
        {
          type: "custom",
          customType: "opencandle-user-input",
          data: { original: "analyze NVDA" },
        },
        { type: "message", message: { role: "user", content: "Expanded workflow prompt..." } },
        {
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "NVDA analysis..." }],
            stopReason: "stop",
          },
        },
      ];
      const { fake, titleCompletion } = await endTitledTurn({
        completion: "Nvidia Deep Dive Session",
        branch,
      });

      expect(titleCompletion.mock.calls[0]![0]).toContain("analyze NVDA");
      expect(titleCompletion.mock.calls[0]![0]).not.toContain("Expanded workflow prompt");
      expect(fake.api.setSessionName).toHaveBeenCalledWith("Nvidia Deep Dive Session");
    });

    it("titles a session at most once per process", async () => {
      const { fake, titleCompletion } = await endTitledTurn({ turns: 2 });

      expect(titleCompletion).toHaveBeenCalledTimes(1);
      expect(fake.api.setSessionName).toHaveBeenCalledTimes(1);
    });

    it("leaves manually renamed sessions alone", async () => {
      const { fake, titleCompletion } = await endTitledTurn({ currentName: "My research notes" });

      expect(titleCompletion).not.toHaveBeenCalled();
      expect(fake.api.setSessionName).not.toHaveBeenCalled();
    });

    it("still titles when the current name is the raw first-prompt placeholder", async () => {
      const { fake } = await endTitledTurn({ currentName: "what does a covered call actually do" });

      expect(fake.api.setSessionName).toHaveBeenCalledWith("Covered Call Mechanics Explained");
    });

    it("records an observability entry and keeps the placeholder on model failure", async () => {
      const { fake } = await endTitledTurn({ completion: new Error("model unavailable") });

      expect(fake.api.setSessionName).not.toHaveBeenCalled();
      const errorEntry = fake.entries("opencandle-title-error")[0];
      expect(errorEntry).toBeDefined();
      expect((errorEntry as { message: string }).message).toContain("model unavailable");
    });
  });
});
