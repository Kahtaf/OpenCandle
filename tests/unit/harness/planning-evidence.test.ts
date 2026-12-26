import { describe, expect, it } from "vitest";
import { buildSkippedTag, buildSoftDegradedTag } from "../../../src/onboarding/tool-tags.js";
import afterHoursFixture from "../../fixtures/yahoo/options-AAPL-after-hours.json";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";
import {
  buildTickerDisambiguationEvidence,
  captureEvidenceFromToolCall,
  normalizeProviderGapFromToolText,
} from "../../harness/planning-evidence.js";
import { optionChainToolResult } from "../../helpers/option-chain-results.js";

describe("planning evidence plans", () => {
  it("captures quote and news tool calls as tool_result evidence", () => {
    const quote = captureEvidenceFromToolCall(
      {
        name: "get_stock_quote",
        args: { symbol: "BA" },
        result: { symbol: "BA", price: 180 },
        isError: false,
      },
      {
        traceId: "trace-current-event",
        toolCallIndex: 0,
      },
    );
    const news = captureEvidenceFromToolCall(
      {
        name: "search_web",
        args: { query: "Boeing stock catalyst today", category: "news" },
        result: { results: [{ title: "Boeing headline" }] },
        isError: false,
      },
      {
        traceId: "trace-current-event",
        toolCallIndex: 1,
      },
    );

    expect(quote.evidenceType).toBe("tool_result");
    expect(news.evidenceType).toBe("tool_result");
  });

  it("builds the selected ticker-disambiguation slice without invoking unrelated plans", () => {
    const record = buildTickerDisambiguationEvidence({
      text: "What's the current ticker for Facebook?",
      symbols: ["META"],
      traceId: "trace-2",
    });

    expect(record.evidenceType).toBe("ticker_disambiguation");
    expect(record.normalizedFacts.selectedMigrationSlice).toBe("ticker_disambiguation");
    expect(record.normalizedFacts.requestedSymbols).toEqual(["META"]);
    expect(record.gaps).toContainEqual(
      expect.objectContaining({
        capabilityGapId: "earnings_event_risk",
      }),
    );
  });
});

describe("planning evidence normalization", () => {
  it("preserves raw tool-call traces while adding evidence records", () => {
    const rawCall = {
      name: "get_stock_quote",
      args: { symbol: "AAPL" },
      result: { symbol: "AAPL", price: 190 },
      isError: false,
    };

    const record = captureEvidenceFromToolCall(rawCall, {
      traceId: "trace-3",
      turnIndex: 0,
      toolCallIndex: 2,
      toolCallId: "toolu_123",
    });

    expect(record.rawTracePointer).toEqual({
      traceId: "trace-3",
      turnIndex: 0,
      toolCallIndex: 2,
      toolCallId: "toolu_123",
      toolName: "get_stock_quote",
    });
    expect(rawCall.result).toEqual({ symbol: "AAPL", price: 190 });
    expect(record.normalizedFacts.args).toEqual({ symbol: "AAPL" });
  });

  it("normalizes soft-degraded and skipped tool tags without dropping /connect remediation", () => {
    const soft = normalizeProviderGapFromToolText(
      buildSoftDegradedTag({
        provider: "brave",
        fallback: "ddg",
        remediation: "run /connect search",
      }),
    );
    const skipped = normalizeProviderGapFromToolText(
      buildSkippedTag({
        provider: "fred",
        reason: "credential_not_provided",
        remediation: "run /connect economy",
        silenced: true,
      }),
    );

    expect(soft).toEqual(
      expect.objectContaining({
        providerStatus: "soft_degraded",
        provider: "brave",
        remediation: "run /connect search",
      }),
    );
    expect(skipped).toEqual(
      expect.objectContaining({
        providerStatus: "skipped",
        provider: "fred",
        remediation: "run /connect economy",
        silenced: true,
      }),
    );
  });
});

describe("option-chain evidence capture", () => {
  it("keeps quote status, a quote-freshness gap, and the tool fetch time for stale chains", async () => {
    const result = await optionChainToolResult(afterHoursFixture);
    const details = result.details as { freshness: { fetchedAt: string } };
    const record = captureEvidenceFromToolCall({
      name: "get_option_chain",
      args: { symbol: "AAPL" },
      result,
      isError: false,
    });

    expect(record.observedAt).toBe(details.freshness.fetchedAt);
    expect(record.observedAt).not.toBe(new Date(0).toISOString());
    expect(record.normalizedFacts.quoteStatus).toMatchObject({
      bidAskState: "last_session_quotes",
      marketSession: "after_hours",
      providerMarketState: "POST",
    });
    expect(record.gaps).toEqual([
      expect.objectContaining({
        kind: "quote_freshness",
        reason: expect.stringContaining("last_session_quotes"),
      }),
    ]);
  });

  it("records live regular-session chains without a quote-freshness gap", async () => {
    const result = await optionChainToolResult(regularFixture);
    const record = captureEvidenceFromToolCall({
      name: "get_option_chain",
      args: { symbol: "AAPL" },
      result,
      isError: false,
    });

    expect(record.normalizedFacts.quoteStatus).toMatchObject({ bidAskState: "live_quotes" });
    expect(record.gaps).toEqual([]);
    expect(record.observedAt).not.toBe(new Date(0).toISOString());
  });
});
