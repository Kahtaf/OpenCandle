import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PortfolioSlots, SlotResolution } from "../../../src/routing/types.js";
import type { EvidenceRecord } from "../../../src/runtime/evidence.js";
import {
  EVIDENCE_GAP_NOTICE_TYPE,
  UNMET_REQUEST_NOTICE_TYPE,
} from "../../../src/runtime/evidence-gap-notice.js";
import type {
  PromptOutputValidation,
  PromptValidationContext,
  WorkflowDefinition,
} from "../../../src/runtime/prompt-step.js";
import { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";
import { buildPortfolioWorkflowDefinition } from "../../../src/workflows/portfolio-builder.js";

type Handler = (event: never) => void;

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `peg-e${idCounter}`;
}

function userTextEntry(text: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: { role: "user", content: [{ type: "text", text }], timestamp: Date.now() },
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

function makeResolution(overrides: Partial<PortfolioSlots> = {}): SlotResolution<PortfolioSlots> {
  const resolved: PortfolioSlots = {
    budget: 10_000,
    riskProfile: "balanced",
    timeHorizon: "1y_plus",
    assetScope: "diversified_etf_building_blocks",
    positionCount: 6,
    maxSinglePositionPct: 20,
    ...overrides,
  };
  return {
    resolved,
    sources: {
      budget: "user",
      riskProfile: "default",
      timeHorizon: "default",
      assetScope: "default",
      positionCount: "default",
      maxSinglePositionPct: "default",
    },
    defaultsUsed: [
      "riskProfile",
      "timeHorizon",
      "assetScope",
      "positionCount",
      "maxSinglePositionPct",
    ],
    missingRequired: [],
  };
}

interface ToolScript {
  tool: string;
  args?: Record<string, unknown>;
  /** Undefined models an unavailable result (`details: null`). */
  details?: unknown;
  isError?: boolean;
}

interface TurnScript {
  tools?: ToolScript[];
  text: string;
}

const VALID_TABLE = `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares | Role | Analyst Rationale |
| --- | --- | --- | --- | --- | --- | --- |
| VOO | 18% | $1,800.00 | $474.96 | 3 | Core US Equity | Core growth. |
| VXUS | 18% | $1,800.00 | $60.50 | 29 | International Equity | Global diversification. |
| BND | 18% | $1,800.00 | $72.33 | 24 | Core US Fixed Income | Stability. |
| SHY | 16% | $1,600.00 | $80.20 | 19 | Short-Duration Stability | Capital preservation. |
| TIP | 15% | $1,500.00 | $108.68 | 13 | Inflation Protection | Inflation hedge. |
| BNDX | 15% | $1,500.00 | $46.50 | 32 | International Fixed Income | Global bonds. |`;

const UNPRICED_TABLE = `| Symbol | Allocation % | Role |
| --- | --- | --- |
| VOO | 18% | Core US Equity |
| VXUS | 18% | International Equity |
| BND | 18% | Core US Fixed Income |
| SHY | 16% | Short-Duration Stability |
| TIP | 15% | Inflation Protection |
| BNDX | 15% | International Fixed Income |`;

/** A successful quote for each VALID_TABLE row, at the price the table shows. */
const QUOTED_CANDIDATES: ToolScript[] = [
  ["VOO", 474.96],
  ["VXUS", 60.5],
  ["BND", 72.33],
  ["SHY", 80.2],
  ["TIP", 108.68],
  ["BNDX", 46.5],
].map(([symbol, price]) => ({
  tool: "get_stock_quote",
  args: { symbol },
  details: { symbol, price },
}));

/** Stage markers taken from the live portfolio workflow prompts. */
function stageOf(
  prompt: string,
): "fetch" | "risk" | "synthesize" | "fetch_repair" | "risk_repair" | "synthesize_repair" {
  if (prompt.includes("Identify candidate holdings")) return "fetch";
  if (prompt.includes("Now review the risk and diversification")) return "risk";
  if (prompt.includes("Present the final portfolio draft")) return "synthesize";
  if (prompt.includes("usable market price evidence")) return "fetch_repair";
  if (prompt.includes("usable risk or correlation evidence")) return "risk_repair";
  if (prompt.includes("failed deterministic validation")) return "synthesize_repair";
  throw new Error(`unrecognized portfolio prompt: ${prompt.slice(0, 80)}`);
}

function startHarness(
  respond: (prompt: string) => TurnScript,
  slots: Partial<PortfolioSlots> = {},
) {
  vi.useFakeTimers();
  const coord = new SessionCoordinator();
  const entries: SessionEntry[] = [];
  const handlers = new Map<string, Handler[]>();
  const emit = (name: string, event: unknown) => {
    for (const handler of handlers.get(name) ?? []) handler(event as never);
  };
  const sentPrompts: string[] = [];
  let toolSeq = 0;

  const pi = {
    on: vi.fn((name: string, handler: Handler) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    }),
    sendUserMessage: vi.fn((prompt: string) => {
      sentPrompts.push(prompt);
      entries.push(userTextEntry(prompt));
      const script = respond(prompt);
      setTimeout(() => {
        for (const call of script.tools ?? []) {
          toolSeq += 1;
          const id = `tc-${toolSeq}`;
          emit("tool_execution_start", {
            toolCallId: id,
            toolName: call.tool,
            args: call.args ?? {},
          });
          emit("tool_execution_end", {
            toolCallId: id,
            toolName: call.tool,
            result: {
              content: [{ type: "text", text: `${call.tool} result` }],
              details: call.details === undefined ? null : call.details,
            },
            isError: call.isError === true,
          });
        }
        emit("message_update", {
          assistantMessageEvent: { type: "text_delta", delta: script.text },
        });
        entries.push(assistantTextEntry(script.text));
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

  coord.executeWorkflow(
    pi as never,
    buildPortfolioWorkflowDefinition(makeResolution(slots)),
    ctx as never,
  );

  return {
    coord,
    pi,
    sentPrompts,
    advance: async (ms = 4000) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

function promptsMatching(prompts: string[], marker: string): string[] {
  return prompts.filter((prompt) => prompt.includes(marker));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("portfolio workflow absent-evidence guard", () => {
  it("fails closed when a plausible draft was produced with zero tool evidence", async () => {
    const harness = startHarness(() => ({
      text: "| VOO | 18% | $474.96 |\n| VXUS | 18% | $60.50 |\nCorrelations are low and volatility is moderate.",
    }));

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(run?.steps.find((step) => step.stepType === "fetch_candidates")?.status).toBe("failed");
    expect(promptsMatching(harness.sentPrompts, "Present the final portfolio draft")).toHaveLength(
      0,
    );
    expect(promptsMatching(harness.sentPrompts, "usable market price evidence")).toHaveLength(1);
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "output_validation_failed",
      stepType: "fetch_candidates",
      errors: [expect.stringMatching(/no usable market price evidence/i)],
    });
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "portfolio_builder",
      status: "failed",
    });
    expect(harness.pi.appendEntry).not.toHaveBeenCalledWith(
      "opencandle-workflow-complete",
      expect.objectContaining({ status: "completed" }),
    );
  });

  it("permits progress once completed quote and risk evidence was captured", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: QUOTED_CANDIDATES,
            text: "Candidates: VOO, VXUS, BND, SHY, TIP, BNDX with quoted prices.",
          };
        case "risk":
          return {
            tools: [
              { tool: "analyze_risk", details: { symbol: "VOO", annualizedVolatility: 0.16 } },
            ],
            text: "Risk reviewed from returned metrics.",
          };
        default:
          return { text: VALID_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(run?.steps.map((step) => step.status)).toEqual(["completed", "completed", "completed"]);
    expect(promptsMatching(harness.sentPrompts, "usable market price evidence")).toHaveLength(0);
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "portfolio_builder",
      status: "completed",
    });
  });

  it("does not accept an error-only attempt as market evidence", async () => {
    const harness = startHarness(() => ({
      tools: [{ tool: "get_stock_quote", isError: true }],
      text: "| VOO | 18% | $474.96 |",
    }));

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(promptsMatching(harness.sentPrompts, "usable market price evidence")).toHaveLength(1);
  });

  it("collects evidence during the single repair attempt and then advances", async () => {
    const harness = startHarness((prompt) => {
      const stage = stageOf(prompt);
      if (stage === "fetch") {
        return { text: "| VOO | 18% | $474.96 | (no tool call)" };
      }
      if (stage === "fetch_repair") {
        return {
          tools: QUOTED_CANDIDATES,
          text: "Quoted candidates with real prices.",
        };
      }
      if (stage === "risk") {
        return {
          tools: [{ tool: "analyze_correlation", details: { matrix: { VOO: { VXUS: 0.4 } } } }],
          text: "Correlation reviewed.",
        };
      }
      return { text: VALID_TABLE };
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(promptsMatching(harness.sentPrompts, "usable market price evidence")).toHaveLength(1);
    expect(
      promptsMatching(harness.sentPrompts, "Now review the risk and diversification"),
    ).toHaveLength(1);
  });

  it("completes risk_review when a rejected risk call is corrected within the same step", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: QUOTED_CANDIDATES,
            text: "Quoted candidates with real prices.",
          };
        case "risk":
          return {
            tools: [
              // First call rejected (e.g. schema validation), then retried with a valid lookback.
              { tool: "analyze_risk", isError: true },
              { tool: "analyze_risk", details: { symbol: "VOO", annualizedVolatility: 0.16 } },
            ],
            text: "Risk reviewed from returned metrics.",
          };
        default:
          return { text: VALID_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(run?.steps.find((step) => step.stepType === "risk_review")?.status).toBe("completed");
    expect(
      promptsMatching(harness.sentPrompts, "usable risk or correlation evidence"),
    ).toHaveLength(0);
  });

  it("fails closed when fetch succeeds but risk evidence never arrives", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: QUOTED_CANDIDATES,
            text: "Quoted candidates with real prices.",
          };
        case "risk":
          // Fabricated risk prose with zero risk/correlation tool evidence.
          return { text: "Volatility is moderate and average correlation is 0.35." };
        case "risk_repair":
          return { text: "Still moderate; average correlation 0.35." };
        default:
          return { text: VALID_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(run?.steps.find((step) => step.stepType === "risk_review")?.status).toBe("failed");
    expect(
      promptsMatching(harness.sentPrompts, "usable risk or correlation evidence"),
    ).toHaveLength(1);
    expect(promptsMatching(harness.sentPrompts, "Present the final portfolio draft")).toHaveLength(
      0,
    );
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "portfolio_builder",
      status: "failed",
    });
  });

  it("completes with a disclosed risk gap when every risk call is unavailable after one repair", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: QUOTED_CANDIDATES,
            text: "Quoted candidates with real prices.",
          };
        case "risk":
        case "risk_repair":
          // Provider outage: every risk tool returns `details: null`.
          return {
            tools: [{ tool: "analyze_correlation" }, { tool: "analyze_risk" }],
            text: "Risk metrics were unavailable from the provider.",
          };
        default:
          return { text: VALID_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(run?.steps.map((step) => step.status)).toEqual(["completed", "completed", "completed"]);
    // The outage still gets exactly one repair attempt before degrading.
    expect(
      promptsMatching(harness.sentPrompts, "usable risk or correlation evidence"),
    ).toHaveLength(1);
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
      eventType: "evidence_gap_disclosed",
      stepType: "risk_review",
      errors: [expect.stringMatching(/no usable risk or correlation evidence/i)],
      disclosure: expect.stringMatching(/risk metrics were unavailable/i),
    });
    // Synthesis is told about the gap from captured evidence, not model prose.
    const [synthesisPrompt] = promptsMatching(
      harness.sentPrompts,
      "Present the final portfolio draft",
    );
    expect(synthesisPrompt).toMatch(/evidence gap/i);
    expect(synthesisPrompt).toMatch(/risk metrics were unavailable/i);
    expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-complete", {
      workflow: "portfolio_builder",
      status: "completed",
    });
    // A deterministic, visible notice flags the unchecked risk.
    expect(harness.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: EVIDENCE_GAP_NOTICE_TYPE,
        display: true,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              /risk metrics were unavailable.*volatility, drawdown, and correlation were not checked/i,
            ),
          },
        ],
      }),
      { triggerTurn: false },
    );
  });

  it("fails closed when every risk call errors instead of reporting an outage", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: QUOTED_CANDIDATES,
            text: "Quoted candidates with real prices.",
          };
        case "risk":
        case "risk_repair":
          return {
            tools: [{ tool: "analyze_risk", isError: true }],
            text: "Volatility is moderate.",
          };
        default:
          return { text: VALID_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(run?.steps.find((step) => step.stepType === "risk_review")?.status).toBe("failed");
    expect(
      promptsMatching(harness.sentPrompts, "usable risk or correlation evidence"),
    ).toHaveLength(1);
    expect(promptsMatching(harness.sentPrompts, "Present the final portfolio draft")).toHaveLength(
      0,
    );
    expect(harness.pi.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ customType: EVIDENCE_GAP_NOTICE_TYPE }),
      expect.anything(),
    );
  });

  it("does not degrade candidate selection when every price call is unavailable", async () => {
    const harness = startHarness(() => ({
      tools: [{ tool: "get_stock_quote" }],
      text: "| VOO | 18% | $474.96 |",
    }));

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(run?.steps.find((step) => step.stepType === "fetch_candidates")?.status).toBe("failed");
    expect(promptsMatching(harness.sentPrompts, "usable market price evidence")).toHaveLength(1);
  });

  it("completes a mixed-scope risk review that checks the coins with crypto history", async () => {
    const harness = startHarness(
      (prompt) => {
        switch (stageOf(prompt)) {
          case "fetch":
            return {
              tools: [
                ...QUOTED_CANDIDATES,
                { tool: "get_crypto_price", details: { id: "bitcoin", price: 60_000 } },
              ],
              text: "Quoted candidates with real prices.",
            };
          case "risk":
            return {
              tools: [
                { tool: "analyze_risk", details: { volatility: 0.2 } },
                { tool: "get_crypto_history", details: { id: "bitcoin", prices: [1, 2] } },
              ],
              text: "Stock risk and crypto volatility reviewed from dated history.",
            };
          default:
            return { text: VALID_TABLE };
        }
      },
      { assetScope: "stocks_and_crypto" },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(run?.steps.find((step) => step.stepType === "risk_review")?.status).toBe("completed");
    expect(
      promptsMatching(harness.sentPrompts, "usable risk or correlation evidence"),
    ).toHaveLength(0);
  });

  it("completes a mixed stock and crypto run whose table names crypto by provider id", async () => {
    const harness = startHarness(
      (prompt) => {
        switch (stageOf(prompt)) {
          case "fetch":
            return {
              tools: [
                { tool: "get_stock_quote", args: { symbol: "AAPL" }, details: { price: 200 } },
                { tool: "get_stock_quote", args: { symbol: "MSFT" }, details: { price: 450 } },
                {
                  tool: "get_crypto_price",
                  args: { id: "bitcoin" },
                  details: { id: "bitcoin", symbol: "btc", price: 48_000 },
                },
                {
                  tool: "get_crypto_price",
                  args: { id: "ethereum" },
                  details: { id: "ethereum", symbol: "eth", price: 1450 },
                },
              ],
              text: "Quoted candidates with real prices.",
            };
          case "risk":
            return {
              tools: [
                { tool: "analyze_risk", args: { symbol: "AAPL" }, details: { volatility: 0.2 } },
                { tool: "get_crypto_history", args: { id: "bitcoin" }, details: { bars: [1] } },
              ],
              text: "Risk reviewed.",
            };
          default:
            return {
              text: `Crypto risk: crypto is 40% of this portfolio, and its drawdown could not be measured from the fetched data.

| Symbol | Allocation % | Role |
| --- | --- | --- |
| AAPL | 30% | Core |
| MSFT | 30% | Core |
| bitcoin | 20% | Crypto core |
| ethereum | 20% | Crypto beta |`,
            };
        }
      },
      { assetScope: "stocks_and_crypto", positionCount: 4, maxSinglePositionPct: 30 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(promptsMatching(harness.sentPrompts, "failed deterministic validation")).toHaveLength(0);
    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
  });

  it("repairs an ETFs-and-crypto answer that omits the crypto risk disclosure and the tool drawdown (#375)", async () => {
    const table = `| Symbol | Allocation % | Role |
| --- | --- | --- |
| VOO | 40% | Core |
| BND | 30% | Ballast |
| BTC | 30% | Crypto |`;
    const harness = startHarness(
      (prompt) => {
        switch (stageOf(prompt)) {
          case "fetch":
            return {
              tools: [
                { tool: "get_stock_quote", args: { symbol: "VOO" }, details: { price: 600 } },
                { tool: "get_stock_quote", args: { symbol: "BND" }, details: { price: 70 } },
                {
                  tool: "get_crypto_price",
                  args: { id: "bitcoin", symbol: "BTC" },
                  details: { id: "bitcoin", symbol: "btc", price: 48_000 },
                },
              ],
              text: "Quoted candidates with real prices.",
            };
          case "risk":
            return {
              tools: [
                { tool: "analyze_risk", args: { symbol: "VOO" }, details: { volatility: 0.2 } },
                { tool: "analyze_correlation", args: { symbols: ["VOO", "BND"] }, details: {} },
                {
                  tool: "get_crypto_history",
                  args: { id: "bitcoin", symbol: "BTC" },
                  details: {
                    id: "bitcoin",
                    symbol: "BTC",
                    bars: [{ date: "2026-12-05", close: 48_000 }],
                    maxDrawdown: {
                      percent: 31.4,
                      peak: { date: "2026-03-01", price: 70_000 },
                      trough: { date: "2026-08-01", price: 48_000 },
                    },
                  },
                },
              ],
              text: "Risk reviewed.",
            };
          case "synthesize":
            return {
              text: `Bottom line: funds plus bitcoin.\n\n${table}\n\nPortfolio volatility: ~12%.`,
            };
          default:
            return {
              text: `Bottom line: funds plus bitcoin.\nCrypto risk: crypto is 30% of this portfolio, and BTC fell 31.4% from its high in the fetched history.\n\n${table}`,
            };
        }
      },
      { assetScope: "etfs_and_crypto", positionCount: 3, maxSinglePositionPct: 40 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const repairs = promptsMatching(harness.sentPrompts, "failed deterministic validation");
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toContain("cryptocurrency is 30% of the portfolio");
    expect(repairs[0]).toContain("BTC fell 31.4% from its high on 2026-03-01 to 2026-08-01");
    expect(repairs[0]).toContain("portfolio-level risk figure 12%");
    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
  });

  it("completes with one crypto risk notice when the repair still omits the disclosure (#375)", async () => {
    const table = `| Symbol | Allocation % | Role |
| --- | --- | --- |
| VOO | 40% | Core |
| BND | 30% | Ballast |
| BTC | 30% | Crypto |`;
    const harness = startHarness(
      (prompt) => {
        switch (stageOf(prompt)) {
          case "fetch":
            return {
              tools: [
                { tool: "get_stock_quote", args: { symbol: "VOO" }, details: { price: 600 } },
                { tool: "get_stock_quote", args: { symbol: "BND" }, details: { price: 70 } },
                {
                  tool: "get_crypto_price",
                  args: { id: "bitcoin", symbol: "BTC" },
                  details: { id: "bitcoin", symbol: "btc", price: 48_000 },
                },
              ],
              text: "Quoted candidates with real prices.",
            };
          case "risk":
            return {
              tools: [
                { tool: "analyze_risk", args: { symbol: "VOO" }, details: { volatility: 0.2 } },
                {
                  tool: "get_crypto_history",
                  args: { id: "bitcoin", symbol: "BTC" },
                  details: {
                    id: "bitcoin",
                    symbol: "BTC",
                    bars: [{ date: "2026-12-05", close: 48_000 }],
                    maxDrawdown: {
                      percent: 31.4,
                      peak: { date: "2026-03-01", price: 70_000 },
                      trough: { date: "2026-08-01", price: 48_000 },
                    },
                  },
                },
              ],
              text: "Risk reviewed.",
            };
          default:
            return { text: `Bottom line: funds plus bitcoin.\n\n${table}` };
        }
      },
      { assetScope: "etfs_and_crypto", positionCount: 3, maxSinglePositionPct: 40 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(promptsMatching(harness.sentPrompts, "failed deterministic validation")).toHaveLength(1);
    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(harness.pi.sendMessage).toHaveBeenCalledTimes(1);
    expect(harness.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: UNMET_REQUEST_NOTICE_TYPE,
        content: [
          {
            type: "text",
            text: "Crypto risk: cryptocurrency is 30% of this portfolio. In the fetched data, BTC fell 31.4% from its high on 2026-03-01 to 2026-08-01. The answer above does not state this risk; weigh it before investing.",
          },
        ],
      }),
      { triggerTurn: false },
    );
  });

  describe("when CoinGecko is down in a mixed stock and crypto run (#357)", () => {
    const tableWithSolPrice = (
      solPrice: string,
      solUnits: string,
    ) => `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares | Role |
| --- | --- | --- | --- | --- | --- |
| NVDA | 40% | $8,000 | $181.20 | 44 | Growth |
| MSFT | 40% | $8,000 | $452.10 | 17 | Core |
| SOL | 20% | $4,000 | ${solPrice} | ${solUnits} | Crypto |`;

    function startCoinGeckoOutage(synthesisRepair: string) {
      return startHarness(
        (prompt) => {
          switch (stageOf(prompt)) {
            case "fetch":
              return {
                tools: [
                  { tool: "get_stock_quote", args: { symbol: "NVDA" }, details: { price: 181.2 } },
                  { tool: "get_stock_quote", args: { symbol: "MSFT" }, details: { price: 452.1 } },
                  { tool: "get_crypto_price", args: { id: "solana" } },
                ],
                text: "NVDA and MSFT quoted; the SOL price was unavailable.",
              };
            case "risk":
              return {
                tools: [
                  { tool: "analyze_risk", args: { symbol: "NVDA" }, details: { volatility: 0.4 } },
                  { tool: "get_crypto_history", args: { id: "solana" } },
                ],
                text: "Risk reviewed.",
              };
            case "synthesize":
              // The price came from web-search prose, not a price tool.
              return { text: tableWithSolPrice("$180.00", "22.2") };
            default:
              return { text: synthesisRepair };
          }
        },
        { assetScope: "stocks_and_crypto", positionCount: 3, maxSinglePositionPct: 40 },
      );
    }

    it("sends the unsourced crypto price back for repair and accepts a disclosed gap", async () => {
      const harness = startCoinGeckoOutage(tableWithSolPrice("unavailable", "n/a"));

      await harness.advance();
      await harness.coord.waitForActiveWorkflow();

      const [repairPrompt] = promptsMatching(
        harness.sentPrompts,
        "failed deterministic validation",
      );
      expect(repairPrompt).toContain("no tool returned a price for SOL");
      expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
    });

    it("discloses a crypto risk gap instead of passing risk_review on stock risk alone (#362)", async () => {
      const harness = startHarness(
        (prompt) => {
          switch (stageOf(prompt)) {
            case "fetch":
              return {
                tools: [
                  { tool: "get_stock_quote", args: { symbol: "NVDA" }, details: { price: 181.2 } },
                  { tool: "get_stock_quote", args: { symbol: "MSFT" }, details: { price: 452.1 } },
                  { tool: "get_crypto_price", args: { id: "solana" } },
                ],
                text: "NVDA and MSFT quoted; the SOL price was unavailable.",
              };
            case "risk":
            case "risk_repair":
              return {
                tools: [
                  { tool: "analyze_risk", args: { symbol: "NVDA" }, details: { volatility: 0.4 } },
                  { tool: "analyze_risk", args: { symbol: "MSFT" }, details: { volatility: 0.3 } },
                  { tool: "get_crypto_history", args: { id: "solana", symbol: "SOL" } },
                ],
                text: "Risk reviewed.",
              };
            default:
              return {
                text: `Crypto risk: crypto is 20% of this portfolio, and its drawdown could not be measured from the fetched data.\n\n${tableWithSolPrice("unavailable", "n/a")}`,
              };
          }
        },
        { assetScope: "stocks_and_crypto", positionCount: 3, maxSinglePositionPct: 40 },
      );

      await harness.advance();
      await harness.coord.waitForActiveWorkflow();

      expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
      expect(harness.pi.appendEntry).toHaveBeenCalledWith("opencandle-workflow-event", {
        eventType: "evidence_gap_disclosed",
        stepType: "risk_review",
        errors: [expect.stringMatching(/cryptocurrency positions/)],
        disclosure: expect.stringMatching(
          /^Risk check incomplete for the cryptocurrency positions/,
        ),
      });
      expect(harness.pi.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          customType: EVIDENCE_GAP_NOTICE_TYPE,
          content: [
            {
              type: "text",
              text: expect.stringMatching(/Risk check incomplete for the cryptocurrency positions/),
            },
          ],
        }),
        { triggerTurn: false },
      );
    });

    it("fails the run when the repair still shows the unsourced price", async () => {
      const harness = startCoinGeckoOutage(tableWithSolPrice("$180.00", "22.2"));

      await harness.advance();
      await harness.coord.waitForActiveWorkflow();

      expect(promptsMatching(harness.sentPrompts, "failed deterministic validation")).toHaveLength(
        1,
      );
      expect(harness.coord.getRunner().getActiveRun()?.status).toBe("failed");
    });
  });

  it("preserves initial-attempt evidence across a repair when only session entries are available", async () => {
    const harness = startSessionEntryHarness();

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(harness.sentPrompts).toEqual([
      "probe initial prompt",
      "fetch the missing tool result again",
    ]);
    const output = run?.stepOutputs.get(0);
    // Replacement raw text comes from the repair attempt only.
    expect(output?.rawText).toBe("repair response text");
    // The initial attempt's tool evidence survives the repair.
    expect(output?.evidence.map(toolNameOf)).toEqual(
      expect.arrayContaining(["get_stock_quote", "get_stock_history"]),
    );
  });

  it("accepts a price comparison that returned usable aligned series", async () => {
    const harness = startHarness((prompt) => {
      switch (stageOf(prompt)) {
        case "fetch":
          return {
            tools: [{ tool: "get_price_comparison", details: usableComparisonDetails() }],
            text: "Compared the candidates from aligned series.",
          };
        case "risk":
          return {
            tools: [
              { tool: "analyze_risk", details: { symbol: "VOO", annualizedVolatility: 0.16 } },
            ],
            text: "Risk reviewed from returned metrics.",
          };
        default:
          // Indexed comparison series price no single holding, so the table
          // shows no prices.
          return { text: UNPRICED_TABLE };
      }
    });

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("completed");
    expect(
      promptsMatching(harness.sentPrompts, "Now review the risk and diversification"),
    ).toHaveLength(1);
  });

  it("does not let an empty-series price comparison authorize candidate selection", async () => {
    const harness = startHarness(() => ({
      tools: [{ tool: "get_price_comparison", details: emptyComparisonDetails() }],
      text: "| VOO | 18% | $474.96 |\nPrices are current and correlations are low.",
    }));

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    const run = harness.coord.getRunner().getActiveRun();
    expect(run?.status).toBe("failed");
    expect(run?.steps.find((step) => step.stepType === "fetch_candidates")?.status).toBe("failed");
    expect(promptsMatching(harness.sentPrompts, "Present the final portfolio draft")).toHaveLength(
      0,
    );
  });
});

describe("portfolio workflow with a requested stock/bond split (#374)", () => {
  const STOCK_FUND = { stocks: 99.9, bonds: 0, other: 0.1 };
  const BOND_FUND = { stocks: 0, bonds: 98.6, other: 1.4 };
  const quotes: ToolScript[] = [
    {
      tool: "get_stock_quote",
      args: { symbol: "SPY" },
      details: { price: 1, assetMix: STOCK_FUND },
    },
    {
      tool: "get_stock_quote",
      args: { symbol: "QQQ" },
      details: { price: 1, assetMix: STOCK_FUND },
    },
    {
      tool: "get_stock_quote",
      args: { symbol: "BND" },
      details: { price: 1, assetMix: BOND_FUND },
    },
    {
      tool: "get_stock_quote",
      args: { symbol: "AGG" },
      details: { price: 1, assetMix: BOND_FUND },
    },
  ];
  const table = (rows: Array<[string, number]>) =>
    [
      "| Symbol | Allocation % |",
      "|---|---|",
      ...rows.map(([s, pct]) => `| ${s} | ${pct}% |`),
    ].join("\n");

  function splitHarness(
    drafts: { first: string; repaired: string },
    slots: Partial<PortfolioSlots>,
  ) {
    return startHarness(
      (prompt) => {
        switch (stageOf(prompt)) {
          case "fetch":
            return { tools: quotes, text: "Quoted SPY, QQQ, BND and AGG." };
          case "risk":
            return {
              tools: [{ tool: "analyze_risk", details: { volatility: 0.15 } }],
              text: "Risk reviewed.",
            };
          case "synthesize_repair":
            return { text: drafts.repaired };
          default:
            return { text: drafts.first };
        }
      },
      { stockBondSplit: { stocks: 60, bonds: 40 }, ...slots },
    );
  }

  it("repairs a draft that misses the split and completes with the repaired one", async () => {
    const harness = splitHarness(
      {
        first: table([
          ["SPY", 40],
          ["QQQ", 40],
          ["BND", 10],
          ["AGG", 10],
        ]),
        repaired: table([
          ["SPY", 30],
          ["QQQ", 30],
          ["BND", 20],
          ["AGG", 20],
        ]),
      },
      { positionCount: 4, maxSinglePositionPct: 40 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
    const repairs = promptsMatching(harness.sentPrompts, "failed deterministic validation");
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toContain("stock/bond split is 80% stocks / 20% bonds");
    expect(harness.pi.sendMessage).not.toHaveBeenCalled();
  });

  it("labels a split the repair still missed as an unmet request, not an evidence gap", async () => {
    const draft = table([
      ["SPY", 40],
      ["QQQ", 40],
      ["BND", 10],
      ["AGG", 10],
    ]);
    const harness = splitHarness(
      { first: draft, repaired: draft },
      { positionCount: 4, maxSinglePositionPct: 40 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(harness.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: UNMET_REQUEST_NOTICE_TYPE,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              /^The requested 60% stocks \/ 40% bonds split was not met, although \d+ positions capped at \d+% each can hold it\. The allocation table holds about 80% stocks and 20% bonds/,
            ),
          },
        ],
        details: { reason: "unmet_request" },
      }),
      { triggerTurn: false },
    );
    expect(harness.pi.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ customType: EVIDENCE_GAP_NOTICE_TYPE }),
      expect.anything(),
    );
  });

  it("fails the run when the repaired table misses the split and another check", async () => {
    const draft = table([
      ["SPY", 40],
      ["QQQ", 40],
      ["BND", 10],
    ]);
    const harness = splitHarness(
      { first: draft, repaired: draft },
      { positionCount: 4, maxSinglePositionPct: 40 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("failed");
    expect(harness.pi.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ customType: UNMET_REQUEST_NOTICE_TYPE }),
      expect.anything(),
    );
  });

  it("states plainly in the answer that a split the positions cannot hold was not met", async () => {
    const draft = table([
      ["SPY", 50],
      ["BND", 50],
    ]);
    const harness = splitHarness(
      { first: draft, repaired: draft },
      { positionCount: 2, maxSinglePositionPct: 50 },
    );

    await harness.advance();
    await harness.coord.waitForActiveWorkflow();

    expect(harness.coord.getRunner().getActiveRun()?.status).toBe("completed");
    expect(harness.pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: UNMET_REQUEST_NOTICE_TYPE,
        content: [
          {
            type: "text",
            text: expect.stringMatching(
              /requested 60% stocks \/ 40% bonds split was not met.*2 positions capped at 50%/i,
            ),
          },
        ],
      }),
      { triggerTurn: false },
    );
  });
});

