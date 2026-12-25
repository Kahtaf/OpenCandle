import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase, initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { route } from "../../../src/routing/router.js";
import { resolveOptionsScreenerSlots } from "../../../src/routing/slot-resolver.js";
import { buildResolvedTurnContext } from "../../../src/routing/turn-context.js";
import { attachedBlock } from "../../../src/runtime/attached-input.js";
import type { WorkflowDefinition } from "../../../src/runtime/prompt-step.js";
import { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";
import { buildOptionsScreenerWorkflowDefinition } from "../../../src/workflows/options-screener.js";

type ReadonlySessionManager = ExtensionContext["sessionManager"];

/**
 * Build a fake `ReadonlySessionManager` whose `getBranch()` returns the given
 * entries in root→leaf order. Only `getBranch` is used by `buildPriorTurns`;
 * the other methods throw so misuse is loud.
 */
function fakeSessionManager(entries: SessionEntry[]): ReadonlySessionManager {
  return {
    getBranch: () => entries,
    getCwd: () => "/tmp",
    getSessionDir: () => "/tmp",
    getSessionId: () => "test-session",
    getSessionFile: () => undefined,
    getLeafId: () => entries[entries.length - 1]?.id ?? null,
    getLeafEntry: () => entries[entries.length - 1],
    getEntry: (id: string) => entries.find((e) => e.id === id),
    getLabel: () => undefined,
    getHeader: () => null,
    getEntries: () => entries,
    getTree: () => [],
    getSessionName: () => undefined,
  } as unknown as ReadonlySessionManager;
}

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `e${idCounter}`;
}

