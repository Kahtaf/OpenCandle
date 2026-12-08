import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { captureToolEvidence } from "../../../src/runtime/prompt-step.js";
import {
  buildPortfolioRepairPrompt,
  validatePortfolioOutput,
} from "../../../src/workflows/portfolio-output-validation.js";

const constraints = { positionCount: 3, maxSinglePositionPct: 40 };

/** Evidence captured from completed tool calls, as the workflow runtime sees it. */
function fetchedEvidence(calls: Array<{ tool: string; args: unknown; details: unknown }>) {
  const entries = calls.flatMap((call, index) => [
    {
      type: "message",
      id: `call-${index}`,
      parentId: null,
      timestamp: "2026-12-08T09:00:00.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: `tool-${index}`, name: call.tool, arguments: call.args }],
      },
    },
    {
      type: "message",
      id: `result-${index}`,
      parentId: `call-${index}`,
      timestamp: "2026-12-08T09:00:01.000Z",
      message: {
        role: "toolResult",
        toolCallId: `tool-${index}`,
        toolName: call.tool,
        details: call.details,
      },
    },
  ]);
  return captureToolEvidence(entries as unknown as SessionEntry[]);
}

/** Synthesize-step validation context after a mixed stocks and crypto run. */
function mixedRun(extraCalls: Array<{ tool: string; args: unknown; details: unknown }> = []) {
  return {
    stepType: "synthesize",
    currentEvidence: [],
    priorEvidence: fetchedEvidence([
      {
        tool: "get_stock_quote",
        args: { symbol: "AAPL" },
        details: { symbol: "AAPL", price: 200 },
      },
      {
        tool: "get_stock_quote",
        args: { symbol: "MSFT" },
        details: { symbol: "MSFT", price: 450 },
      },
      {
        tool: "get_crypto_price",
        args: { id: "bitcoin" },
        details: { id: "bitcoin", symbol: "btc", name: "Bitcoin", price: 48_000 },
      },
      {
        tool: "get_crypto_history",
        args: { id: "bitcoin", days: 365 },
        details: { bars: [{ date: "2026-12-05", close: 48_000 }], volumeAvailable: false },
      },
      {
        tool: "get_crypto_history",
        args: { id: "ethereum", days: 365 },
        details: { bars: [{ date: "2026-12-05", close: 1450 }], volumeAvailable: false },
      },
      ...extraCalls,
    ]),
  };
}

describe("validatePortfolioOutput", () => {
  it("accepts an exact allocation table", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % | Role |
| --- | ---: | --- |
| AAPL | 35% | Growth |
| JNJ | 35% | Defensive |
| PG | 30% | Staples |`,
        constraints,
      ),
    ).toEqual([]);
  });

  it("reports incorrect count, cap, and arithmetic", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 45% |
| MSFT | 40% |`,
        constraints,
      ),
    ).toEqual([
      "allocation table has 2 positions; expected exactly 3",
      "positions above the 40% cap: AAPL 45%",
      "allocation percentages sum to 85%; expected 100%",
    ]);
  });

  it("rejects duplicate and composite holdings that bypass diversification constraints", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 35% |
| AAPL | 35% |
| MSFT / NVDA | 30% |`,
        constraints,
      ),
    ).toEqual([
      "allocation rows must contain one holding each; composite symbols: MSFT / NVDA",
      "duplicate allocation symbols: AAPL",
    ]);
  });

  it("counts crypto rows written as the provider ids this run fetched", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| ethereum | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun(),
      ),
    ).toEqual([]);
  });

  it("does not count a lowercase word the run never fetched as a position", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| moonshot | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun([
          {
            tool: "manage_watchlist",
            args: { action: "add", symbol: "moonshot" },
            details: { added: "moonshot" },
          },
        ]),
      ),
    ).toEqual([
      "allocation table has 3 positions; expected exactly 4",
      "allocation percentages sum to 80%; expected 100%",
    ]);
  });

  it("still validates when the capture truncated a long tool call's arguments", () => {
    const tickers = Array.from({ length: 120 }, (_, index) => `T${index}`);
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| ethereum | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun([
          {
            tool: "get_price_comparison",
            args: { symbols: tickers, range: "1y" },
            details: { series: [{ symbol: "T0", bars: [] }] },
          },
        ]),
      ),
    ).toEqual([]);
  });

  it("treats a crypto ticker and its fetched provider id as the same holding", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| BTC | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun(),
      ),
    ).toEqual(["duplicate allocation symbols: bitcoin and BTC"]);
  });

  it("builds a bounded repair prompt from deterministic failures", () => {
    const prompt = buildPortfolioRepairPrompt(
      ["allocation percentages sum to 90%; expected 100%"],
      { positionCount: 8, maxSinglePositionPct: 15 },
      "stocks_only",
    );

    expect(prompt).toContain("exactly 8 positions");
    expect(prompt).toContain('hard asset scope "stocks_only"');
    expect(prompt).toContain("no position above 15%");
    expect(prompt).toContain("arithmetically sum to 100%");
    expect(prompt).toContain("Do not make new tool calls");
  });
});
