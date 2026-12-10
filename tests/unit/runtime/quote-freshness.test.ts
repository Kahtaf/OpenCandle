import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { EvidenceRecord } from "../../../src/runtime/evidence.js";
import { captureToolEvidence } from "../../../src/runtime/prompt-step.js";
import {
  buildNonLiveQuoteNotice,
  extractQuoteStatusSummary,
  findNonLiveQuoteEvidence,
} from "../../../src/runtime/quote-freshness.js";
import {
  OPTION_QUOTE_NOTICE_TYPE,
  quoteNoticeForRun,
  quoteNoticeForTurn,
} from "../../../src/runtime/quote-notice.js";
import afterHoursFixture from "../../fixtures/yahoo/options-AAPL-after-hours.json";
import holidayClosedFixture from "../../fixtures/yahoo/options-AAPL-holiday-closed.json";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";
import { optionChainToolResult } from "../../helpers/option-chain-results.js";

function chainEntries(result: unknown, suffix = "1"): SessionEntry[] {
  const record = result as { content: unknown; details: unknown };
  return [
    {
      type: "message",
      id: `a${suffix}`,
      parentId: null,
      timestamp: "2026-05-21T02:05:00.000Z",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: `call-${suffix}`, name: "get_option_chain", arguments: {} },
        ],
      },
    },
    {
      type: "message",
      id: `t${suffix}`,
      parentId: `a${suffix}`,
      timestamp: "2026-05-21T02:05:01.000Z",
      message: {
        role: "toolResult",
        toolCallId: `call-${suffix}`,
        toolName: "get_option_chain",
        content: record.content,
        details: record.details,
        isError: false,
      },
    },
  ] as unknown as SessionEntry[];
}

function userEntry(id: string): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-05-21T02:04:00.000Z",
    message: { role: "user", content: "Find AAPL calls" },
  } as unknown as SessionEntry;
}

function routeEntry(id: string, symbols: string[]): SessionEntry {
  return {
    type: "custom",
    id,
    parentId: null,
    timestamp: "2026-05-21T02:10:00.000Z",
    customType: "opencandle-route-context",
    data: { routeKind: "agent_task", entities: { symbols } },
  } as unknown as SessionEntry;
}

/** Pi records the turn's system prompt between the route context and the user message. */
function systemEntry(id: string): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-05-21T02:10:01.000Z",
    message: { role: "system", content: "system prompt" },
  } as unknown as SessionEntry;
}

function assistantText(id: string): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-05-21T02:10:05.000Z",
    message: { role: "assistant", content: [{ type: "text", text: "The 215 call is 3.10." }] },
  } as unknown as SessionEntry;
}

// Saturday: the options market is closed all day.
const SATURDAY = new Date("2026-05-23T15:00:00.000Z");
// Tuesday 11:00 ET: regular options session.
const REGULAR_SESSION = new Date("2026-05-19T15:00:00.000Z");

function noticeEntry(id: string): SessionEntry {
  return {
    type: "custom_message",
    id,
    parentId: null,
    timestamp: "2026-05-21T02:06:00.000Z",
    customType: OPTION_QUOTE_NOTICE_TYPE,
    content: "notice",
    display: true,
  } as unknown as SessionEntry;
}

/** A chain result for `symbol`, fetched at `fetchedAt` (the tool stamps the real clock). */
async function chainFetchedAt(fixture: unknown, symbol: string, fetchedAt: Date): Promise<unknown> {
  const result = (await optionChainToolResult(fixture, symbol)) as {
    content: unknown;
    details: { symbol: string; freshness: { fetchedAt: string } };
  };
  result.details.symbol = symbol;
  result.details.freshness.fetchedAt = fetchedAt.toISOString();
  return result;
}

async function chainEvidence(fixture: unknown): Promise<EvidenceRecord[]> {
  return captureToolEvidence(chainEntries(await optionChainToolResult(fixture)));
}

/** The holiday chain with every bid/ask zeroed: an unquoted closed market. */
function zeroBidAsk(fixture: unknown): unknown {
  const copy = structuredClone(fixture) as {
    optionChain: { result: { options: { calls: object[]; puts: object[] }[] }[] };
  };
  for (const result of copy.optionChain.result) {
    for (const option of result.options) {
      for (const contract of [...option.calls, ...option.puts]) {
        Object.assign(contract, { bid: 0, ask: 0 });
      }
    }
  }
  return copy;
}