function userTextEntry(text: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "user",
      content: [{ type: "text", text }],
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

function userStringEntry(text: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "user",
      content: text,
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

function assistantTextEntry(text: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

/** Assistant message with a text block AND a tool-call block. */
function assistantMixedEntry(text: string, toolName: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [
        { type: "text", text },
        { type: "toolCall", id: "tc-1", name: toolName, arguments: {} },
      ],
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

/** Assistant message with only tool-call blocks (no text). */
function assistantToolOnlyEntry(toolName: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "tc-1", name: toolName, arguments: {} }],
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

/** Aborted assistant turn: empty content array. */
function assistantEmptyEntry(): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [],
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "aborted",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

/** Assistant turn that ended with a provider error (Pi may auto-retry it). */
function assistantErrorEntry(): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [],
      api: "anthropic",
      provider: "anthropic",
      model: "claude-test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "error",
      errorMessage: "transient upstream failure",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

function toolResultEntry(text: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "toolResult",
      toolCallId: "tc-1",
      toolName: "get_stock_quote",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

function compactionEntry(summary: string): SessionEntry {
  return {
    type: "compaction",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    summary,
    firstKeptEntryId: "xxx",
    tokensBefore: 1000,
  } as SessionEntry;
}

function branchSummaryEntry(summary: string): SessionEntry {
  return {
    type: "branch_summary",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    fromId: "xxx",
    summary,
  } as SessionEntry;
}

function workflowDefinition(name: string): WorkflowDefinition {
  return {
    workflowType: name,
    steps: [
      {
        stepType: "first",
        description: "first step",
        prompt: `${name} first prompt`,
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

function multiStepWorkflowDefinition(): WorkflowDefinition {
  return {
    workflowType: "comprehensive_analysis",
    steps: [
      {
        stepType: "initial_fetch",
        description: "fetch step",
        prompt: "fetch prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
      {
        stepType: "analyst_valuation",
        description: "valuation step",
        prompt: "valuation prompt",
        skippable: true,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

/** Two non-structured steps, to observe whether a required prompt settled. */
function twoStepSettlementDefinition(): WorkflowDefinition {
  return {
    workflowType: "settlement-race",
    steps: [
      {
        stepType: "first",
        description: "first step",
        prompt: "first prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
      {
        stepType: "second",
        description: "second step",
        prompt: "second prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

/** Single step that only validates once the repair draft is observed. */
function validationWorkflowDefinition(
  record?: NonNullable<WorkflowDefinition["steps"][number]["outputValidation"]>["record"],
  evidenceGap?: NonNullable<WorkflowDefinition["steps"][number]["outputValidation"]>["evidenceGap"],
): WorkflowDefinition {
  return {
    workflowType: "repair-race",
    steps: [
      {
        stepType: "fetch_candidates",
        description: "fetch step",
        prompt: "fetch prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
        outputValidation: {
          validate: (rawText: string) =>
            rawText.includes("REPAIR_OK") ? [] : ["missing evidence"],
          repairPrompt: () => "repair prompt",
          ...(record ? { record } : {}),
          ...(evidenceGap ? { evidenceGap } : {}),
        },
      },
    ],
  };
}

function analystWorkflowDefinition(): WorkflowDefinition {
  return {
    workflowType: "comprehensive_analysis",
    steps: [
      {
        stepType: "analyst_valuation",
        description: "valuation step",
        prompt: "valuation prompt",
        skippable: true,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

function debateWorkflowDefinition(): WorkflowDefinition {
  return {
    workflowType: "comprehensive_analysis",
    steps: [
      {
        stepType: "debate_bull",
        description: "bull debate step",
        prompt: "bull prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

function deterministicWorkflowDefinition(): WorkflowDefinition {
  const analystStep = (stepType: string, prompt: string): WorkflowDefinition["steps"][number] => ({
    stepType,
    description: stepType,
    prompt,
    skippable: true,
    requiredInputs: [],
    expectedOutputs: [],
  });

  return {
    workflowType: "comprehensive_analysis",
    steps: [
      analystStep("analyst_valuation", "valuation prompt"),
      analystStep("analyst_momentum", "momentum prompt"),
      {
        stepType: "debate_bull",
        description: "bull debate step",
        prompt: "bull prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
      {
        stepType: "debate_bear",
        description: "bear debate step",
        prompt: "bear prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
      {
        stepType: "debate_rebuttal",
        description: "rebuttal step",
        prompt: "rebuttal prompt",
        skippable: true,
        requiredInputs: [],
        expectedOutputs: [],
      },
      {
        stepType: "synthesis",
        description: "synthesis step",
        prompt: "synthesis prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
      },
    ],
  };
}

function fakeQueueContext(isIdle: () => boolean, entries: SessionEntry[] = []) {
  return {
    isIdle,
    hasPendingMessages: () => false,
    ui: { notify: vi.fn() },
    sessionManager: fakeSessionManager(entries),
  };
}

/**
 * Queue context shaped like Pi's real `ExtensionContext`: every session-bound
 * accessor runs the runner's stale assertion, so reading it after the session
 * has been replaced throws instead of returning a value.
 */
function staleAwareQueueContext(assertActive: () => void, entries: SessionEntry[]) {
  return {
    isIdle: () => {
      assertActive();
      return false;
    },
    hasPendingMessages: () => {
      assertActive();
      return false;
    },
    ui: { notify: vi.fn() },
    get sessionManager() {
      assertActive();
      return fakeSessionManager(entries);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionCoordinator runtime composition", () => {
  it("builds prompt capability context from injected runtime factories", () => {
    const coord = new SessionCoordinator({
      addonToolDescriptionsFactory: () => [
        {
          name: "get_browser_quote",
          description: "Fetch a quote from a browser-safe provider.",
        },
      ],
      toolDefaultsFactory: () =>
        new Map([
          [
            "get_browser_quote",
            {
              currency: "USD",
              nested: { timeframe: "1d" },
              __enabled: true,
            },
          ],
        ]),
    });

    const prompt = coord.buildSystemPrompt("base");

    expect(prompt).toContain("get_browser_quote: Fetch a quote from a browser-safe provider.");
    expect(prompt).toContain("currency: USD");
    expect(prompt).toContain("nested.timeframe: 1d");
    expect(prompt).not.toContain("__enabled");
  });

  it("initializes persistence through an injected StateDatabase factory", () => {
    const database = initDatabase(":memory:");
    const stateDatabaseFactory = vi.fn(() => database);
    const coord = new SessionCoordinator({
      stateDatabaseFactory,
    });

    coord.initSession("browser-session");

    expect(stateDatabaseFactory).toHaveBeenCalledOnce();
    expect(coord.getStorage()).not.toBeNull();
    database.close();
  });

  it("supports an intentionally ephemeral runtime composition", () => {
    const coord = new SessionCoordinator({
      stateDatabaseFactory: () => null,
    });

    coord.initSession("ephemeral-session");

    expect(coord.getStorage()).toBeNull();
    expect(coord.getRunner()).toBeDefined();
  });
});

describe("SessionCoordinator workflow runtime ownership", () => {
  it("finishes a workflow after the terminal response is recorded and the queue becomes idle", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    // Terminal response at 10ms, queue idle at 20ms. Pi settles its run
    // independently of this coordinator, so a real queue always returns to
    // idle after a turn; the coordinator must observe that transition before
    // it settles the required prompt (ever-busy is not a production state).
    let idle = false;
    setTimeout(() => {
      idle = true;
    }, 20);
    let sendCount = 0;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        sendCount += 1;
        const currentSend = sendCount;
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(
            assistantTextEntry(
              currentSend === 1
                ? "workflow response"
                : "Valuation complete.\nSIGNAL: HOLD\nCONVICTION: 5\nTHESIS: Evidence is balanced.",
            ),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => idle, entries),
    );

    let completed = false;
    const completion = coord.waitForActiveWorkflow().then(() => {
      completed = true;
    });

    await vi.advanceTimersByTimeAsync(500);

    expect(completed).toBe(true);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "comprehensive_analysis",
      status: "completed",
    });
    await completion;
  });

  it("ends an interrupted workflow as a failed run while the replaced session context is still usable", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    // Pi invalidates an extension context when the outgoing session is
    // disposed, which happens strictly after its awaited `session_shutdown`
    // handler returns. `stale` models exactly that boundary.
    let stale = false;
    const assertActive = () => {
      if (stale) {
        throw new Error(
          "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession().",
        );
      }
    };
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        assertActive();
        entries.push(userTextEntry(prompt));
      }),
      appendEntry: vi.fn(() => assertActive()),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      staleAwareQueueContext(assertActive, entries) as never,
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);

    // Pi's documented replacement lifecycle: `session_shutdown` is awaited
    // before the outgoing session is disposed.
    const shutdown = coord.endActiveWorkflowForSessionShutdown("session_replaced");
    await vi.advanceTimersByTimeAsync(200);
    await shutdown;
    stale = true;

    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "comprehensive_analysis",
      status: "failed",
      reason: "session_replaced",
    });
    // An interrupted run must not queue further prompts into a session that is
    // about to be disposed.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    await expect(coord.waitForActiveWorkflow()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(500);
  });

  it("records an interrupted workflow when the session is disposed without a shutdown handoff", async () => {
    vi.useFakeTimers();
    const database = initDatabase(":memory:");
    const coord = new SessionCoordinator({ stateDatabaseFactory: () => database });
    coord.initSession("stale-session");
    const entries: SessionEntry[] = [];
    let stale = false;
    const assertActive = () => {
      if (stale) {
        throw new Error("This extension ctx is stale after session replacement or reload.");
      }
    };
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        assertActive();
        entries.push(userTextEntry(prompt));
      }),
      appendEntry: vi.fn(() => assertActive()),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      staleAwareQueueContext(assertActive, entries) as never,
    );
    await vi.advanceTimersByTimeAsync(50);
    const runId = coord.getRunner().getActiveRun()?.runId ?? "";
    stale = true;

    const settled = coord.waitForActiveWorkflow();
    await vi.advanceTimersByTimeAsync(200);
    await expect(settled).resolves.toBeUndefined();
    const events = database
      .prepare("SELECT event_type FROM workflow_events WHERE run_id = ?")
      .all(runId) as Array<{ event_type: string }>;
    expect(events.map((event) => event.event_type)).toContain("workflow_cancelled");
    database.close();
  });

  it("does not crash the runtime when a completed workflow has a stale Pi context", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    // Pi persists the terminal assistant response at 10ms and releases the run
    // at 20ms; the coordinator needs the idle transition, not a permanently
    // busy queue (which never occurs with a real Pi session).
    let idle = false;
    setTimeout(() => {
      idle = true;
    }, 20);
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantTextEntry("workflow response")), 10);
      }),
      appendEntry: vi.fn(() => {
        throw new Error("This extension ctx is stale after session replacement or reload.");
      }),
    };

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("stale-context"),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(500);
    await expect(coord.waitForActiveWorkflow()).resolves.toBeUndefined();
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "stale-context",
      status: "completed",
    });
  });

  it("fails a workflow instead of advancing after an aborted assistant response", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantEmptyEntry()), 10);
        setTimeout(() => entries.push(userTextEntry("later unrelated question")), 15);
        setTimeout(() => entries.push(assistantTextEntry("later unrelated answer")), 20);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => false, entries),
    );

    await vi.advanceTimersByTimeAsync(100);
    await coord.waitForActiveWorkflow();

    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(coord.getRunner().getActiveRun()?.status).toBe("failed");
  });

  it("completes a step whose errored assistant turn Pi auto-retried successfully", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    // Pi persists the errored attempt at 10ms but stays busy while it backs
    // off and retries; the retry calls a tool and answers, then Pi goes idle.
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantErrorEntry()), 10);
        setTimeout(() => entries.push(assistantToolOnlyEntry("get_stock_quote")), 40);
        setTimeout(() => entries.push(toolResultEntry("quote result")), 45);
        setTimeout(() => entries.push(assistantTextEntry("retried workflow response")), 50);
        setTimeout(() => {
          idle = true;
        }, 60);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("auto-retried"),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(35);
    expect(coord.getRunner().getActiveRun()?.status).toBe("running");

    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "auto-retried",
      status: "completed",
    });
    expect(pi.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ status: "failed" }),
    );
  });

  it("fails a step whose errored assistant turn is final once Pi is idle", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantErrorEntry()), 10);
        setTimeout(() => {
          idle = true;
        }, 20);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("terminal-error"),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("failed");
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ workflow: "terminal-error", status: "failed" }),
    );
  });

  it("fails a step when Pi's auto-retry also ends in an error", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantErrorEntry()), 10);
        setTimeout(() => entries.push(assistantErrorEntry()), 40);
        setTimeout(() => {
          idle = true;
        }, 60);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("retry-error"),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("failed");
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ workflow: "retry-error", status: "failed" }),
    );
  });

  it("does not treat an older in-flight answer as the queued workflow response", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [userTextEntry("older question")];
    // The older turn's answer lands at 10ms, the queued workflow prompt is
    // dequeued at 30ms, and its own response lands at 50ms. The queue returns
    // to idle at 60ms, after the real response, so the older answer cannot be
    // mistaken for the queued prompt's terminal outcome.
    let idle = false;
    setTimeout(() => {
      idle = true;
    }, 60);
    let sendCount = 0;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        sendCount += 1;
        if (sendCount === 1) {
          setTimeout(() => entries.push(assistantTextEntry("older answer")), 10);
          setTimeout(() => entries.push(userTextEntry(prompt)), 30);
          setTimeout(() => entries.push(assistantTextEntry("workflow response")), 50);
          return;
        }
        entries.push(userTextEntry(prompt));
        setTimeout(
          () =>
            entries.push(
              assistantTextEntry(
                "Valuation complete.\nSIGNAL: HOLD\nCONVICTION: 5\nTHESIS: Evidence is balanced.",
              ),
            ),
          10,
        );
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => idle, entries),
    );
    const completion = coord.waitForActiveWorkflow();

    await vi.advanceTimersByTimeAsync(20);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    await completion;

    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
  });

  it("waits for every coordinator-managed workflow prompt to settle", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let sendCount = 0;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        sendCount += 1;
        const currentSend = sendCount;
        entries.push(userTextEntry(prompt));
        setTimeout(
          () =>
            entries.push(
              assistantTextEntry(
                currentSend === 1
                  ? "workflow response"
                  : "Valuation complete.\nSIGNAL: HOLD\nCONVICTION: 5\nTHESIS: Evidence is balanced.",
              ),
            ),
          currentSend === 1 ? 10 : 60,
        );
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );
    let completed = false;
    const completion = coord.waitForActiveWorkflow().then(() => {
      completed = true;
    });

    await vi.advanceTimersByTimeAsync(20);
    expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await completion;

    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
  });

  it("does not advance through queued workflow prompts before Pi observes each prompt", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const definition: WorkflowDefinition = {
      workflowType: "queued-prompt-guard",
      steps: [
        {
          stepType: "one",
          description: "one",
          prompt: "one",
          skippable: false,
          requiredInputs: [],
          expectedOutputs: [],
        },
        {
          stepType: "two",
          description: "two",
          prompt: "two",
          skippable: false,
          requiredInputs: [],
          expectedOutputs: [],
        },
        {
          stepType: "three",
          description: "three",
          prompt: "three",
          skippable: false,
          requiredInputs: [],
          expectedOutputs: [],
        },
      ],
    };
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        setTimeout(() => entries.push(userTextEntry(prompt)), 300);
        setTimeout(() => entries.push(assistantTextEntry(`${prompt} response`)), 310);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(pi as never, definition, {
      isIdle: () => true,
      hasPendingMessages: () => false,
      ui: { notify: vi.fn() },
      // Pi's public extension context exposes the read-only branch rather
      // than the hosted runtime's getEntries() helper.
      sessionManager: { getBranch: () => entries },
    });

    // The second prompt is accepted only after the first response. Its own
    // enqueue has not reached Pi yet, so a transient idle queue must not
    // cause the third prompt to be sent.
    await vi.advanceTimersByTimeAsync(450);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);

    coord.cancelActiveWorkflow();
  });

  it("does not settle a required prompt from the prior turn's busy-to-idle transition", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    // The prior turn finishes and the queue reports idle; the next required
    // prompt has still not been observed.
    setTimeout(() => {
      idle = true;
    }, 100);
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        // Pi has not dequeued the second prompt yet.
        if (prompt === "second prompt") return;
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantTextEntry(`${prompt} response`)), 10);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      twoStepSettlementDefinition(),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(200);
    // The queue is idle, but a busy-to-idle transition of the prior turn must
    // not stand in for the queued second prompt's own terminal outcome.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(coord.getRunner().getActiveRun()?.status).toBe("running");
    expect(pi.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.anything(),
    );

    // Pi now dequeues and completes the queued prompt.
    entries.push(userTextEntry("second prompt"));
    entries.push(assistantTextEntry("second prompt response"));
    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "settlement-race",
      status: "completed",
    });
  });

  it("does not fail a workflow from the prior turn's idle transition before the queued repair runs", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    // The first attempt's terminal response is recorded while the session is
    // still busy, then the queue reports idle before Pi dequeues the repair.
    setTimeout(() => {
      idle = true;
    }, 50);
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        // Pi accepted the repair but has not started it yet.
        if (prompt === "repair prompt") return;
        entries.push(userTextEntry(prompt));
        setTimeout(() => entries.push(assistantTextEntry("no-evidence draft")), 10);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      validationWorkflowDefinition(),
      fakeQueueContext(() => idle, entries),
    );

    await vi.advanceTimersByTimeAsync(150);
    // One repair was queued after the initial validation failure. The prior
    // turn's idle transition must not re-validate the unobserved repair and
    // record a second terminal failure.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(coord.getRunner().getActiveRun()?.status).toBe("running");
    const failureEvents = pi.appendEntry.mock.calls
      .filter(([entryType]) => entryType === "opencandle-workflow-event")
      .map(([, data]) => data as { eventType?: string; repairAttempted?: boolean });
    expect(
      failureEvents.filter(
        (event) => event.eventType === "output_validation_failed" && event.repairAttempted === true,
      ),
    ).toHaveLength(0);

    // Pi now dequeues the repair and returns an acceptable draft.
    entries.push(userTextEntry("repair prompt"));
    entries.push(assistantTextEntry("REPAIR_OK"));
    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "repair-race",
      status: "completed",
    });
  });

  it("does not send a repair while Pi is still busy with the prior attempt", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    // Model Pi's real queue: `pi.sendUserMessage(prompt)` without a
    // `deliverAs` mode is rejected while a run is active ("Agent is already
    // processing"), and the extension wrapper swallows that rejection. The
    // prompt is therefore never dispatched. The prior attempt's terminal
    // response is persisted at 10ms while the run stays busy until 100ms; the
    // coordinator must not treat the persisted terminal as permission to send
    // the repair into that busy queue.
    let busy = false;
    const strandedWhileBusy: string[] = [];
    const sentPrompts: string[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        if (busy) {
          strandedWhileBusy.push(prompt);
          return;
        }
        sentPrompts.push(prompt);
        entries.push(userTextEntry(prompt));
        busy = true;
        setTimeout(() => {
          // The attempt's own terminal response lands before the run settles.
          entries.push(assistantTextEntry("no-evidence draft"));
        }, 10);
        setTimeout(() => {
          busy = false;
        }, 100);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      validationWorkflowDefinition(),
      fakeQueueContext(() => !busy, entries),
    );

    // The first attempt's terminal response is recorded and the repair would
    // otherwise be considered here, but the queue has not returned to idle.
    await vi.advanceTimersByTimeAsync(150);
    expect(strandedWhileBusy).toEqual([]);

    // Once the queue is idle the one repair runs, still fails validation, and
    // the workflow settles as failed without a false success.
    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(sentPrompts.filter((prompt) => prompt === "repair prompt")).toHaveLength(1);
    expect(coord.getRunner().getActiveRun()?.status).toBe("failed");
    const failureEvents = pi.appendEntry.mock.calls
      .filter(([entryType]) => entryType === "opencandle-workflow-event")
      .map(([, data]) => data as { eventType?: string; repairAttempted?: boolean });
    const validationFailures = failureEvents.filter(
      (event) => event.eventType === "output_validation_failed",
    );
    expect(validationFailures).toHaveLength(2);
    expect(validationFailures.filter((event) => event.repairAttempted === true)).toHaveLength(1);
    expect(pi.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ status: "completed" }),
    );
    expect(pi.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("records a step's validated structured output as a custom entry", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        idle = false;
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantTextEntry(prompt === "repair prompt" ? "REPAIR_OK" : "draft"));
          idle = true;
        }, 10);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };
    const record = vi.fn((rawText: string) => ({
      customType: "opencandle-test-record",
      data: { text: rawText },
    }));

    coord.executeWorkflow(
      pi as never,
      validationWorkflowDefinition(record),
      fakeQueueContext(() => idle, entries),
    );
    await vi.advanceTimersByTimeAsync(500);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    // Recorded once, from the repaired text that passed validation.
    expect(record).toHaveBeenCalledTimes(1);
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-test-record", { text: "REPAIR_OK" });
  });

  it("does not record the structured output of a step that fails validation", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        idle = false;
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantTextEntry("still a draft"));
          idle = true;
        }, 10);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };
    const record = vi.fn(() => ({ customType: "opencandle-test-record", data: {} }));

    coord.executeWorkflow(
      pi as never,
      validationWorkflowDefinition(record),
      fakeQueueContext(() => idle, entries),
    );
    await vi.advanceTimersByTimeAsync(500);
    await coord.waitForActiveWorkflow();

    expect(coord.getRunner().getActiveRun()?.status).toBe("failed");
    expect(record).not.toHaveBeenCalled();
    expect(pi.appendEntry).not.toHaveBeenCalledWith("opencandle-test-record", expect.anything());
  });

  it("does not record the output of a failed repair that continues as a disclosed gap", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let idle = false;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        idle = false;
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantTextEntry("still a draft"));
          idle = true;
        }, 10);
      }),
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    };
    const record = vi.fn(() => ({ customType: "opencandle-test-record", data: {} }));

    coord.executeWorkflow(
      pi as never,
      validationWorkflowDefinition(record, () => "evidence was unavailable"),
      fakeQueueContext(() => idle, entries),
    );
    await vi.advanceTimersByTimeAsync(500);
    await coord.waitForActiveWorkflow();

    // The repair still failed validation; the step continues only because the
    // gap was disclosed, so its output is not a validated record.
    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(record).not.toHaveBeenCalled();
    expect(pi.appendEntry).not.toHaveBeenCalledWith("opencandle-test-record", expect.anything());
  });

  it("settles a transformed first step from Pi's persisted original user input", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(
          () =>
            entries.push(
              assistantTextEntry(
                "Valuation complete.\nSIGNAL: HOLD\nCONVICTION: 5\nTHESIS: Evidence is balanced.",
              ),
            ),
          10,
        );
      }),
      appendEntry: vi.fn(),
    };

    const transformed = coord.transformWorkflowInput(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );
    entries.push(userTextEntry("/analyze AAPL"));
    setTimeout(() => entries.push(assistantTextEntry("first-stage response")), 10);

    expect(transformed).toBe("fetch prompt");
    await vi.advanceTimersByTimeAsync(200);
    await coord.waitForActiveWorkflow();

    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(coord.getRunner().getActiveRun()?.status).toBe("completed");
  });

  it("exposes the active workflow type so workflow turns can carry saved market state", () => {
    const coord = new SessionCoordinator();
    const pi = { sendUserMessage: vi.fn(), appendEntry: vi.fn() };

    expect(coord.getActiveWorkflowType()).toBeUndefined();

    coord.transformWorkflowInput(
      pi as never,
      workflowDefinition("options_screener"),
      fakeQueueContext(() => true),
    );

    expect(coord.getActiveWorkflowType()).toBe("options_screener");
  });

  it("stops tracking provider failures for a stopped workflow", () => {
    const coord = new SessionCoordinator();
    const pi = { sendUserMessage: vi.fn(), appendEntry: vi.fn() };
    expect(coord.getActiveProviderTracker()).toBeUndefined();

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("stopped"),
      fakeQueueContext(() => false),
    );
    expect(coord.getActiveProviderTracker()).toBeDefined();

    coord.cancelActiveWorkflow();

    expect(coord.getActiveProviderTracker()).toBeUndefined();
  });

  it("does not let a superseded workflow clear the newer workflow context", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const pi = { sendUserMessage: vi.fn() };

    let oldWorkflowIdle = false;
    coord.executeWorkflow(
      pi as never,
      workflowDefinition("old"),
      fakeQueueContext(() => oldWorkflowIdle),
    );

    coord.executeWorkflow(
      pi as never,
      workflowDefinition("new"),
      fakeQueueContext(() => false),
    );

    const newTracker = coord.getActiveProviderTracker();
    expect(newTracker).toBeDefined();

    oldWorkflowIdle = true;
    await vi.advanceTimersByTimeAsync(26);

    expect(coord.getActiveProviderTracker()).toBe(newTracker);
  });

  it("records a durable cancelled closure and terminal marker when cancelActiveWorkflow stops an active workflow", async () => {
    vi.useFakeTimers();
    const database = initDatabase(":memory:");
    const coord = new SessionCoordinator({ stateDatabaseFactory: () => database });
    coord.initSession("cancel-workflow-session");
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => true, entries) as never,
    );
    await vi.advanceTimersByTimeAsync(50);
    const runId = coord.getRunner().getActiveRun()?.runId ?? "";
    expect(runId).not.toBe("");

    coord.cancelActiveWorkflow();
    await vi.advanceTimersByTimeAsync(500);

    const events = database
      .prepare("SELECT event_type FROM workflow_events WHERE run_id = ?")
      .all(runId) as Array<{ event_type: string }>;
    const types = events.map((event) => event.event_type);
    // `workflow_cancelled` is the durable closure written by runner.cancel().
    expect(types).toContain("workflow_cancelled");
    // The transcript terminal marker must still be recorded even though the
    // cancelled run never completes normally.
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ status: "failed", reason: "stopped" }),
    );
    // No later workflow step may be queued after the stop.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    database.close();
  });

  it("captures tool evidence from each workflow step without leaking between steps", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    let sendCount = 0;
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        sendCount += 1;
        const currentSend = sendCount;
        const stepCallId = `tc-${sendCount}`;
        const toolName = sendCount === 1 ? "get_stock_quote" : "get_company_overview";
        const symbol = sendCount === 1 ? "NVDA" : "AAPL";
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantToolOnlyEntry(toolName));
          const toolResult = toolResultEntry(`${symbol} result`);
          toolResult.message.toolCallId = stepCallId;
          toolResult.message.toolName = toolName;
          toolResult.message.details = { symbol, price: currentSend * 100 };
          entries.push(toolResult);
          entries.push(
            assistantTextEntry(
              currentSend === 1
                ? "step 1 done"
                : "step 2 done\nSIGNAL: HOLD\nCONVICTION: 5\nTHESIS: Evidence is balanced.",
            ),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      multiStepWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(500);
    const run = coord.getRunner().getActiveRun();

    expect(run?.status).toBe("completed");
    expect(run?.stepOutputs.get(0)?.evidence).toHaveLength(1);
    expect(run?.stepOutputs.get(1)?.evidence).toHaveLength(1);
    expect(run?.stepOutputs.get(0)?.evidence[0]).toMatchObject({
      label: "tool:get_stock_quote",
      value: {
        tool: "get_stock_quote",
        args: "{}",
        resultDigest: { preview: expect.stringContaining("NVDA"), totalLength: expect.any(Number) },
      },
      provenance: { source: "computed", provider: "get_stock_quote" },
    });
    expect(run?.stepOutputs.get(1)?.evidence[0]).toMatchObject({
      label: "tool:get_company_overview",
      value: {
        tool: "get_company_overview",
        args: "{}",
        resultDigest: { preview: expect.stringContaining("AAPL"), totalLength: expect.any(Number) },
      },
      provenance: { source: "computed", provider: "get_company_overview" },
    });
  });

  it("captures streamed Pi tool evidence for structured analyst entries", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    type Handler = (event: never) => void;
    const handlers = new Map<string, Handler[]>();
    const emit = (name: string, event: unknown) => {
      for (const handler of handlers.get(name) ?? []) {
        handler(event as never);
      }
    };
    const pi = {
      on: vi.fn((name: string, handler: Handler) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      }),
      sendUserMessage: vi.fn(() => {
        entries.push(userTextEntry("valuation prompt"));
        setTimeout(() => {
          emit("tool_execution_start", {
            toolCallId: "tc-live",
            toolName: "get_stock_quote",
            args: { symbol: "NVDA" },
          });
          emit("tool_execution_end", {
            toolCallId: "tc-live",
            toolName: "get_stock_quote",
            result: {
              content: [{ type: "text", text: "NVDA quote" }],
              details: {
                symbol: "NVDA",
                price: 123,
                freshness: {
                  fetchedAt: "2026-07-05T19:00:00.000Z",
                  providerDataAt: "2026-07-02T20:00:00.000Z",
                  cacheStatus: "live",
                  marketSession: "closed_weekend",
                  isStaleForSession: false,
                },
              },
            },
            isError: false,
          });
          emit("message_update", {
            assistantMessageEvent: {
              type: "text_delta",
              delta:
                "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Revenue growth supports upside.",
            },
          });
          entries.push(
            assistantTextEntry(
              "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Revenue growth supports upside.",
            ),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      analystWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(500);
    const output = coord.getRunner().getActiveRun()?.stepOutputs.get(0);

    expect(output?.evidence).toHaveLength(1);
    expect(output?.evidence[0]).toMatchObject({
      label: "tool:get_stock_quote",
      value: {
        tool: "get_stock_quote",
        args: '{"symbol":"NVDA"}',
        freshness: {
          fetchedAt: "2026-07-05T19:00:00.000Z",
          providerDataAt: "2026-07-02T20:00:00.000Z",
          cacheStatus: "live",
          marketSession: "closed_weekend",
          isStaleForSession: false,
        },
        resultDigest: {
          preview: expect.stringContaining('"symbol":"NVDA"'),
          totalLength: expect.any(Number),
        },
      },
      provenance: {
        timestamp: "2026-07-02T20:00:00.000Z",
      },
    });
    expect(output?.analystOutput?.signal).toBe("BUY");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-analyst-step", {
      stage: "analyst_valuation",
      role: "valuation",
      signal: "BUY",
      conviction: 8,
      parsed: true,
      evidenceCount: 1,
      evidence: [
        expect.objectContaining({
          tool: "get_stock_quote",
          args: '{"symbol":"NVDA"}',
          freshness: {
            fetchedAt: "2026-07-05T19:00:00.000Z",
            providerDataAt: "2026-07-02T20:00:00.000Z",
            cacheStatus: "live",
            marketSession: "closed_weekend",
            isStaleForSession: false,
          },
          resultDigest: {
            preview: expect.stringContaining('"symbol":"NVDA"'),
            totalLength: expect.any(Number),
          },
        }),
      ],
    });
  });

  it("stores parsed analyst output and appends an analyst-step entry", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn(() => {
        entries.push(userTextEntry("valuation prompt"));
        setTimeout(() => {
          entries.push(
            assistantTextEntry(
              "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Revenue growth supports upside.",
            ),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      analystWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(500);
    const output = coord.getRunner().getActiveRun()?.stepOutputs.get(0);

    expect(output?.analystOutput).toMatchObject({
      role: "valuation",
      signal: "BUY",
      conviction: 8,
      thesis: "Revenue growth supports upside.",
    });
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-analyst-step", {
      stage: "analyst_valuation",
      role: "valuation",
      signal: "BUY",
      conviction: 8,
      parsed: true,
      evidenceCount: 0,
      evidence: [],
    });
  });

  it("re-prompts once on analyst parse failure, records parsed false, and completes the step", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantTextEntry("I have a view, but no required footer."));
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      analystWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(800);
    const run = coord.getRunner().getActiveRun();

    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(pi.sendUserMessage).toHaveBeenLastCalledWith(
      expect.stringContaining("exact required final output format"),
    );
    expect(run?.status).toBe("completed");
    expect(run?.steps[0].status).toBe("completed");
    expect(run?.stepOutputs.get(0)?.rawText).toContain("no required footer");
    expect(run?.stepOutputs.get(0)?.analystOutput).toBeUndefined();
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-analyst-step", {
      stage: "analyst_valuation",
      role: "valuation",
      parsed: false,
      evidenceCount: 0,
      evidence: [],
    });
  });

  it("treats an empty analyst response as a parse failure with re-prompt and entry", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(assistantTextEntry(""));
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      analystWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(800);
    const run = coord.getRunner().getActiveRun();

    // Empty text is a parse failure, not an invisible non-event: one
    // re-prompt, then a parsed:false entry so the projector and
    // skipped_unparsed accounting can see the step.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(run?.steps[0].status).toBe("completed");
    expect(run?.stepOutputs.get(0)?.parsed).toBe(false);
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-analyst-step",
      expect.objectContaining({ stage: "analyst_valuation", parsed: false }),
    );
  });

  it("rejects out-of-range conviction instead of recording a fabricated default", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        setTimeout(() => {
          entries.push(
            assistantTextEntry("Sure of it.\nSIGNAL: BUY\nCONVICTION: 15\nTHESIS: Overconfident."),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      analystWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(800);
    const run = coord.getRunner().getActiveRun();

    // CONVICTION: 15 is outside the 1-10 contract; parseAnalystOutput would
    // silently default it to 5, fabricating a conviction that feeds the
    // weighted tally. The step must take the parse-failure path instead.
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
    expect(run?.stepOutputs.get(0)?.parsed).toBe(false);
    expect(pi.appendEntry).toHaveBeenCalledWith(
      "opencandle-analyst-step",
      expect.objectContaining({ stage: "analyst_valuation", parsed: false }),
    );
  });

  it.each([
    {
      capture: "session entries",
      first: "SIGNAL: BUY\nCONVICTION: 15\nTHESIS: Overconfident.",
      retry: "SIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside.",
      expected: { signal: "BUY", conviction: 8, thesis: "Growth supports upside." },
    },
    {
      capture: "streamed text",
      first: "SIGNAL: BUY\nCONVICTION: 8",
      retry: "SIGNAL: HOLD\nCONVICTION: 6\nTHESIS: Fairly valued.",
      expected: { signal: "HOLD", conviction: 6, thesis: "Fairly valued." },
    },
  ])(
    "records the corrected analyst answer, not the rejected one, from $capture",
    async ({ capture, first, retry, expected }) => {
      vi.useFakeTimers();
      const coord = new SessionCoordinator();
      const entries: SessionEntry[] = [];
      const handlers = new Map<string, (event: never) => void>();
      const answers = [first, retry];
      const pi = {
        on: vi.fn((name: string, handler: (event: never) => void) => {
          handlers.set(name, handler);
        }),
        sendUserMessage: vi.fn((prompt: string) => {
          entries.push(userTextEntry(prompt));
          const answer = answers.shift() ?? "";
          setTimeout(() => {
            if (capture === "streamed text") {
              handlers.get("message_update")?.({
                assistantMessageEvent: { type: "text_delta", delta: answer },
              } as never);
            }
            entries.push(assistantTextEntry(answer));
          }, 10);
        }),
        appendEntry: vi.fn(),
      };

      coord.executeWorkflow(
        pi as never,
        analystWorkflowDefinition(),
        fakeQueueContext(() => true, entries),
      );
      await vi.advanceTimersByTimeAsync(800);

      const output = coord.getRunner().getActiveRun()?.stepOutputs.get(0);
      expect(pi.sendUserMessage).toHaveBeenCalledTimes(2);
      expect(output?.parsed).toBe(true);
      expect(output?.analystOutput).toMatchObject(expected);
    },
  );

  it("runs the rebuttal when fewer than two analysts parsed (no trustworthy consensus)", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = prompt.includes("revise")
          ? "Still no structured footer."
          : prompt.includes("bull prompt")
            ? "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks."
            : prompt.includes("bear prompt")
              ? "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance."
              : prompt.includes("rebuttal prompt")
                ? "CONCESSIONS: - Momentum is weak.\nREMAINING CONVICTION: 6"
                : prompt.includes("synthesis prompt")
                  ? "VERDICT: HOLD\nCONFIDENCE: 5\nDEBATE WINNER: BEAR\nREVERSAL CONDITION: Close above resistance."
                  : "No structured footer.";
        setTimeout(() => entries.push(assistantTextEntry(response)), 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(2000);
    const run = coord.getRunner().getActiveRun();

    // Degradation rule: with zero/one parsed analyst there is no consensus
    // signal to gate on; the rebuttal must run exactly as the status quo,
    // not be skipped because isAnalystSplit([]) is false.
    expect(pi.sendUserMessage).toHaveBeenCalledWith("rebuttal prompt");
    expect(run?.steps.find((step) => step.stepType === "debate_rebuttal")?.status).toBe(
      "completed",
    );
  });

  it("stores parsed debate output and appends an analyst-step entry", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn(() => {
        entries.push(userTextEntry("bull prompt"));
        setTimeout(() => {
          entries.push(
            assistantTextEntry(
              "BULL THESIS: Cash flow momentum can support upside.\nKEY RISK TO THIS THESIS: Guidance misses would invalidate it.",
            ),
          );
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      debateWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(500);
    const output = coord.getRunner().getActiveRun()?.stepOutputs.get(0);

    expect(output?.debateOutput).toMatchObject({
      side: "bull",
      thesis: "Cash flow momentum can support upside.",
      keyRisk: "Guidance misses would invalidate it.",
    });
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-analyst-step", {
      stage: "debate_bull",
      side: "bull",
      parsed: true,
      evidenceCount: 0,
      evidence: [],
    });
  });

  it("injects a computed vote tally into synthesis when at least two analysts parse", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const responses = [
      "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside.",
      "Momentum work.\nSIGNAL: SELL\nCONVICTION: 6\nTHESIS: Price action is weakening.",
      "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks.",
      "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance.",
      "CONCESSIONS: - Momentum is weak.\nREMAINING CONVICTION: 6",
      "VERDICT: HOLD\nCONFIDENCE: 5\nDEBATE WINNER: BEAR\nREVERSAL CONDITION: Close above resistance.",
    ];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = responses.shift() ?? "";
        setTimeout(() => entries.push(assistantTextEntry(response)), 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1200);

    const sentPrompts = (pi.sendUserMessage as ReturnType<typeof vi.fn>).mock.calls.map(
      ([prompt]) => prompt as string,
    );
    const synthesisPrompt = sentPrompts.find((prompt) => prompt.includes("synthesis prompt"));
    expect(synthesisPrompt).toContain("## Deterministic Analyst Vote Tally");
    expect(synthesisPrompt).toContain("- BUY: 1");
    expect(synthesisPrompt).toContain("- HOLD: 0");
    expect(synthesisPrompt).toContain("- SELL: 1");
    expect(synthesisPrompt).toContain("- Weighted average conviction: 7");
    expect(synthesisPrompt).toContain("- Computed verdict: BUY");
    expect(synthesisPrompt).toContain("synthesis prompt");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "tally_injected",
      tallyBlock: expect.stringContaining("## Deterministic Analyst Vote Tally"),
      parsedAnalystCount: 2,
    });
  });

  it("skips tally injection and records tally_skipped when fewer than two analysts parse", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = prompt.includes("revise")
          ? "Still no structured footer."
          : prompt === "valuation prompt"
            ? "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside."
            : prompt === "momentum prompt"
              ? "No structured footer."
              : prompt === "bull prompt"
                ? "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks."
                : prompt === "bear prompt"
                  ? "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance."
                  : "VERDICT: HOLD\nCONFIDENCE: 5\nDEBATE WINNER: BEAR\nREVERSAL CONDITION: Close above resistance.";
        setTimeout(() => entries.push(assistantTextEntry(response)), 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1400);

    const sentPrompts = (pi.sendUserMessage as ReturnType<typeof vi.fn>).mock.calls.map(
      ([prompt]) => prompt as string,
    );
    const synthesisPrompt = sentPrompts.find((prompt) => prompt.includes("synthesis prompt"));
    expect(synthesisPrompt).toBe("synthesis prompt");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "tally_skipped",
      reason: "fewer_than_2_parsed_analysts",
      parsedAnalystCount: 1,
    });
  });

  it("skips rebuttal programmatically when parsed analysts do not include a BUY and SELL split", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    const responses = [
      "Valuation work.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside.",
      "Momentum work.\nSIGNAL: HOLD\nCONVICTION: 6\nTHESIS: Price action is balanced.",
      "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks.",
      "BEAR THESIS: Risks remain.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance.",
      "VERDICT: BUY\nCONFIDENCE: 6\nDEBATE WINNER: BULL\nREVERSAL CONDITION: Support breaks.",
    ];
    const pi = {
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = responses.shift() ?? "";
        setTimeout(() => entries.push(assistantTextEntry(response)), 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1200);

    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("rebuttal prompt");
    const run = coord.getRunner().getActiveRun();
    expect(run?.steps.find((step) => step.stepType === "debate_rebuttal")?.status).toBe("skipped");
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "step_skipped",
      stepType: "debate_rebuttal",
      reason: "analyst_consensus",
    });
  });

  it("emits observe-only validation after synthesis with mismatches and skipped unparsed analysts", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    type Handler = (event: never) => void;
    const handlers = new Map<string, Handler[]>();
    const emit = (name: string, event: unknown) => {
      for (const handler of handlers.get(name) ?? []) {
        handler(event as never);
      }
    };
    const pi = {
      on: vi.fn((name: string, handler: Handler) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      }),
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = prompt.includes("revise")
          ? "Still no structured footer."
          : prompt === "valuation prompt"
            ? "Valuation work. The price is 100.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside."
            : prompt === "momentum prompt"
              ? "No structured footer."
              : prompt === "bull prompt"
                ? "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks."
                : prompt === "bear prompt"
                  ? "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance."
                  : "VERDICT: BUY\nCONFIDENCE: 6\nDEBATE WINNER: BULL\nREVERSAL CONDITION: Support breaks.";
        setTimeout(() => {
          if (prompt === "valuation prompt") {
            emit("tool_execution_start", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              args: {},
            });
            emit("tool_execution_end", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              result: { price: 101 },
              isError: false,
            });
          }
          entries.push(assistantTextEntry(response));
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1400);

    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-validation", {
      passed: false,
      mismatches: [
        expect.objectContaining({
          evidenceLabel: "seed_validation.price",
          message: expect.stringContaining("mismatch"),
        }),
      ],
      skipped_unparsed: ["analyst_momentum"],
    });
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "validation_failed",
      mismatches: expect.any(Array),
      skipped_unparsed: ["analyst_momentum"],
    });
  });

  it("includes the current synthesis output when emitting validation", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    type Handler = (event: never) => void;
    const handlers = new Map<string, Handler[]>();
    const emit = (name: string, event: unknown) => {
      for (const handler of handlers.get(name) ?? []) {
        handler(event as never);
      }
    };
    const responses = [
      "Valuation work. The price is 101.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside.",
      "Momentum work.\nSIGNAL: HOLD\nCONVICTION: 6\nTHESIS: Price action is balanced.",
      "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks.",
      "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance.",
      "VERDICT: BUY\nCONFIDENCE: 6\nDEBATE WINNER: BULL\nREVERSAL CONDITION: The price is 100.",
    ];
    const pi = {
      on: vi.fn((name: string, handler: Handler) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      }),
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = responses.shift() ?? "";
        setTimeout(() => {
          if (prompt === "valuation prompt") {
            emit("tool_execution_start", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              args: {},
            });
            emit("tool_execution_end", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              result: { price: 101 },
              isError: false,
            });
          }
          entries.push(assistantTextEntry(response));
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1400);

    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-validation", {
      passed: false,
      mismatches: [
        expect.objectContaining({
          evidenceLabel: "seed_validation.price",
          message: expect.stringContaining("mismatch"),
        }),
      ],
      skipped_unparsed: [],
    });
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "validation_failed",
      mismatches: expect.any(Array),
      skipped_unparsed: [],
    });
  });

  it("does not report a pass when the tool result was too long to check", async () => {
    vi.useFakeTimers();
    const coord = new SessionCoordinator();
    const entries: SessionEntry[] = [];
    type Handler = (event: never) => void;
    const handlers = new Map<string, Handler[]>();
    const emit = (name: string, event: unknown) => {
      for (const handler of handlers.get(name) ?? []) {
        handler(event as never);
      }
    };
    const responses = [
      "Valuation work. The price is 101.\nSIGNAL: BUY\nCONVICTION: 8\nTHESIS: Growth supports upside.",
      "Momentum work.\nSIGNAL: HOLD\nCONVICTION: 6\nTHESIS: Price action is balanced.",
      "BULL THESIS: Upside remains plausible.\nKEY RISK TO THIS THESIS: Support breaks.",
      "BEAR THESIS: Downside evidence is stronger.\nWHAT WOULD CHANGE MY MIND: Breakout above resistance.",
      "VERDICT: BUY\nCONFIDENCE: 6\nDEBATE WINNER: BULL\nREVERSAL CONDITION: The price is 100.",
    ];
    const pi = {
      on: vi.fn((name: string, handler: Handler) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      }),
      sendUserMessage: vi.fn((prompt: string) => {
        entries.push(userTextEntry(prompt));
        const response = responses.shift() ?? "";
        setTimeout(() => {
          if (prompt === "valuation prompt") {
            emit("tool_execution_start", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              args: {},
            });
            emit("tool_execution_end", {
              toolCallId: "tc-price",
              toolName: "seed_validation",
              result: { price: 101, note: "x".repeat(600) },
              isError: false,
            });
          }
          entries.push(assistantTextEntry(response));
        }, 10);
      }),
      appendEntry: vi.fn(),
    };

    coord.executeWorkflow(
      pi as never,
      deterministicWorkflowDefinition(),
      fakeQueueContext(() => true, entries),
    );

    await vi.advanceTimersByTimeAsync(1400);

    // The 500-character digest is no longer JSON, so "The price is 100."
    // was never compared with the fetched 101.
    expect(pi.appendEntry).toHaveBeenCalledWith("opencandle-validation", {
      passed: null,
      mismatches: [],
      skipped_unparsed: [],
    });
    const eventTypes = pi.appendEntry.mock.calls
      .filter(([type]) => type === "opencandle-workflow-event")
      .map(([, data]) => data.eventType);
    expect(eventTypes).toContain("validation_skipped");
    expect(eventTypes).not.toContain("validation_passed");
  });
});

