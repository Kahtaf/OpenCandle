import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findUnresolvedToolCalls,
  waitForNewEntryId,
  waitForSessionTurnSettlement,
  waitWithStallGuard,
} from "../../../gui/server/session-entry-wait.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("waitForNewEntryId", () => {
  it("waits for a new entry id even when the total entry count is unchanged", async () => {
    let ids = ["old-entry"];
    setTimeout(() => {
      ids = ["new-entry"];
    }, 5);

    await waitForNewEntryId(() => ids, new Set(["old-entry"]), { timeoutMs: 100, intervalMs: 1 });

    expect(ids).toEqual(["new-entry"]);
  });

  it("throws after the timeout when no new entry id arrives", async () => {
    await expect(
      waitForNewEntryId(() => ["old-entry"], new Set(["old-entry"]), {
        timeoutMs: 10,
        intervalMs: 1,
      }),
    ).rejects.toThrow("Timed out waiting for a new session entry");
  });
});

describe("waitForSessionTurnSettlement", () => {
  it("waits through an async workflow-dispatched turn before returning", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    let isStreaming = false;
    let resolvedAt: number | undefined;
    setTimeout(() => {
      isStreaming = true;
    }, 5);
    setTimeout(() => {
      isStreaming = false;
    }, 20);

    const settled = waitForSessionTurnSettlement(() => ({ isStreaming, pendingMessageCount: 0 }), {
      timeoutMs: 100,
      intervalMs: 1,
      idleGraceMs: 10,
    }).then(() => {
      resolvedAt = Date.now();
    });

    await vi.advanceTimersByTimeAsync(29);
    expect(resolvedAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect(resolvedAt).toBe(30);
  });

  it("waits out the idle gap between workflow steps, then ends as soon as the workflow does", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let workflowActive = true;
    setTimeout(() => {
      workflowActive = false;
    }, 60_000);
    let resolvedAt: number | undefined;
    const settled = waitForSessionTurnSettlement(() => ({
      isStreaming: false,
      pendingMessageCount: 0,
      workflowActive,
    })).then(() => {
      resolvedAt = Date.now();
    });

    await vi.advanceTimersByTimeAsync(61_000);
    await settled;
    expect(resolvedAt).toBeGreaterThanOrEqual(60_000);
    expect(resolvedAt).toBeLessThan(60_500);
  });

  it("waits until queued follow-ups clear and the session remains idle", async () => {
    let pendingMessageCount = 1;
    setTimeout(() => {
      pendingMessageCount = 0;
    }, 5);

    await waitForSessionTurnSettlement(() => ({ isStreaming: false, pendingMessageCount }), {
      timeoutMs: 100,
      intervalMs: 1,
      idleGraceMs: 5,
    });

    expect(pendingMessageCount).toBe(0);
  });

  it("does not time out while the session keeps making progress past the stall window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    // A live /analyze run stays active far longer than any reasonable total
    // cap while its status keeps changing between steps; the timeout must
    // detect a stalled session (frozen status), not cap total runtime.
    let isStreaming = true;
    let pendingMessageCount = 0;
    for (let t = 8; t <= 48; t += 8) {
      setTimeout(() => {
        isStreaming = !isStreaming;
        pendingMessageCount = isStreaming ? 0 : 1;
      }, t);
    }
    setTimeout(() => {
      isStreaming = false;
      pendingMessageCount = 0;
    }, 56);

    let resolved = false;
    const settled = waitForSessionTurnSettlement(() => ({ isStreaming, pendingMessageCount }), {
      timeoutMs: 10,
      intervalMs: 1,
      idleGraceMs: 3,
    }).then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(70);
    await settled;
    expect(resolved).toBe(true);
  });

  it("does not time out while a progress token keeps advancing during one long turn", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    // A single long model generation keeps isStreaming=true with no
    // pending-count changes; streamed session events are the only signal
    // that the turn is alive. The stall clock must reset on that signal.
    let isStreaming = true;
    let progressToken = 0;
    for (let t = 4; t <= 44; t += 4) {
      setTimeout(() => {
        progressToken += 1;
      }, t);
    }
    setTimeout(() => {
      isStreaming = false;
    }, 52);

    let resolved = false;
    const settled = waitForSessionTurnSettlement(
      () => ({ isStreaming, pendingMessageCount: 0, progressToken }),
      {
        timeoutMs: 10,
        intervalMs: 1,
        idleGraceMs: 3,
      },
    ).then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(70);
    await settled;
    expect(resolved).toBe(true);
  });

  it("throws after the timeout when the session remains active", async () => {
    await expect(
      waitForSessionTurnSettlement(() => ({ isStreaming: true, pendingMessageCount: 0 }), {
        timeoutMs: 10,
        intervalMs: 1,
        idleGraceMs: 5,
      }),
    ).rejects.toThrow("Timed out waiting for the session turn to settle");
  });
});