function withStaleCache(records: EvidenceRecord[]): EvidenceRecord[] {
  return records.map((record) => {
    const value = record.value as Record<string, unknown>;
    return {
      ...record,
      value: { ...value, freshness: { ...(value.freshness as object), cacheStatus: "stale" } },
    };
  });
}

describe("options quote freshness evidence", () => {
  it("keeps quote status on captured after-hours option-chain evidence", async () => {
    const [record] = await chainEvidence(afterHoursFixture);
    const summary = extractQuoteStatusSummary(record.value);
    expect(summary).toMatchObject({
      bidAskState: "last_session_quotes",
      marketSession: "after_hours",
      marketSessionSource: "provider_market_state",
      providerMarketState: "POST",
    });
    expect(findNonLiveQuoteEvidence([record])).toHaveLength(1);
  });

  it("treats all-zero closed-market chains as non-live and regular live chains as live", async () => {
    const closed = await chainEvidence(holidayClosedFixture);
    const live = await chainEvidence(regularFixture);
    expect(findNonLiveQuoteEvidence(closed)).toHaveLength(1);
    expect(extractQuoteStatusSummary(live[0].value)?.bidAskState).toBe("live_quotes");
    expect(findNonLiveQuoteEvidence(live)).toEqual([]);
  });
});