describe("SessionCoordinator.buildPriorTurns", () => {
  function customEntry(customType: string, data: unknown = {}): SessionEntry {
    return {
      type: "custom",
      id: nextId(),
      parentId: null,
      timestamp: new Date().toISOString(),
      customType,
      data,
    } as SessionEntry;
  }

  // What the input hook writes before a routed, workflow-transformed turn:
  // the router records, the user's original words, the workflow record, and
  // then Pi's user message holding the expanded first step prompt.
  function workflowTurn(
    original: string,
    stepPrompts: string[],
    replies: string[],
    routerOutput: unknown = {},
  ) {
    const [first, ...rest] = stepPrompts;
    return [
      customEntry("opencandle-router", { output: routerOutput }),
      customEntry("opencandle-route-context", {}),
      customEntry("opencandle-workflow", { workflow: "options_screener" }),
      customEntry("opencandle-user-input", { original }),
      userTextEntry(first),
      assistantTextEntry(replies[0]),
      ...rest.flatMap((prompt, index) => [
        userTextEntry(prompt),
        assistantTextEntry(replies[index + 1]),
      ]),
      customEntry("opencandle-workflow-complete", {}),
    ];
  }

  it("uses the user's own words for a workflow turn and skips its step prompts (#248)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager(
        workflowTurn(
          "I own 100 AMD shares at $160. Covered call?",
          ["STEP ONE: You MUST fetch the chain.", "STEP TWO: rank the contracts."],
          ["Fetched.", "Here is the ranked AMD covered call."],
        ),
      ),
    );
    expect(turns).toEqual([
      { role: "user", text: "I own 100 AMD shares at $160. Covered call?" },
      { role: "assistant", text: "Here is the ranked AMD covered call." },
    ]);
  });

  it("reads an original-input marker written after the user message (#248)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("EXPANDED PROMPT for AMD"),
        customEntry("opencandle-user-input", { original: "covered calls on AMD?" }),
        assistantTextEntry("Here you go."),
      ]),
    );
    expect(turns).toEqual([
      { role: "user", text: "covered calls on AMD?" },
      { role: "assistant", text: "Here you go." },
    ]);
  });

  it("keeps a user-typed turn sent while a workflow never completed (#248)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        customEntry("opencandle-workflow", { workflow: "options_screener" }),
        customEntry("opencandle-user-input", { original: "covered calls on AMD?" }),
        userTextEntry("STEP ONE prompt"),
        assistantTextEntry("partial"),
        customEntry("opencandle-route-context", {}),
        userTextEntry("never mind, what is AMD's P/E?"),
        assistantTextEntry("About 40."),
      ]),
    );
    expect(turns).toEqual([
      { role: "user", text: "covered calls on AMD?" },
      { role: "assistant", text: "partial" },
      { role: "user", text: "never mind, what is AMD's P/E?" },
      { role: "assistant", text: "About 40." },
    ]);
  });

  it("keeps a stated basis across a real options-screener workflow turn (#248)", async () => {
    const original =
      "I own 100 AMD shares with a cost basis of $160 a share. What covered call should I sell?";
    const statedSource = { turn: 0, span: "cost basis of $160 a share", kind: "per_share" };
    const routerFor = (entities: Record<string, unknown>) => ({
      async complete() {
        return JSON.stringify({
          routeKind: "workflow_dispatch",
          workflow: "options_screener",
          entities: { symbols: ["AMD"], heldSymbol: "AMD", ...entities },
          slots: {},
          preference_updates: [],
          missing_required: [],
          reasoning: "covered call",
        });
      },
    });
    const coord = new SessionCoordinator();
    const opening = await route(
      { text: original, priorTurns: [], profileSnapshot: {}, recentWorkflowRuns: [] },
      routerFor({ costBasis: 160, costBasisSource: statedSource }),
    );
    const resolution = resolveOptionsScreenerSlots(
      {
        symbols: ["AMD"],
        heldSymbol: "AMD",
        optionStrategy: "covered_call",
        costBasis: 160,
        shareQuantity: 100,
      },
      {},
    );
    const steps = buildOptionsScreenerWorkflowDefinition(resolution, original).steps.map(
      (step) => step.prompt,
    );
    const session = fakeSessionManager(
      workflowTurn(
        original,
        steps,
        steps.map((_, index) => `AMD step ${index + 1} done.`),
        opening,
      ),
    );
    const base = coord.buildRouterContextBase(session);
    const text = "What about a longer expiry instead, around 60 days out?";
    const routed = await route(
      { ...base, text },
      routerFor({ costBasis: 160, costBasisSource: statedSource }),
    );

    expect(steps.length).toBeGreaterThan(0);
    expect(base.priorTurns[0]).toEqual({ role: "user", text: original });
    expect(routed.entities.costBasis).toBe(160);
    expect(routed.entities.costBasisFrom).toBe("earlier_turn");
  });

  describe("a cost basis the user stated earlier carries into follow-ups (#248)", () => {
    const opening =
      "I own 100 AMD shares with a cost basis of $160 a share. What covered call should I sell?";
    const statedSource = { turn: 0, span: "cost basis of $160 a share", kind: "per_share" };

    function routerReturning(entities: Record<string, unknown>) {
      return {
        async complete() {
          return JSON.stringify({
            routeKind: "workflow_dispatch",
            workflow: "options_screener",
            entities: { symbols: ["AMD"], heldSymbol: "AMD", ...entities },
            slots: {},
            preference_updates: [],
            missing_required: [],
            reasoning: "covered call",
          });
        },
      };
    }

    function stepsFor(original: string, costBasis?: number) {
      const resolution = resolveOptionsScreenerSlots(
        {
          symbols: ["AMD"],
          heldSymbol: "AMD",
          optionStrategy: "covered_call",
          costBasis,
          shareQuantity: 100,
        },
        {},
      );
      return buildOptionsScreenerWorkflowDefinition(resolution, original).steps.map(
        (step) => step.prompt,
      );
    }

    /** Routes one typed turn against the session so far and appends it as a real workflow turn. */
    async function userTurn(
      coord: SessionCoordinator,
      entries: SessionEntry[],
      text: string,
      entities: Record<string, unknown>,
      portfolioPositions: Array<{ symbol: string; quantity: number; costBasis?: number }> = [],
    ) {
      const base = coord.buildRouterContextBase(fakeSessionManager(entries));
      const output = await route({ ...base, text, portfolioPositions }, routerReturning(entities));
      const steps = stepsFor(text, output.entities.costBasis);
      entries.push(
        ...workflowTurn(
          text,
          steps,
          steps.map((_, index) => `AMD step ${index + 1} done.`),
          output,
        ),
      );
      return output;
    }

    async function afterOpening() {
      const coord = new SessionCoordinator();
      const entries: SessionEntry[] = [];
      const first = await userTurn(coord, entries, opening, {
        costBasis: 160,
        costBasisSource: statedSource,
      });
      expect(first.entities.costBasis).toBe(160);
      return { coord, entries };
    }

    it("carries the basis into a follow-up the router gives none for", async () => {
      const { coord, entries } = await afterOpening();

      const followUp = await userTurn(
        coord,
        entries,
        "What about a longer expiry instead, around 60 days out?",
        {},
      );

      expect(followUp.entities.costBasis).toBe(160);
      expect(followUp.entities.costBasisFrom).toBe("earlier_turn");
      expect(resolveOptionsScreenerSlots(followUp.entities, {}).sources.costBasis).toBe(
        "prior_context",
      );
      // And again a turn later: the carried basis keeps the user's citation.
      const third = await userTurn(coord, entries, "And for 30 days out?", {});
      expect(third.entities.costBasis).toBe(160);
    });

    it("stops carrying once a later turn names another amount", async () => {
      const hypothetical = await afterOpening();
      const asked = await userTurn(
        hypothetical.coord,
        hypothetical.entries,
        "What if my basis were $140?",
        {},
      );
      const strike = await afterOpening();
      const atStrike = await userTurn(strike.coord, strike.entries, "What about at $500?", {});

      expect(asked.entities.costBasis).toBeUndefined();
      expect(asked.diagnostics.map(({ code }) => code)).toContain("cost_basis_not_carried");
      expect(atStrike.entities.costBasis).toBeUndefined();
    });

    it("carries the corrected basis once the router keeps a correction", async () => {
      const { coord, entries } = await afterOpening();
      const corrected = await userTurn(coord, entries, "Actually my basis is $140 a share.", {
        costBasis: 140,
        costBasisSource: { turn: 2, span: "my basis is $140 a share", kind: "per_share" },
      });
      const followUp = await userTurn(coord, entries, "What about 60 days out?", {});

      expect(corrected.entities.costBasis).toBe(140);
      expect(followUp.entities.costBasis).toBe(140);
      expect(followUp.entities.costBasisFrom).toBe("earlier_turn");
    });

    it("does not carry the basis into a follow-up about another holding", async () => {
      const { coord, entries } = await afterOpening();
      const other = await userTurn(coord, entries, "What about covered calls on NVDA instead?", {
        symbols: ["NVDA"],
        heldSymbol: "NVDA",
      });
      const misread = await userTurn(
        coord,
        entries,
        "What about covered calls on NVDA instead?",
        {},
      );

      expect(other.entities.costBasis).toBeUndefined();
      expect(misread.entities.costBasis).toBeUndefined();
    });

    it("does not rescue a router basis dropped as ungrounded", async () => {
      const { coord, entries } = await afterOpening();
      const dropped = await userTurn(coord, entries, "What about 60 days out?", { costBasis: 170 });

      expect(dropped.entities.costBasis).toBeUndefined();
      expect(dropped.diagnostics.map(({ code }) => code)).toContain("cost_basis_not_grounded");
    });

    it("prefers the basis the user stated in this session over a saved position", async () => {
      const { coord, entries } = await afterOpening();
      const followUp = await userTurn(coord, entries, "What about 60 days out?", {}, [
        { symbol: "AMD", quantity: 100, costBasis: 120 },
      ]);

      expect(followUp.entities.costBasis).toBe(160);
      expect(followUp.entities.costBasisFrom).toBe("earlier_turn");
    });

    it("re-derives the remembered basis from the stored session on reload, never across sessions", async () => {
      const { coord, entries } = await afterOpening();
      const reloaded = new SessionCoordinator();
      const remembered = coord.buildRouterContextBase(fakeSessionManager(entries));

      expect(remembered.rememberedCostBases).toEqual([
        { symbol: "AMD", costBasis: 160, source: statedSource, userTurns: [opening] },
      ]);
      expect(
        reloaded.buildRouterContextBase(fakeSessionManager(entries)).rememberedCostBases,
      ).toEqual(remembered.rememberedCostBases);
      expect(coord.buildRouterContextBase(fakeSessionManager([])).rememberedCostBases).toEqual([]);
    });

    it("forgets a basis whose cited words are no longer on the session branch", async () => {
      const { coord, entries } = await afterOpening();
      const router = entries.find(
        (entry) => entry.type === "custom" && entry.customType === "opencandle-router",
      );
      const branch = [router as SessionEntry, userTextEntry("Hello"), assistantTextEntry("Hi.")];

      expect(coord.buildRouterContextBase(fakeSessionManager(branch)).rememberedCostBases).toEqual(
        [],
      );
    });

    it("makes a no-ticker correction the latest basis for its holding", async () => {
      const { coord, entries } = await afterOpening();
      const corrected = await userTurn(coord, entries, "Actually, my cost basis is $150 a share", {
        symbols: [],
        heldSymbol: undefined,
        costBasis: 150,
        costBasisSource: { turn: 2, span: "$150 a share", kind: "per_share" },
      });
      const carried = await userTurn(coord, entries, "What about 45 days out instead?", {});
      const repeatsOld = await userTurn(coord, entries, "And 30 days out?", { costBasis: 160 });

      expect(corrected.entities.costBasis).toBe(150);
      expect(carried.entities.costBasis).toBe(150);
      expect(repeatsOld.entities.costBasis).toBeUndefined();
    });
  });

  it("ignores an original-input marker a stopped run left without its user message (#248)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        customEntry("opencandle-user-input", {
          original: "Here is my statement: AAPL bought at $140.",
          attachments: [{ kind: "text", label: "statement.txt" }],
        }),
        customEntry("opencandle-run-cancelled", { text: "Here is my statement" }),
        customEntry("opencandle-router", { output: {} }),
        customEntry("opencandle-route-context", {}),
        userTextEntry("My AAPL basis is $150. Covered call?"),
        assistantTextEntry("Sell the AAPL 160 call."),
      ]),
    );

    expect(turns).toEqual([
      { role: "user", text: "My AAPL basis is $150. Covered call?" },
      { role: "assistant", text: "Sell the AAPL 160 call." },
    ]);
  });

  it("ignores an original-input marker followed by an answer before any user message (#248)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        customEntry("opencandle-user-input", { original: "Old words at $140." }),
        assistantTextEntry("Setup message."),
        userTextEntry("My AAPL basis is $150. Covered call?"),
      ]),
    );

    expect(turns.at(-1)).toEqual({ role: "user", text: "My AAPL basis is $150. Covered call?" });
  });

  it("remembers a basis typed alongside a GUI attachment for the next turn (#248)", async () => {
    const coord = new SessionCoordinator();
    const typed = "My AAPL basis is $150. Covered call?";
    const dispatched = [typed, attachedBlock("report", ["AAPL closed at $231.40"])].join("\n\n");
    const output = await route(
      { ...coord.buildRouterContextBase(fakeSessionManager([])), text: dispatched },
      {
        async complete() {
          return JSON.stringify({
            routeKind: "agent_task",
            entities: {
              symbols: ["AAPL"],
              costBasis: 150,
              costBasisSource: { turn: 0, span: "$150", kind: "per_share" },
            },
            slots: {},
            preference_updates: [],
            missing_required: [],
            reasoning: "basis",
          });
        },
      },
    );
    const branch = [
      customEntry("opencandle-router", { output }),
      customEntry("opencandle-route-context", {}),
      userTextEntry(dispatched),
      customEntry("opencandle-user-input", {
        original: typed,
        attachments: [{ kind: "report", label: "Latest report" }],
      }),
      assistantTextEntry("Sell the AAPL 175 call."),
    ];

    expect(output.entities.costBasisCitation?.text).toBe(typed);
    expect(coord.buildRouterContextBase(fakeSessionManager(branch)).rememberedCostBases).toEqual([
      expect.objectContaining({ symbol: "AAPL", costBasis: 150 }),
    ]);
  });

  it("returns empty array for an empty branch", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(fakeSessionManager([]));
    expect(turns).toEqual([]);
  });

  it("returns a single user message when the branch has only one", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(fakeSessionManager([userTextEntry("tell me about NVDA")]));
    expect(turns).toEqual([{ role: "user", text: "tell me about NVDA" }]);
  });

  it("accepts user messages with plain-string content", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(fakeSessionManager([userStringEntry("hello world")]));
    expect(turns).toEqual([{ role: "user", text: "hello world" }]);
  });

  it("excludes tool-result messages from priorTurns", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("analyze NVDA"),
        toolResultEntry('{"price": 500}'),
        assistantTextEntry("NVDA looks strong."),
      ]),
    );
    expect(turns).toEqual([
      { role: "user", text: "analyze NVDA" },
      { role: "assistant", text: "NVDA looks strong." },
    ]);
  });

  it("excludes aborted assistant turns with no text content", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([userTextEntry("run the analysis"), assistantEmptyEntry()]),
    );
    expect(turns).toEqual([{ role: "user", text: "run the analysis" }]);
  });

  it("excludes assistant turns that contain only tool-call blocks (no text)", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("quote NVDA"),
        assistantToolOnlyEntry("get_stock_quote"),
        assistantTextEntry("NVDA is at $500."),
      ]),
    );
    expect(turns).toEqual([
      { role: "user", text: "quote NVDA" },
      { role: "assistant", text: "NVDA is at $500." },
    ]);
  });

  it("keeps assistant mixed-content messages using only their text blocks", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("fetch it"),
        assistantMixedEntry("Fetching now.", "get_stock_quote"),
      ]),
    );
    expect(turns).toEqual([
      { role: "user", text: "fetch it" },
      { role: "assistant", text: "Fetching now." },
    ]);
  });

  it("skips compaction and branch_summary entries between root and leaf", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("turn 1"),
        assistantTextEntry("reply 1"),
        compactionEntry("summary of prior conversation"),
        branchSummaryEntry("abandoned branch summary"),
        userTextEntry("turn 2"),
        assistantTextEntry("reply 2"),
      ]),
    );
    // Compaction + branch_summary contribute nothing — no synthesized messages.
    expect(turns).toEqual([
      { role: "user", text: "turn 1" },
      { role: "assistant", text: "reply 1" },
      { role: "user", text: "turn 2" },
      { role: "assistant", text: "reply 2" },
    ]);
  });

  it("slices to the last 5 qualifying entries when the branch has more", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("u1"),
        assistantTextEntry("a1"),
        userTextEntry("u2"),
        assistantTextEntry("a2"),
        userTextEntry("u3"),
        assistantTextEntry("a3"),
        userTextEntry("u4"),
      ]),
    );
    // 7 qualifying entries → keep the last 5; u1 and a1 are dropped.
    expect(turns).toHaveLength(5);
    expect(turns).toEqual([
      { role: "user", text: "u2" },
      { role: "assistant", text: "a2" },
      { role: "user", text: "u3" },
      { role: "assistant", text: "a3" },
      { role: "user", text: "u4" },
    ]);
  });

  it("orders entries oldest → newest, matching getBranch root→leaf order", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([
        userTextEntry("first"),
        assistantTextEntry("second"),
        userTextEntry("third"),
      ]),
    );
    expect(turns.map((t) => t.text)).toEqual(["first", "second", "third"]);
  });

  it("respects a custom max parameter", () => {
    const coord = new SessionCoordinator();
    const turns = coord.buildPriorTurns(
      fakeSessionManager([userTextEntry("one"), userTextEntry("two"), userTextEntry("three")]),
      2,
    );
    expect(turns.map((t) => t.text)).toEqual(["two", "three"]);
  });
});

