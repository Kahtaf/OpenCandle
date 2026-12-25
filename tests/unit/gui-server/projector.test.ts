import type { Message } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { projectDashboard } from "../../../gui/server/projector.js";

describe("projectDashboard", () => {
  it("knows the symbol of a stock quote tool result", () => {
    const state = projectDashboard([
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_stock_quote",
        content: [{ type: "text", text: "NVDA quote" }],
        details: { symbol: "NVDA", price: 100, changePercent: 1.5 },
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.knownSymbols).toEqual(["NVDA"]);
  });

  it("unwraps UI tool result metadata before reading the quoted symbol", () => {
    const state = projectDashboard([
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_stock_quote",
        content: [{ type: "text", text: "quote" }],
        details: {
          source: "ui",
          args: { symbol: "nvidia" },
          value: { symbol: "NVDA", price: 215.2, changePercent: 1.75 },
        },
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.knownSymbols).toEqual(["NVDA"]);
  });

  it("skips malformed saved message lines and still projects the lines around them", () => {
    const line = (message: unknown) =>
      ({
        type: "message",
        id: "malformed",
        parentId: null,
        timestamp: new Date().toISOString(),
        ...(message === undefined ? {} : { message }),
      }) as unknown as SessionEntry;
    const toolResult = (toolName: string, content: unknown) =>
      line({
        role: "toolResult",
        toolCallId: "call-bad",
        toolName,
        details: { symbol: "BAD", price: 1 },
        isError: false,
        timestamp: Date.now(),
        ...(content === undefined ? {} : { content }),
      });

    const state = projectDashboard([
      toolResult("get_stock_quote", undefined),
      toolResult("get_option_chain", undefined),
      toolResult("get_stock_quote", "oops"),
      toolResult("get_financials", 42),
      line(undefined),
      line(null),
      line({
        role: "toolResult",
        toolCallId: "call-parts",
        toolName: "get_financials",
        content: [null, 7, { type: "text", text: 3 }, { type: "text", text: "⚠ unavailable" }],
        isError: false,
        timestamp: Date.now(),
      }),
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_stock_quote",
        content: [{ type: "text", text: "NVDA quote" }],
        details: { symbol: "NVDA", price: 100 },
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.knownSymbols).toEqual(["NVDA"]);
    expect(state.dataQuality.softGaps.map((gap) => gap.provider)).toEqual(["alpha_vantage"]);
  });

  it("aggregates normalized known symbols from quotes, router entities, and saved state", () => {
    const manySavedSymbols = Array.from({ length: 110 }, (_, index) => `S${index}`);
    const state = projectDashboard(
      [
        messageEntry({
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "get_stock_quote",
          content: [{ type: "text", text: "NVDA quote" }],
          details: { symbol: "nvda", price: 100, changePercent: 1.5 },
          isError: false,
          timestamp: Date.now(),
        }),
        customEntry("opencandle-route-context", {
          entities: { symbols: ["amd", "NVDA", "", null] },
        }),
      ],
      ["aapl", "AMD", ...manySavedSymbols],
    );

    expect(state.knownSymbols.slice(0, 4)).toEqual(["NVDA", "AMD", "AAPL", "S0"]);
    expect(state.knownSymbols).toHaveLength(100);
    expect(new Set(state.knownSymbols).size).toBe(100);
  });

  it("projects turn gaps and credential-required hard skips into data quality", () => {
    const state = projectDashboard([
      customEntry("opencandle-turn-gap", {
        annotation: "[OPENCANDLE_SKIPPED provider=brave reason=credential_not_provided]",
      }),
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_sentiment_summary",
        content: [
          { type: "text", text: "[OPENCANDLE_CREDENTIAL_REQUIRED provider=alpha_vantage]" },
        ],
        details: null,
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.dataQuality.softGaps[0].provider).toBe("brave");
    expect(state.dataQuality.hardSkips[0].provider).toBe("alpha_vantage");
  });

  it("projects direct UI tool provider gaps into data quality", () => {
    const state = projectDashboard([
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_economic_data",
        content: [{ type: "text", text: "⚠ FRED data unavailable for DGS10 (HTTP 400 )." }],
        details: null,
        isError: false,
        timestamp: Date.now(),
      }),
      messageEntry({
        role: "toolResult",
        toolCallId: "call-2",
        toolName: "search_web",
        content: [
          {
            type: "text",
            text: '[OPENCANDLE_SOFT_DEGRADED provider=brave fallback=ddg remediation="run /connect search to enable Brave"]\n\nWeb results',
          },
        ],
        details: null,
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.dataQuality.softGaps.map((gap) => gap.provider)).toEqual(["fred", "brave"]);
  });

  it("projects Reddit external-tool-required results into data quality", () => {
    const state = projectDashboard([
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "get_reddit_sentiment",
        content: [
          {
            type: "text",
            text: '[OPENCANDLE_EXTERNAL_TOOL_REQUIRED provider=reddit reason=not_installed installCmd="uv tool install rdt-cli"]',
          },
        ],
        details: null,
        isError: false,
        timestamp: Date.now(),
      }),
    ]);

    expect(state.dataQuality.softGaps.map((gap) => gap.provider)).toEqual(["reddit"]);
  });

  it("counts a soft gap in a tool result and its turn sidecar once, at the later time", () => {
    const entries = [
      messageEntry({
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "search_web",
        content: [
          {
            type: "text",
            text: '[OPENCANDLE_SOFT_DEGRADED provider=brave fallback=ddg remediation="run /connect search to enable Brave"]\n\nWeb results',
          },
        ],
        details: null,
        isError: false,
        timestamp: Date.now(),
      }),
      customEntry("opencandle-turn-gap", {
        annotation:
          '[OPENCANDLE_SKIPPED provider=brave reason=credential_not_provided remediation="run /connect brave to unlock"]',
      }),
    ];
    const state = projectDashboard(entries);

    expect(state.dataQuality.softGaps).toEqual([
      { provider: "brave", lastSeen: entries[1].timestamp },
    ]);
  });
});

// Entries one second apart: with the real clock, whether two landed in the same
// millisecond decided which branch ran.
let entryCount = 0;
function nextTimestamp(): string {
  entryCount += 1;
  return new Date(Date.UTC(2026, 0, 5, 12, 0, entryCount)).toISOString();
}

function messageEntry(message: Message): SessionEntry {
  return {
    type: "message",
    id: crypto.randomUUID(),
    parentId: null,
    timestamp: nextTimestamp(),
    message,
  } as SessionEntry;
}

function customEntry(customType: string, data: unknown): SessionEntry {
  return {
    type: "custom",
    id: crypto.randomUUID(),
    parentId: null,
    timestamp: nextTimestamp(),
    customType,
    data,
  } as SessionEntry;
}