describe("non-live option quote notice", () => {
  it("states the session and that last-session prices are not executable", async () => {
    expect(buildNonLiveQuoteNotice(await chainEvidence(afterHoursFixture))).toBe(
      "Options market is after hours. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("explains unquoted bid/ask on a closed market", async () => {
    expect(buildNonLiveQuoteNotice(await chainEvidence(zeroBidAsk(holidayClosedFixture)))).toBe(
      "Options market is closed. AAPL option bid/ask were not quoted, so recheck prices during regular trading.",
    );
  });

  it("flags live-session quotes served from a stale cache", async () => {
    expect(buildNonLiveQuoteNotice(withStaleCache(await chainEvidence(regularFixture)))).toBe(
      "AAPL option prices shown came from cached data after a provider error and are not live.",
    );
  });

  it("names three or more non-live symbols as a list", async () => {
    const evidence = captureToolEvidence([
      ...chainEntries(await chainFetchedAt(afterHoursFixture, "NVDA", SATURDAY), "1"),
      ...chainEntries(await chainFetchedAt(afterHoursFixture, "MSFT", SATURDAY), "2"),
      ...chainEntries(await chainFetchedAt(afterHoursFixture, "AAPL", SATURDAY), "3"),
    ]);
    expect(buildNonLiveQuoteNotice(evidence)).toBe(
      "Options market is after hours. AAPL, MSFT, and NVDA option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("names no symbol when any non-live chain's symbol is unknown, so none is left out", async () => {
    const [named] = await chainEvidence(afterHoursFixture);
    const value = named.value as { quoteStatus: Record<string, unknown> };
    const { symbol: _dropped, ...status } = value.quoteStatus;
    const unnamed = { ...named, value: { ...value, quoteStatus: status } };
    expect(buildNonLiveQuoteNotice([named, unnamed])).toBe(
      "Options market is after hours. Option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("reads the chain symbol from bare tool details", async () => {
    const result = (await optionChainToolResult(afterHoursFixture)) as { details: unknown };
    expect(extractQuoteStatusSummary(result.details)?.symbol).toBe("AAPL");
  });

  it("ignores a chain whose fetch failed", async () => {
    const [record] = await chainEvidence(afterHoursFixture);
    const failed = { ...record, value: { ...(record.value as object), outcome: "error" } };
    expect(findNonLiveQuoteEvidence([failed])).toEqual([]);
    expect(buildNonLiveQuoteNotice([failed])).toBeUndefined();
  });

  it("adds nothing for live evidence or when no chain was fetched", async () => {
    expect(buildNonLiveQuoteNotice(await chainEvidence(regularFixture))).toBeUndefined();
    expect(buildNonLiveQuoteNotice([])).toBeUndefined();
  });

  it("states each fact once across several non-live chains and uses no em dashes", async () => {
    const evidence = [
      ...(await chainEvidence(afterHoursFixture)),
      ...(await chainEvidence(afterHoursFixture)),
    ];
    const notice = buildNonLiveQuoteNotice(evidence) ?? "";
    expect(notice.match(/last regular session/g)).toHaveLength(1);
    expect(notice).not.toMatch(/\u2014|\u2013/);
  });
});

describe("quoteNoticeForTurn", () => {
  it("returns the notice for non-live chain results after the latest user message", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
    ];
    expect(quoteNoticeForTurn(entries)).toContain("not executable now");
  });

  it("ignores chains fetched before the latest user message", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      userEntry("u2"),
    ];
    expect(quoteNoticeForTurn(entries)).toBeUndefined();
  });

  it("is idempotent: no second notice once one follows the latest user message", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
    ];
    expect(quoteNoticeForTurn(entries)).toBeUndefined();
  });

  it("returns nothing for a live regular-session chain", async () => {
    const entries = [userEntry("u1"), ...chainEntries(await optionChainToolResult(regularFixture))];
    expect(quoteNoticeForTurn(entries)).toBeUndefined();
  });

  it("carries a non-live chain into a follow-up on the same symbol that fetched no chain", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      routeEntry("r2", ["AAPL"]),
      systemEntry("s2"),
      userEntry("u2"),
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(entries, SATURDAY)).toBe(
      "Options market is closed. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("revalidates a live chain reused after the regular session ended", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(regularFixture)),
      routeEntry("r2", ["AAPL"]),
      systemEntry("s2"),
      userEntry("u2"),
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(entries, SATURDAY)).toBe(
      "Options market is closed. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("revalidates carried live quotes during the after-hours session", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(regularFixture)),
      routeEntry("r2", ["AAPL"]),
      systemEntry("s2"),
      userEntry("u2"),
      assistantText("a2"),
    ];

    expect(quoteNoticeForTurn(entries, new Date("2026-05-20T20:15:00.000Z"))).toBe(
      "Options market is after hours. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("revalidates carried live quotes before the regular session opens", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(regularFixture)),
      routeEntry("r2", ["AAPL"]),
      systemEntry("s2"),
      userEntry("u2"),
      assistantText("a2"),
    ];

    // Thursday 08:00 ET: pre-market.
    expect(quoteNoticeForTurn(entries, new Date("2026-05-21T12:00:00.000Z"))).toBe(
      "Options market has not opened yet. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("does not carry a chain into a follow-up about other symbols or no symbol", async () => {
    const chain = chainEntries(await optionChainToolResult(afterHoursFixture));
    const other = [userEntry("u1"), ...chain, routeEntry("r2", ["MSFT"]), userEntry("u2")];
    const none = [userEntry("u1"), ...chain, routeEntry("r2", []), userEntry("u2")];
    expect(quoteNoticeForTurn(other, SATURDAY)).toBeUndefined();
    expect(quoteNoticeForTurn(none, SATURDAY)).toBeUndefined();
  });

  it("expires a live chain reused on a later trading day", async () => {
    const fetchedAt = async (iso: string) => {
      const result = (await optionChainToolResult(regularFixture)) as {
        content: unknown;
        details: { freshness: { fetchedAt: string } };
      };
      result.details.freshness.fetchedAt = iso;
      return [
        userEntry("u1"),
        ...chainEntries(result),
        routeEntry("r2", ["AAPL"]),
        systemEntry("s2"),
        userEntry("u2"),
        assistantText("a2"),
      ];
    };
    // Fetched Monday during the session, reused Tuesday during the session.
    expect(quoteNoticeForTurn(await fetchedAt("2026-05-18T15:00:00.000Z"), REGULAR_SESSION)).toBe(
      "AAPL option prices shown are from the last regular session and are not executable now.",
    );
    // Fetched earlier the same session: still live.
    expect(
      quoteNoticeForTurn(await fetchedAt("2026-05-19T14:00:00.000Z"), REGULAR_SESSION),
    ).toBeUndefined();
  });

  it("does not reuse an earlier turn's route context when the latest turn has none", async () => {
    const entries = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      // Routing failed for this turn, so it wrote no route context.
      userEntry("u2"),
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(entries, SATURDAY)).toBeUndefined();
  });

  it("carries an earlier non-live chain for a routed symbol this turn did not refetch", async () => {
    // Follow-up about AAPL and MSFT: MSFT gets a fresh live chain, AAPL's
    // after-hours chain from the first turn is reused without refetching.
    const entries = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      routeEntry("r2", ["AAPL", "MSFT"]),
      systemEntry("s2"),
      userEntry("u2"),
      ...chainEntries(await chainFetchedAt(regularFixture, "MSFT", REGULAR_SESSION), "2"),
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(entries, REGULAR_SESSION)).toBe(
      "AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("does not carry an earlier chain for a symbol this turn refetched", async () => {
    const entries = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      routeEntry("r2", ["AAPL"]),
      systemEntry("s2"),
      userEntry("u2"),
      ...chainEntries(await chainFetchedAt(regularFixture, "AAPL", REGULAR_SESSION), "2"),
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(entries, REGULAR_SESSION)).toBeUndefined();
  });

  it("carries each routed symbol's latest chain even when they came from different turns", async () => {
    // AAPL's non-live chain is two turns back; MSFT's live chain is one turn back.
    const entries = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      routeEntry("r2", ["MSFT"]),
      systemEntry("s2"),
      userEntry("u2"),
      ...chainEntries(await chainFetchedAt(regularFixture, "MSFT", REGULAR_SESSION), "2"),
      assistantText("a2"),
      routeEntry("r3", ["AAPL", "MSFT"]),
      systemEntry("s3"),
      userEntry("u3"),
      assistantText("a3"),
    ];
    expect(quoteNoticeForTurn(entries, REGULAR_SESSION)).toBe(
      "AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("names each non-live symbol when several chains are not live", async () => {
    const entries = [
      userEntry("u1"),
      ...chainEntries(await chainFetchedAt(afterHoursFixture, "MSFT", SATURDAY), "1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture), "2"),
    ];
    expect(quoteNoticeForTurn(entries, SATURDAY)).toBe(
      "Options market is after hours. AAPL and MSFT option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("matches a routed share-class symbol to an earlier chain recorded with the other separator", async () => {
    const earlier = [
      routeEntry("r1", ["BRK-B"]),
      userEntry("u1"),
      ...chainEntries(await chainFetchedAt(afterHoursFixture, "BRK-B", SATURDAY)),
      noticeEntry("n1"),
    ];
    const followUp = (fetched: SessionEntry[]) => [
      ...earlier,
      routeEntry("r2", ["BRK.B"]),
      systemEntry("s2"),
      userEntry("u2"),
      ...fetched,
      assistantText("a2"),
    ];
    expect(quoteNoticeForTurn(followUp([]), SATURDAY)).toBe(
      "Options market is closed. BRK-B option prices shown are from the last regular session and are not executable now.",
    );
    // Refetched as BRK.B: the earlier BRK-B chain is the same symbol and is not carried.
    const live = await chainFetchedAt(regularFixture, "BRK.B", REGULAR_SESSION);
    expect(quoteNoticeForTurn(followUp(chainEntries(live, "2")), REGULAR_SESSION)).toBeUndefined();
  });
});