describe("SessionCoordinator.buildRouterContextBase", () => {
  it("includes priorTurns alongside profile + recent runs", () => {
    const coord = new SessionCoordinator();
    const mgr = fakeSessionManager([userTextEntry("hello"), assistantTextEntry("hi")]);
    const ctx = coord.buildRouterContextBase(mgr);
    expect(ctx.priorTurns).toEqual([
      { role: "user", text: "hello" },
      { role: "assistant", text: "hi" },
    ]);
    expect(ctx.profileSnapshot).toEqual({});
    expect(ctx.portfolioPositions).toEqual([]);
    expect(ctx.recentWorkflowRuns).toEqual([]);
  });

  it("loads canonical portfolio lots for router context", () => {
    const db = initDatabase(":memory:");
    const service = new MarketStateService(db);
    service.addPortfolioLot({
      instrument: {
        symbol: "AMD",
        assetType: "equity",
        provider: "yahoo",
      },
      quantity: 100,
      avgCost: 51,
      currency: "USD",
    });
    const coord = new SessionCoordinator({ stateDatabaseFactory: () => db });
    coord.initSession("router-market-state");

    const ctx = coord.buildRouterContextBase(fakeSessionManager([]));

    expect(ctx.portfolioPositions).toEqual([
      { symbol: "AMD", quantity: 100, costBasis: 51, currency: "USD" },
    ]);
  });
});