/** A get_price_comparison envelope with actual aligned series. */
function usableComparisonDetails() {
  return {
    range: "1y",
    interval: "1d",
    baseDate: "2026-01-02",
    series: [
      {
        symbol: "VOO",
        bars: [{ date: "2026-01-02", close: 470 }],
        indexed: [100],
        providerTimestamp: "2026-01-02T21:00:00.000Z",
        cached: false,
        stale: false,
      },
    ],
    unavailableSymbols: [],
    freshness: {
      fetchedAt: "2026-01-02T21:00:00.000Z",
      cacheStatus: "live",
      marketSession: "open",
      isStaleForSession: false,
    },
  };
}

/** The real unavailable get_price_comparison envelope: metadata with series: []. */
function emptyComparisonDetails() {
  return {
    range: "1y",
    interval: "1d",
    baseDate: "",
    series: [],
    unavailableSymbols: ["VOO", "BND"],
    freshness: {
      fetchedAt: "2026-01-02T21:00:00.000Z",
      cacheStatus: "live",
      marketSession: "open",
      isStaleForSession: false,
    },
  };
}

function toolNameOf(record: EvidenceRecord): string | undefined {
  const value = isObject(record.value) ? record.value : undefined;
  return typeof value?.tool === "string" ? value.tool : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validator that requires evidence from two distinct tools, so it only passes
 * when the initial attempt's evidence and the repair's evidence are both kept.
 */
function twoToolEvidenceValidator(): PromptOutputValidation {
  return {
    validate(_rawText: string, context?: PromptValidationContext): string[] {
      const tools = new Set((context?.currentEvidence ?? []).map(toolNameOf));
      return tools.has("get_stock_quote") && tools.has("get_stock_history")
        ? []
        : ["required tool evidence is incomplete"];
    },
    repairPrompt(): string {
      return "fetch the missing tool result again";
    },
  };
}

function assistantToolCallEntry(toolCallId: string, toolName: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: {} }],
      stopReason: "toolUse",
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

