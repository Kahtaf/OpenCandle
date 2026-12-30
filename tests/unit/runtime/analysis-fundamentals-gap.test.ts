import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildComprehensiveAnalysisDefinition } from "../../../src/analysts/orchestrator.js";
import { EVIDENCE_GAP_NOTICE_TYPE } from "../../../src/runtime/evidence-gap-notice.js";
import { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";

// User contract: an analysis that got no company fundamentals says so next to
// its verdict and never carries a confidence above the cap, whatever the model
// writes. The gap comes from the recorded tool results.

type Handler = (event: never) => void;
interface ToolCall {
  tool: string;
  symbol?: string;
  details: unknown;
}

const NO_KEY = { credentialRequired: { provider: "alpha_vantage", reason: "missing" } };
const OVERVIEW: ToolCall = { tool: "get_company_overview", details: { pe: 30, eps: 4 } };
const STATEMENTS: ToolCall = { tool: "get_financials", details: [{ revenue: 1 }] };
const NO_OVERVIEW: ToolCall = { tool: "get_company_overview", details: NO_KEY };
const NO_STATEMENTS: ToolCall = { tool: "get_financials", details: [] };

const synthesis = (confidence: string, gaps = "NONE") =>
  `DATA GAPS: ${gaps}\nVERDICT: BUY\n${confidence}\nDEBATE WINNER: BULL\nREVERSAL CONDITION: Close below 100.`;

let idCounter = 0;
function entry(message: Record<string, unknown>): SessionEntry {
  idCounter += 1;
  return {
    type: "message",
    id: `gap-${idCounter}`,
    parentId: null,
    timestamp: new Date().toISOString(),
    message: { timestamp: Date.now(), ...message },
  } as unknown as SessionEntry;
}

/**
 * Runs "analyze NVDA" against a scripted model. `calls` are made in the
 * valuation step, `synthesisCalls` in synthesis, and `verdicts` answer the
 * synthesis prompt and then its correction.
 */
async function analyze(options: {
  calls: ToolCall[];
  synthesisCalls?: ToolCall[];
  verdicts: string[];
  earlier?: ToolCall[];
}) {
  vi.useFakeTimers();
  const entries: SessionEntry[] = [];
  const handlers = new Map<string, Handler[]>();
  const emit = (name: string, event: unknown) => {
    for (const handler of handlers.get(name) ?? []) handler(event as never);
  };
  for (const [index, call] of (options.earlier ?? []).entries()) {
    const id = `earlier-${index}`;
    const args = { symbol: call.symbol ?? "NVDA" };
    entries.push(
      entry({
        role: "assistant",
        content: [{ type: "toolCall", id, name: call.tool, arguments: args }],
      }),
      entry({ role: "toolResult", toolCallId: id, toolName: call.tool, details: call.details }),
    );
  }
  const verdicts = [...options.verdicts];
  const prompts: string[] = [];
  const reply = (prompt: string): { calls?: ToolCall[]; text: string } => {
    if (prompt.includes("**[Synthesis]**")) {
      return { calls: options.synthesisCalls, text: verdicts.shift() ?? "" };
    }
    if (prompt.includes("**[Valuation Analyst]**")) {
      return { calls: options.calls, text: "SIGNAL: BUY\nCONVICTION: 7\nTHESIS: Cheap." };
    }
    if (prompt.includes("Analyst]**") || prompt.includes("**[Risk Manager]**")) {
      return { text: "SIGNAL: BUY\nCONVICTION: 7\nTHESIS: Strong." };
    }
    if (prompt.includes("**[Bull Researcher]**")) {
      return { text: "BULL THESIS: Up.\nKEY RISK TO THIS THESIS: Down." };
    }
    if (prompt.includes("**[Bear Researcher]**")) {
      return { text: "BEAR THESIS: Down.\nWHAT WOULD CHANGE MY MIND: Up." };
    }
    if (prompt.includes("**[Validation Check]**")) return { text: "VALIDATED" };
    if (prompt.includes("Begin comprehensive analysis")) return { text: "Quote fetched." };
    return { text: verdicts.shift() ?? "" };
  };
  const pi = {
    on: vi.fn((name: string, handler: Handler) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    }),
    sendUserMessage: vi.fn((prompt: string) => {
      prompts.push(prompt);
      entries.push(entry({ role: "user", content: [{ type: "text", text: prompt }] }));
      setTimeout(() => {
        const { calls = [], text } = reply(prompt);
        for (const [index, call] of calls.entries()) {
          const toolCallId = `${prompts.length}-${index}`;
          const args = { symbol: call.symbol ?? "NVDA" };
          emit("tool_execution_start", { toolCallId, toolName: call.tool, args });
          emit("tool_execution_end", {
            toolCallId,
            toolName: call.tool,
            result: { content: [{ type: "text", text: "result" }], details: call.details },
            isError: false,
          });
        }
        emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: text } });
        entries.push(
          entry({ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }),
        );
      }, 10);
    }),
    appendEntry: vi.fn(),
    sendMessage: vi.fn(),
  };
  const ctx = {
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: { notify: vi.fn() },
    sessionManager: { getEntries: () => entries, getBranch: () => entries },
  };
  const coordinator = new SessionCoordinator();
  coordinator.executeWorkflow(
    pi as never,
    buildComprehensiveAnalysisDefinition("NVDA"),
    ctx as never,
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await coordinator.waitForActiveWorkflow();

  const notices = pi.sendMessage.mock.calls
    .map(([message]) => message as { customType: string; content: Array<{ text: string }> })
    .filter((message) => message.customType === EVIDENCE_GAP_NOTICE_TYPE)
    .map((message) => message.content[0].text);
  const promptWith = (marker: string) => prompts.find((prompt) => prompt.includes(marker)) ?? "";
  const status = pi.appendEntry.mock.calls.find(
    ([type]) => type === "opencandle-workflow-complete",
  )?.[1]?.status;
  return { notices, prompts, promptWith, status };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("missing company fundamentals in a full analysis", () => {
  it("gives synthesis and validation the gap and the confidence limit, and ends with the notice", async () => {
    const run = await analyze({
      calls: [NO_OVERVIEW, NO_STATEMENTS],
      verdicts: [synthesis("CONFIDENCE: 5", "company fundamentals")],
    });

    for (const marker of ["**[Synthesis]**", "**[Validation Check]**"]) {
      expect(run.promptWith(marker)).toContain("Company fundamentals for NVDA are missing");
      expect(run.promptWith(marker)).toContain("limited to 5 out of 10");
    }
    // The bull and bear may still fetch the data, so they are not told it is final.
    expect(run.promptWith("**[Bull Researcher]**")).not.toContain("are missing");
    expect(run.prompts).toHaveLength(10);
    expect(run.status).toBe("completed");
    expect(run.notices).toEqual([
      expect.stringMatching(
        /^Company fundamentals for NVDA are missing.*limited to 5 out of 10\.$/,
      ),
    ]);
  });

  it("asks for a corrected verdict when the confidence ignores the gap", async () => {
    const run = await analyze({
      calls: [NO_OVERVIEW],
      verdicts: [synthesis("**CONFIDENCE:** 7/10"), synthesis("CONFIDENCE: 4", "fundamentals")],
    });

    const correction = run.prompts.at(-2) ?? "";
    expect(correction).toContain("CONFIDENCE");
    expect(correction).toContain("DATA GAPS");
    expect(run.status).toBe("completed");
    expect(run.notices).toHaveLength(1);
    expect(run.notices[0]).not.toContain("Read it as");
  });

  it("overrules a confidence the model will not lower", async () => {
    const run = await analyze({
      calls: [NO_OVERVIEW],
      verdicts: [synthesis("CONFIDENCE: 7"), synthesis("CONFIDENCE: 8")],
    });

    expect(run.status).toBe("completed");
    expect(run.notices[0]).toContain("states a confidence of 8 out of 10");
    expect(run.notices[0]).toContain("Read it as no higher than 5");
  });

  it("counts fundamentals that were never requested as missing", async () => {
    const run = await analyze({
      calls: [{ ...OVERVIEW, symbol: "AMD" }],
      verdicts: [synthesis("CONFIDENCE: 5", "fundamentals")],
    });
    expect(run.notices[0]).toContain("Company fundamentals for NVDA are missing");
  });

  it("says when only the cash flow estimate has statement data behind it", async () => {
    const run = await analyze({
      calls: [NO_OVERVIEW, { tool: "compute_dcf", details: { intrinsicValue: 90 } }],
      verdicts: [synthesis("CONFIDENCE: 5", "fundamentals")],
    });
    expect(run.notices[0]).toContain("discounted cash flow estimate used cash flow statements");
  });

  it("names a partly missing set without limiting the confidence", async () => {
    const run = await analyze({
      calls: [OVERVIEW, NO_STATEMENTS],
      verdicts: [synthesis("CONFIDENCE: 8", "financial statements")],
    });
    expect(run.notices).toEqual([
      expect.stringContaining("annual financial statements (revenue, income, cash flow)"),
    ]);
    expect(run.notices[0]).not.toContain("limited to");
    expect(run.prompts).toHaveLength(10);
  });

  it.each([
    ["the fundamentals were fetched", { calls: [OVERVIEW, STATEMENTS] }],
    ["a failed call was retried with success", { calls: [NO_OVERVIEW, OVERVIEW, STATEMENTS] }],
    ["an earlier turn had fetched them", { calls: [], earlier: [OVERVIEW, STATEMENTS] }],
    [
      "synthesis fetched them itself",
      { calls: [NO_OVERVIEW], synthesisCalls: [OVERVIEW, STATEMENTS] },
    ],
    ...["ETF", "CRYPTOCURRENCY", "INDEX", "FUTURE", "CURRENCY"].map(
      (instrumentType): [string, { calls: ToolCall[] }] => [
        `the quote lists the symbol as ${instrumentType}, which has none`,
        { calls: [{ tool: "get_stock_quote", details: { instrumentType } }, NO_OVERVIEW] },
      ],
    ),
  ])("adds nothing when %s", async (_name, script) => {
    const run = await analyze({ ...script, verdicts: [synthesis("CONFIDENCE: 8")] });
    expect(run.status).toBe("completed");
    expect(run.notices).toEqual([]);
    expect(run.prompts).toHaveLength(10);
  });
});