describe("waitWithStallGuard", () => {
  it("rejects once the progress token stops advancing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const guarded = waitWithStallGuard(new Promise<void>(() => {}), () => 0, {
        timeoutMs: 10,
        intervalMs: 1,
      });
      const expectation = expect(guarded).rejects.toThrow(
        "Timed out waiting for the session to settle",
      );
      await vi.advanceTimersByTimeAsync(20);
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reject while the progress token keeps advancing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      let token = 0;
      let resolveSettled: () => void = () => {};
      const settled = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });
      const guarded = waitWithStallGuard(settled, () => token, {
        timeoutMs: 10,
        intervalMs: 1,
      });
      for (let t = 4; t <= 44; t += 4) {
        setTimeout(() => {
          token += 1;
        }, t);
      }
      setTimeout(() => {
        resolveSettled();
      }, 48);
      await vi.advanceTimersByTimeAsync(60);
      await expect(guarded).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("findUnresolvedToolCalls", () => {
  it("reports tool calls from the latest assistant tool-use turn that have no result", () => {
    expect(
      findUnresolvedToolCalls([
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_crypto_price",
              arguments: { id: "bitcoin" },
            },
          ],
          stopReason: "toolUse",
        }),
      ]),
    ).toEqual([
      {
        id: "call-1",
        name: "get_crypto_price",
      },
    ]);
  });

  it("does not report calls that have matching tool results", () => {
    expect(
      findUnresolvedToolCalls([
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_crypto_price",
              arguments: { id: "bitcoin" },
            },
          ],
          stopReason: "toolUse",
        }),
        messageEntry("t1", {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "get_crypto_price",
          content: [{ type: "text", text: "BTC quote" }],
          isError: false,
        }),
      ]),
    ).toEqual([]);
  });

  it("reports OpenAI-style tool calls while their results are still pending", () => {
    expect(
      findUnresolvedToolCalls([
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-openai-1",
              name: "get_stock_quote",
              arguments: { symbol: "NVDA" },
            },
          ],
          stopReason: "tool_calls",
        }),
      ]),
    ).toEqual([
      {
        id: "call-openai-1",
        name: "get_stock_quote",
      },
    ]);
  });

  // Pi's openai-completions adapter gives a call the server left unnamed the
  // id "", and a provider can repeat an id within one reply. Each result
  // settles exactly one call with its id.
  it.each(["", "call_0"])("settles calls with the repeated id %j one result at a time", (id) => {
    const reply = messageEntry("a1", {
      role: "assistant",
      content: [
        { type: "toolCall", id, name: "get_stock_quote", arguments: { symbol: "AAPL" } },
        { type: "toolCall", id, name: "get_stock_quote", arguments: { symbol: "MSFT" } },
      ],
      stopReason: "toolUse",
    });
    const result = (entryId: string) =>
      messageEntry(entryId, {
        role: "toolResult",
        toolCallId: id,
        toolName: "get_stock_quote",
        content: [{ type: "text", text: "quote" }],
        isError: false,
      });

    expect(findUnresolvedToolCalls([reply])).toEqual([
      { id, name: "get_stock_quote" },
      { id, name: "get_stock_quote" },
    ]);
    expect(findUnresolvedToolCalls([reply, result("t1")])).toEqual([
      { id, name: "get_stock_quote" },
    ]);
    expect(findUnresolvedToolCalls([reply, result("t1"), result("t2")])).toEqual([]);
  });

  it("ignores a tool call part with no string id", () => {
    const reply = messageEntry("a1", {
      role: "assistant",
      content: [
        { type: "toolCall", name: "get_stock_quote", arguments: { symbol: "AAPL" } },
        { type: "toolCall", id: 7, name: "get_stock_quote", arguments: { symbol: "MSFT" } },
        { type: "toolCall", id: "call_1", name: "get_stock_quote", arguments: { symbol: "NVDA" } },
      ],
      stopReason: "toolUse",
    });

    expect(findUnresolvedToolCalls([reply])).toEqual([{ id: "call_1", name: "get_stock_quote" }]);
  });

  // Pi never executes the tool calls of an assistant reply that ended in an
  // abort or error (a Stop while the model was streaming a tool call), so no
  // result will ever arrive for them. Waiting on them stalls a stopped run.
  it.each(["aborted", "error"])("ignores tool calls of a %s assistant reply", (stopReason) => {
    expect(
      findUnresolvedToolCalls([
        messageEntry("a1", {
          role: "assistant",
          content: [{ type: "toolCall", id: "call-cut", name: "get_stock_quote", arguments: {} }],
          stopReason,
          errorMessage: "This operation was aborted",
        }),
      ]),
    ).toEqual([]);
  });
});

function messageEntry(id: string, message: unknown) {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    message,
  };
}
