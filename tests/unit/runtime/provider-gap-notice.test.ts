import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { EVIDENCE_GAP_NOTICE_TYPE } from "../../../src/runtime/evidence-gap-notice.js";
import {
  PROVIDER_OUTCOMES_TYPE,
  type ProviderOutcome,
  providerGapNoticeForTurn,
  providerOutcomeEntry,
} from "../../../src/runtime/provider-outcomes.js";

// User contract: when a tool call ends with no data because a provider was
// rate limited or unavailable, the turn gets one fixed notice built only from
// the recorded provider outcomes, never from the model's answer text.

const RATE_LIMITED: ProviderOutcome = {
  provider: "coingecko",
  status: "rate_limited",
  reason: "rate limited: HTTP 429",
};
const NO_DATA = { content: [{ type: "text", text: "⚠ Crypto price unavailable" }], details: null };
const SERVED = { content: [{ type: "text", text: "BTC $97,000" }], details: { price: 97000 } };

let nextId = 0;
function entry(fields: Record<string, unknown>): SessionEntry {
  nextId += 1;
  return {
    id: `e${nextId}`,
    parentId: null,
    timestamp: new Date().toISOString(),
    ...fields,
  } as unknown as SessionEntry;
}
const user = (text: string) => entry({ type: "message", message: { role: "user", content: text } });
const answer = (text: string) =>
  entry({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });
function logged(toolCallId: string, outcomes: ProviderOutcome[], result: unknown): SessionEntry[] {
  const data = providerOutcomeEntry(toolCallId, "get_crypto_price", outcomes, result);
  return data ? [entry({ type: "custom", customType: PROVIDER_OUTCOMES_TYPE, data })] : [];
}
const notice = (text: string) =>
  entry({
    type: "custom_message",
    customType: EVIDENCE_GAP_NOTICE_TYPE,
    content: [{ type: "text", text }],
    display: true,
  });

describe("providerOutcomeEntry", () => {
  it("is written only when a provider failed", () => {
    expect(
      providerOutcomeEntry(
        "c1",
        "get_crypto_price",
        [{ provider: "coingecko", status: "ok" }],
        SERVED,
      ),
    ).toBeUndefined();
    expect(providerOutcomeEntry("c1", "get_stock_quote", [], NO_DATA)).toBeUndefined();
  });

  it("marks a call a fallback provider or cache served as served", () => {
    const data = providerOutcomeEntry(
      "c1",
      "get_stock_quote",
      [RATE_LIMITED, { provider: "alphavantage", status: "ok" }],
      SERVED,
    );
    expect(data?.served).toBe(true);
  });

  it("marks a call that ended with no data, or threw, as not served", () => {
    expect(providerOutcomeEntry("c1", "get_crypto_price", [RATE_LIMITED], NO_DATA)?.served).toBe(
      false,
    );
    expect(providerOutcomeEntry("c1", "get_crypto_price", [RATE_LIMITED], undefined)?.served).toBe(
      false,
    );
  });

  it("bounds the outcomes it keeps and their reasons", () => {
    const many = Array.from({ length: 40 }, () => ({ ...RATE_LIMITED, reason: "r".repeat(400) }));
    const data = providerOutcomeEntry("c1", "get_crypto_price", many, NO_DATA);
    expect(data?.outcomes.length).toBeLessThanOrEqual(16);
    expect(data?.omitted).toBe(40 - (data?.outcomes.length ?? 0));
    expect(
      Math.max(...(data?.outcomes ?? []).map((o) => o.reason?.length ?? 0)),
    ).toBeLessThanOrEqual(160);
  });
});

describe("providerGapNoticeForTurn", () => {
  it("owes exactly one notice when every CoinGecko call this turn was rate limited", () => {
    const turn = [user("Prices for 8 coins?")];
    for (let i = 0; i < 8; i++) turn.push(...logged(`c${i}`, [RATE_LIMITED], NO_DATA));
    turn.push(answer("BTC is $97,000 per CoinGecko."));
    expect(providerGapNoticeForTurn(turn)).toBe(
      "Evidence gap: CoinGecko returned no data for 8 requests this turn (rate limited), so no figure for those requests came from CoinGecko.",
    );
  });

  it("names each failed provider once, with its own count and reason", () => {
    const turn = [
      user("q"),
      ...logged("c1", [RATE_LIMITED], NO_DATA),
      ...logged("c2", [{ provider: "fred", status: "unavailable", reason: "HTTP 503" }], NO_DATA),
      answer("a"),
    ];
    expect(providerGapNoticeForTurn(turn)).toBe(
      "Evidence gap: CoinGecko returned no data for 1 request this turn (rate limited), so no figure for that request came from CoinGecko. FRED returned no data for 1 request this turn (unavailable), so no figure for that request came from FRED.",
    );
  });

  it("owes nothing when a fallback provider or cache served the call", () => {
    const turn = [
      user("q"),
      ...logged("c1", [RATE_LIMITED, { provider: "yahoo", status: "ok" }], SERVED),
      answer("a"),
    ];
    expect(providerGapNoticeForTurn(turn)).toBeUndefined();
  });

  it("owes nothing for a failure in an earlier turn", () => {
    const branch = [
      user("first"),
      ...logged("c1", [RATE_LIMITED], NO_DATA),
      answer("a"),
      notice("Evidence gap: earlier"),
      user("second"),
      answer("b"),
    ];
    expect(providerGapNoticeForTurn(branch)).toBeUndefined();
  });

  it("is never duplicated once a gap notice follows the latest user message", () => {
    const turn = [user("q"), ...logged("c1", [RATE_LIMITED], NO_DATA), answer("a")];
    const text = providerGapNoticeForTurn(turn);
    expect(text).toBeDefined();
    // Retry, a repeated settle boundary, or a reload sees the persisted notice.
    expect(providerGapNoticeForTurn([...turn, notice(text ?? "")])).toBeUndefined();
  });

  it("does not double up on a workflow's own evidence gap notice", () => {
    const turn = [
      user("q"),
      ...logged("c1", [RATE_LIMITED], NO_DATA),
      answer("a"),
      notice("Risk check incomplete."),
    ];
    expect(providerGapNoticeForTurn(turn)).toBeUndefined();
  });

  it("ignores malformed log entries", () => {
    const turn = [
      user("q"),
      entry({ type: "custom", customType: PROVIDER_OUTCOMES_TYPE, data: { served: false } }),
      entry({ type: "custom", customType: PROVIDER_OUTCOMES_TYPE, data: "junk" }),
      answer("a"),
    ];
    expect(providerGapNoticeForTurn(turn)).toBeUndefined();
  });
});