function toolResultEntry(toolCallId: string, toolName: string): SessionEntry {
  return {
    type: "message",
    id: nextId(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message: {
      role: "toolResult",
      toolCallId,
      toolName,
      details: { symbol: "VOO", price: 474.96 },
      content: [{ type: "text", text: `${toolName} result` }],
      isError: false,
      timestamp: Date.now(),
    },
  } as SessionEntry;
}

/**
 * Drives a one-step workflow whose pi emits no tool_execution events, forcing
 * the coordinator's session-entry evidence fallback across a repair.
 */
function startSessionEntryHarness() {
  vi.useFakeTimers();
  const coord = new SessionCoordinator();
  const entries: SessionEntry[] = [];
  const sentPrompts: string[] = [];
  let callSeq = 0;

  const definition: WorkflowDefinition = {
    workflowType: "evidence_merge_probe",
    steps: [
      {
        stepType: "probe",
        description: "probe",
        prompt: "probe initial prompt",
        skippable: false,
        requiredInputs: [],
        expectedOutputs: [],
        outputValidation: twoToolEvidenceValidator(),
      },
    ],
  };

  const pi = {
    // No `on` handler: no tool_execution events, so capture falls back to
    // session entries for every attempt.
    sendUserMessage: vi.fn((prompt: string) => {
      sentPrompts.push(prompt);
      entries.push(userTextEntry(prompt));
      const isRepair = prompt !== "probe initial prompt";
      setTimeout(() => {
        callSeq += 1;
        const toolCallId = `call-${callSeq}`;
        const toolName = isRepair ? "get_stock_history" : "get_stock_quote";
        entries.push(assistantToolCallEntry(toolCallId, toolName));
        entries.push(toolResultEntry(toolCallId, toolName));
        entries.push(
          assistantTextEntry(isRepair ? "repair response text" : "initial response text"),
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

  coord.executeWorkflow(pi as never, definition, ctx as never);

  return {
    coord,
    sentPrompts,
    advance: async (ms = 2000) => {
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}
