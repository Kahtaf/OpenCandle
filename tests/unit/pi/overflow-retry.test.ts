import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
  OVERFLOW_RETRY_FAILED_NOTICE,
  registerOverflowRetry,
} from "../../../src/pi/overflow-retry.js";

type Handler = (event: unknown, ctx?: unknown) => Promise<unknown>;

function emptyReply(id: string) {
  const message = {
    role: "assistant",
    content: [],
    stopReason: "stop",
  } as unknown as AssistantMessage;
  return { type: "message", id, parentId: null, timestamp: "", message };
}

function harness(hasUI: boolean) {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  } as unknown as ExtensionAPI;
  registerOverflowRetry(pi);
  const notify = vi.fn();
  const branch: unknown[] = [
    { type: "message", id: "u1", parentId: null, timestamp: "", message: { role: "user" } },
  ];
  const ctx = { hasUI, ui: { notify }, sessionManager: { getBranch: () => branch } };
  const fire = async (event: string, payload: Record<string, unknown> = {}) => {
    let result: unknown;
    for (const handler of handlers.get(event) ?? [])
      result = await handler({ type: event, ...payload }, ctx);
    return result;
  };
  const compact = () => fire("session_compact", { reason: "overflow", willRetry: false });
  const settle = (replyId: string) => {
    branch.push(emptyReply(replyId));
    return fire("agent_before_settle", {
      outcome: "completed",
      entries: [],
      continue: false,
      context: { contextEntries: [] },
    }) as Promise<{ continue?: boolean } | undefined>;
  };
  return { fire, compact, settle, notify };
}

describe("registerOverflowRetry", () => {
  it("retries once even when Pi compacts again after the retry", async () => {
    const run = harness(false);
    await run.compact();
    expect((await run.settle("a1"))?.continue).toBe(true);
    // The retry added history and overflowed too, so Pi compacted again.
    await run.compact();
    expect(await run.settle("a2")).toBeUndefined();
  });

  it("tells a terminal user once when the retry is empty too", async () => {
    const run = harness(true);
    await run.compact();
    await run.settle("a1");
    expect(run.notify).not.toHaveBeenCalled();
    await run.settle("a2");
    await run.settle("a3");
    expect(run.notify).toHaveBeenCalledTimes(1);
    expect(run.notify).toHaveBeenCalledWith(OVERFLOW_RETRY_FAILED_NOTICE, "warning");
  });

  it("leaves the empty-reply card to the GUI, which has no terminal UI", async () => {
    const run = harness(false);
    await run.compact();
    await run.settle("a1");
    await run.settle("a2");
    expect(run.notify).not.toHaveBeenCalled();
  });

  it("starts fresh for the next run", async () => {
    const run = harness(true);
    await run.compact();
    await run.settle("a1");
    await run.settle("a2");
    await run.fire("agent_settled", { aborted: false });
    await run.compact();
    expect((await run.settle("a3"))?.continue).toBe(true);
    expect(run.notify).toHaveBeenCalledTimes(1);
  });
});