describe("SessionCoordinator.buildSystemPrompt saved market state", () => {
  const originalEnv = process.env.OPENCANDLE_HOME;
  let openCandleHome: string | null = null;

  afterEach(() => {
    if (originalEnv == null) {
      delete process.env.OPENCANDLE_HOME;
    } else {
      process.env.OPENCANDLE_HOME = originalEnv;
    }
    if (openCandleHome) {
      rmSync(openCandleHome, { recursive: true, force: true });
      openCandleHome = null;
    }
  });

  it("includes portfolio, watchlist, alerts, and reports in prompt context", () => {
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-market-state-context-"));
    process.env.OPENCANDLE_HOME = openCandleHome;

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const asts = {
      symbol: "ASTS",
      assetType: "equity",
      name: "AST SpaceMobile, Inc.",
      exchange: "NMS",
      currency: "USD",
      provider: "yahoo",
    };
    const item = service.addWatchlistItem({
      instrument: asts,
    });
    service.addPortfolioLot({
      instrument: asts,
      quantity: 40,
      avgCost: 28,
      currency: "USD",
    });
    service.createAlertRule({
      scopeType: "instrument",
      instrumentId: item.instrumentId,
      conditionType: "price_crosses_above",
      conditionVersion: 1,
      condition: { threshold: 55, field: "last_price" },
      timeframe: "quote",
      cooldownSeconds: 3600,
    });
    const template = service.createReportTemplate({
      name: "Morning watchlist",
      reportType: "watchlist_daily",
      cadence: "daily",
      timezone: "America/Toronto",
      localTime: "08:00",
      config: { targets: { default_watchlist: true } },
      enabled: true,
    });
    service.recordReportRun({
      templateId: template.id,
      status: "completed",
      summary: { symbols: ["ASTS"] },
      errors: [],
    });
    db.close();

    const coord = new SessionCoordinator({
      stateDatabaseFactory: initDefaultDatabase,
    });
    coord.initSession("test-session");
    const prompt = coord.buildSystemPrompt(
      "base",
      undefined,
      undefined,
      resolvedTurnContext("agent_task"),
    );

    expect(prompt).toContain("Saved Market State");
    expect(prompt).toContain("ASTS");
    expect(prompt).toContain("40 @ $28.00");
    expect(prompt).toContain("cost basis $1120.00");
    expect(prompt).toContain("explicitly mention the saved quantity, average cost, and cost basis");
    expect(prompt).toContain("price_crosses_above");
    expect(prompt).toContain("Morning watchlist");
  });

  it("caps saved alert rules at eight and report templates at five in prompt context", () => {
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-market-state-context-"));
    process.env.OPENCANDLE_HOME = openCandleHome;

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const thresholds = Array.from({ length: 10 }, (_, index) => 101 + index);
    const item = service.addWatchlistItem({
      instrument: { symbol: "ASTS", assetType: "equity", currency: "USD", provider: "yahoo" },
    });
    for (const threshold of thresholds) {
      service.createAlertRule({
        scopeType: "instrument",
        instrumentId: item.instrumentId,
        conditionType: "price_crosses_above",
        conditionVersion: 1,
        condition: { threshold },
        timeframe: "quote",
        cooldownSeconds: 3600,
      });
      service.createReportTemplate({
        name: `Report ${threshold}`,
        reportType: "watchlist_daily",
        cadence: "daily",
        timezone: "America/Toronto",
        localTime: "08:00",
        config: {},
      });
    }
    db.close();

    const coord = new SessionCoordinator({ stateDatabaseFactory: initDefaultDatabase });
    coord.initSession("test-session");
    const prompt = coord.buildSystemPrompt(
      "base",
      undefined,
      undefined,
      resolvedTurnContext("agent_task"),
    );

    const alertsShown = thresholds.filter((value) => prompt.includes(`"threshold":${value}`));
    const reportsShown = thresholds.filter((value) => prompt.includes(`- Report ${value}:`));
    expect(alertsShown).toHaveLength(8);
    expect(reportsShown).toHaveLength(5);
  });

  it("does not inject saved market state into unrelated prompts without route context", () => {
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-market-state-context-"));
    process.env.OPENCANDLE_HOME = openCandleHome;

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    service.addPortfolioLot({
      instrument: {
        symbol: "ASTS",
        assetType: "equity",
        name: "AST SpaceMobile, Inc.",
        exchange: "NMS",
        currency: "USD",
        provider: "yahoo",
      },
      quantity: 40,
      avgCost: 28,
      currency: "USD",
    });
    db.close();

    const coord = new SessionCoordinator({
      stateDatabaseFactory: initDefaultDatabase,
    });
    coord.initSession("test-session");

    expect(coord.buildSystemPrompt("base")).not.toContain("Saved Market State");
    expect(
      coord.buildSystemPrompt("base", undefined, undefined, resolvedTurnContext("pass_through")),
    ).not.toContain("Saved Market State");
  });

  it("injects saved market state for rules-mode finance fallback turns carrying a fallback context", () => {
    openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-market-state-context-"));
    process.env.OPENCANDLE_HOME = openCandleHome;

    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    service.addPortfolioLot({
      instrument: {
        symbol: "RKLB",
        assetType: "equity",
        name: "Rocket Lab USA, Inc.",
        exchange: "NMS",
        currency: "USD",
        provider: "yahoo",
      },
      quantity: 150,
      avgCost: 18.4,
      currency: "USD",
    });
    db.close();

    const coord = new SessionCoordinator({
      stateDatabaseFactory: initDefaultDatabase,
    });
    coord.initSession("test-session");
    const prompt = coord.buildSystemPrompt("base", undefined, {
      assumptionsBlock: "",
      missingRequired: [],
      extraContext: "General finance question without a dispatched workflow.",
    });

    expect(prompt).toContain("Saved Market State");
    expect(prompt).toContain("RKLB");
  });
});

function resolvedTurnContext(routeKind: "agent_task" | "pass_through") {
  return buildResolvedTurnContext(
    {
      text: routeKind === "pass_through" ? "write a poem" : "how does space sector news affect me?",
      priorTurns: [],
      profileSnapshot: {},
      recentWorkflowRuns: [],
    },
    {
      routeKind,
      workflow: routeKind === "pass_through" ? undefined : "general_finance_qa",
      entities: { symbols: [] },
      slots: {},
      preference_updates: [],
      missing_required: [],
      tool_bundles: [],
      diagnostics: [],
      reasoning: "test context",
    },
  );
}