describe("quoteNoticeForRun", () => {
  it("judges a session with no user message by every chain in it", async () => {
    expect(quoteNoticeForTurn(chainEntries(await optionChainToolResult(afterHoursFixture)))).toBe(
      "Options market is after hours. AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("still carries a routed symbol's chain when the run's own chain names no symbol", async () => {
    const before = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      routeEntry("r2", ["AAPL"]),
    ];
    const [live] = captureToolEvidence(
      chainEntries(await chainFetchedAt(regularFixture, "AAPL", REGULAR_SESSION), "2"),
    );
    const value = live.value as { quoteStatus: Record<string, unknown> };
    const { symbol: _dropped, ...status } = value.quoteStatus;
    const unnamed = { ...live, value: { ...value, quoteStatus: status } };
    // The live chain is not judged stale; the carried AAPL chain still is.
    expect(quoteNoticeForRun(before, [unnamed], REGULAR_SESSION)).toBe(
      "AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("carries an earlier chain for a routed symbol the workflow run did not fetch", async () => {
    // Routed to MSFT and AAPL; the run fetched only a live MSFT chain.
    const before = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      noticeEntry("n1"),
      routeEntry("r2", ["MSFT", "AAPL"]),
    ];
    const runEvidence = captureToolEvidence(
      chainEntries(await chainFetchedAt(regularFixture, "MSFT", REGULAR_SESSION), "2"),
    );
    expect(quoteNoticeForRun(before, runEvidence, REGULAR_SESSION)).toBe(
      "AAPL option prices shown are from the last regular session and are not executable now.",
    );
  });

  it("judges only the run's own chains when it fetched every routed symbol", async () => {
    const before = [
      routeEntry("r1", ["AAPL"]),
      userEntry("u1"),
      ...chainEntries(await optionChainToolResult(afterHoursFixture)),
      routeEntry("r2", ["AAPL"]),
    ];
    const runEvidence = captureToolEvidence(
      chainEntries(await chainFetchedAt(regularFixture, "AAPL", REGULAR_SESSION), "2"),
    );
    expect(quoteNoticeForRun(before, runEvidence, REGULAR_SESSION)).toBeUndefined();
  });
});
