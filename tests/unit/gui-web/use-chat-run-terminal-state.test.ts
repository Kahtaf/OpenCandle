// @vitest-environment jsdom

import React, { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatRun } from "../../../gui/web/src/hooks/useChatRun.jsx";
import { usePageRoot } from "../../support/dom.js";
import { renderWithTransport } from "../../support/gui-runtime.js";

let latestRun: ReturnType<typeof useChatRun> | undefined;

function Probe(props: Partial<Parameters<typeof useChatRun>[0]>) {
  latestRun = useChatRun({
    activeSessionId: "session-1",
    setToast: vi.fn(),
    onRunStart: vi.fn(),
    onRunError: vi.fn(),
    ...props,
  });
  return null;
}

const renderProbe = (transport: unknown, props: Partial<Parameters<typeof useChatRun>[0]> = {}) =>
  renderWithTransport(transport, React.createElement(Probe, props));

function sseResponse(body: BodyInit | null): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const sseBlock = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;

const completed = () => sseResponse(sseBlock({ type: "run.completed" }));

/** A run response that has started and stays open until the test closes it. */
function openRun() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = sseResponse(
    new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    }),
  );
  const send = (event: Record<string, unknown>) =>
    controller.enqueue(encoder.encode(sseBlock(event)));
  send({ type: "run.started" });
  return {
    response,
    end(event: Record<string, unknown>) {
      send(event);
      controller.close();
    },
  };
}

/** What fetch does for a run the user stops: hang until the signal aborts it. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<Response>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
  });

/** Starts a run without waiting for it; the caller awaits `run` after ending or stopping it. */
async function start(prompt: string) {
  let run: Promise<unknown> | undefined;
  await act(async () => {
    run = latestRun?.startChatRun(prompt);
  });
  return { run };
}

async function startThenStop(prompt: string) {
  const { run } = await start(prompt);
  await act(async () => latestRun?.stopRun());
  await act(async () => run);
}

beforeEach(() => {
  latestRun = undefined;
});

usePageRoot();

describe("useChatRun terminal state", () => {
  it("accepts a completed response after an SSE keepalive comment", async () => {
    const transport = {
      startChatRun: vi.fn(async () =>
        sseResponse(': keepalive\n\ndata: {"type":"run.completed"}\n\n'),
      ),
    };
    await renderProbe(transport);
    await act(async () => latestRun?.startChatRun("Research AAPL"));
    expect(latestRun?.runState).toBe("ready");
  });

  it.each([null, 'data: {"type":"run.started"}\n\n'])(
    "does not report completion when the stream ends without a terminal event (%s)",
    async (body) => {
      const onRunError = vi.fn();
      const transport = {
        startChatRun: vi.fn(async () => sseResponse(body)),
      };
      await renderProbe(transport, { onRunError });
      await act(async () => latestRun?.startChatRun("Research AAPL"));
      expect(latestRun?.runState).toBe("failed");
      expect(onRunError).toHaveBeenCalledWith("session-1");
    },
  );

  it("clears the optimistic queued projection when SSE reports a terminal failure", async () => {
    const onRunError = vi.fn();
    const transport = {
      startChatRun: vi.fn(async () =>
        sseResponse(sseBlock({ type: "run.failed", error: { message: "Runtime stopped" } })),
      ),
    };

    await renderProbe(transport, { onRunError });

    await act(async () => latestRun?.startChatRun("Research AAPL"));

    expect(onRunError).toHaveBeenCalledOnce();
    expect(onRunError).toHaveBeenCalledWith("session-1");
    expect(latestRun?.runState).toBe("failed");
  });

  it("does not start a second run for a chat whose reply is still streaming", async () => {
    const run = openRun();
    const transport = { startChatRun: vi.fn(async () => run.response) };
    await renderProbe(transport);
    const first = await start("Research AAPL");
    expect(latestRun?.runState).toBe("streaming");

    const second = await start("And MSFT?");

    expect(transport.startChatRun).toHaveBeenCalledTimes(1);
    await expect(second.run).resolves.toEqual({ started: false, sessionId: "session-1" });

    await act(async () => {
      run.end({ type: "run.completed" });
      await first.run;
    });
    expect(latestRun?.runState).toBe("ready");
  });

  it("keeps a new run active when the previous Stop acknowledgement arrives late", async () => {
    let confirmStop!: (result: { ok: boolean; cancelled: boolean }) => void;
    const stopped = new Promise<{ ok: boolean; cancelled: boolean }>((resolve) => {
      confirmStop = resolve;
    });
    const transport = {
      startChatRun: vi.fn((_id: string, _body: unknown, signal: AbortSignal) =>
        untilAborted(signal),
      ),
      cancelChatRun: vi.fn(() => stopped),
    };
    await renderProbe(transport);
    await startThenStop("First request");
    const second = await start("Next request");
    expect(latestRun?.runState).toBe("connecting");
    await act(async () => confirmStop({ ok: true, cancelled: true }));
    expect(latestRun?.runState).toBe("connecting");
    await act(async () => latestRun?.stopRun());
    await act(async () => second.run);
  });

  it("retries a stopped run with a fresh action id instead of replaying the stopped one", async () => {
    const startBodies: Array<{ actionId: string }> = [];
    const cancelBodies: Array<{ targetActionId: string }> = [];
    const transport = {
      startChatRun: vi.fn((_sessionId: string, body: { actionId: string }, signal: AbortSignal) => {
        startBodies.push(body);
        return untilAborted(signal);
      }),
      cancelChatRun: vi.fn(async (_sessionId: string, body: { targetActionId: string }) => {
        cancelBodies.push(body);
        return { ok: true, cancelled: true, duplicate: false };
      }),
    };

    await renderProbe(transport);

    await startThenStop("Research AAPL");
    expect(cancelBodies).toEqual([
      expect.objectContaining({ targetActionId: startBodies[0]?.actionId }),
    ]);

    await act(async () => {
      void latestRun?.retryRun();
    });

    expect(startBodies).toHaveLength(2);
    expect(startBodies[1]?.actionId).toBeTruthy();
    expect(startBodies[1]?.actionId).not.toBe(startBodies[0]?.actionId);
  });

  it("retries a stopped turn with a fresh action id even after a completed retry kept its id", async () => {
    const startBodies: Array<{ actionId: string }> = [];
    const transport = {
      startChatRun: vi.fn(async (_sessionId: string, body: { actionId: string }) => {
        startBodies.push(body);
        return completed();
      }),
    };

    await renderProbe(transport);

    await act(async () => latestRun?.startChatRun("Research AAPL"));
    expect(latestRun?.runState).toBe("ready");

    await act(async () => {
      void latestRun?.retryRun(undefined, { freshActionId: true });
    });

    expect(startBodies).toHaveLength(2);
    expect(startBodies[1]?.actionId).toBeTruthy();
    expect(startBodies[1]?.actionId).not.toBe(startBodies[0]?.actionId);
  });

  describe("starting right after Stop while the server is still releasing the session", () => {
    const toasts: string[] = [];
    const busy = (activeActionId?: string) =>
      new Response(
        JSON.stringify({
          error: "Session already has an active run",
          code: "session_busy",
          ...(activeActionId ? { activeActionId } : {}),
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );

    async function renderWith(transport: unknown) {
      toasts.length = 0;
      await renderProbe(transport, {
        setToast: (message: string) => {
          if (message) toasts.push(message);
        },
      });
    }

    it("waits for the stopped run to release the session, then starts the retry", async () => {
      const startBodies: Array<{ actionId: string }> = [];
      let call = 0;
      const transport = {
        startChatRun: vi.fn(
          async (_sessionId: string, body: { actionId: string }, signal: AbortSignal) => {
            startBodies.push(body);
            call += 1;
            if (call === 1) {
              return untilAborted(signal);
            }
            // The stopped run still owns the session for a moment.
            return call === 2 ? busy(startBodies[0]?.actionId) : completed();
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      await startThenStop("Compare AAPL and MSFT");
      toasts.length = 0;

      const retry = await start("Compare AAPL and MSFT");
      // Busy is not an error while the stopped run winds down.
      expect(latestRun?.runState).toBe("connecting");
      await act(async () => retry.run);

      expect(transport.startChatRun).toHaveBeenCalledTimes(3);
      expect(startBodies[2]?.actionId).toBe(startBodies[1]?.actionId);
      expect(latestRun?.runState).toBe("ready");
      expect(toasts).toEqual([]);
    });

    it("does not wait behind a different run that owns the session after a Stop", async () => {
      const startBodies: Array<{ actionId: string }> = [];
      let call = 0;
      const transport = {
        startChatRun: vi.fn(
          async (_sessionId: string, body: { actionId: string }, signal: AbortSignal) => {
            startBodies.push(body);
            call += 1;
            if (call === 1) {
              return untilAborted(signal);
            }
            return busy("chat-from-another-tab");
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      await startThenStop("Compare AAPL and MSFT");
      toasts.length = 0;
      await act(async () => latestRun?.startChatRun("Compare AAPL and MSFT"));

      expect(transport.startChatRun).toHaveBeenCalledTimes(2);
      expect(latestRun?.runState).toBe("failed");
      expect(toasts).toEqual(["Session already has an active run"]);
    });

    it("does not wait when the server did not confirm the Stop", async () => {
      let call = 0;
      const transport = {
        startChatRun: vi.fn(
          async (_sessionId: string, body: { actionId: string }, signal: AbortSignal) => {
            call += 1;
            if (call === 1) {
              firstActionId = body.actionId;
              return untilAborted(signal);
            }
            return busy(firstActionId);
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: false })),
      };
      let firstActionId = "";
      await renderWith(transport);

      await startThenStop("Compare AAPL and MSFT");
      toasts.length = 0;
      await act(async () => latestRun?.startChatRun("Compare AAPL and MSFT"));

      expect(transport.startChatRun).toHaveBeenCalledTimes(2);
      expect(latestRun?.runState).toBe("failed");
    });

    it("waits only for the first start after a Stop, not for later unrelated busy runs", async () => {
      let call = 0;
      const transport = {
        startChatRun: vi.fn(async (_sessionId: string, _body: unknown, signal: AbortSignal) => {
          call += 1;
          if (call === 1) {
            return untilAborted(signal);
          }
          return call === 2 ? completed() : busy();
        }),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      await startThenStop("Compare AAPL and MSFT");
      await act(async () => latestRun?.startChatRun("Compare AAPL and MSFT"));
      expect(latestRun?.runState).toBe("ready");
      toasts.length = 0;

      // Another tab's run now owns the session: this tab's next prompt is
      // rejected as busy rather than silently queued behind it.
      await act(async () => latestRun?.startChatRun("Something else"));
      expect(transport.startChatRun).toHaveBeenCalledTimes(3);
      expect(latestRun?.runState).toBe("failed");
      expect(toasts).toEqual(["Session already has an active run"]);
    });

    it("still reports a busy session that this tab did not just stop", async () => {
      const transport = { startChatRun: vi.fn(async () => busy()) };
      await renderWith(transport);

      await act(async () => latestRun?.startChatRun("Research AAPL"));

      expect(transport.startChatRun).toHaveBeenCalledTimes(1);
      expect(latestRun?.runState).toBe("failed");
      expect(toasts).toEqual(["Session already has an active run"]);
    });
  });
});

// The run's terminal SSE event and the WebSocket snapshot travel on different
// channels. A snapshot built before the server released the run still names it
// as active, and can reach the browser after the run already ended here.
describe("a session snapshot that lags behind the run's end", () => {
  let startedActionIds: string[];
  let stream: ReturnType<typeof openRun>;
  const transport = {
    startChatRun: vi.fn(async (_sessionId: string, body: { actionId: string }) => {
      startedActionIds.push(body.actionId);
      stream = openRun();
      return stream.response;
    }),
    cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true })),
  };
  const renderSnapshot = (activeRunId: string | null) =>
    renderProbe(transport, {
      sessionSnapshots: {
        "session-1": { activeRun: activeRunId ? { actionId: activeRunId } : null },
      },
    });
  async function runToEnd(terminal: string) {
    const run = await start("Research AAPL");
    const actionId = startedActionIds.at(-1) as string;
    await renderSnapshot(actionId);
    expect(latestRun?.runState).toBe("streaming");
    await act(async () => {
      stream.end(JSON.parse(terminal));
      await run.run;
    });
    return actionId;
  }

  beforeEach(() => {
    startedActionIds = [];
    transport.startChatRun.mockClear();
  });

  it.each([
    ['{"type":"run.completed"}', "ready"],
    ['{"type":"run.failed","error":{"message":"Runtime stopped"}}', "failed"],
  ])("keeps Send after %s when a late snapshot still names that run", async (terminal, settled) => {
    await renderSnapshot(null);
    const finishedRun = await runToEnd(terminal);
    expect(latestRun?.runState).toBe(settled);

    await renderSnapshot(finishedRun);

    expect(latestRun?.runState).toBe(settled);
    expect(latestRun?.runStates["session-1"]).toBe(settled);
  });

  it("shows Stop for a different run the server reports after this one ended", async () => {
    await renderSnapshot(null);
    const finishedRun = await runToEnd('{"type":"run.completed"}');
    await renderSnapshot(finishedRun);
    expect(latestRun?.runState).toBe("ready");

    await renderSnapshot("run-from-another-tab");

    expect(latestRun?.runState).toBe("streaming");
  });

  it("shows Stop for this tab's next run once the server reports it", async () => {
    await renderSnapshot(null);
    const finishedRun = await runToEnd('{"type":"run.completed"}');
    await renderSnapshot(finishedRun);

    const nextRun = await start("And MSFT?");
    const nextActionId = startedActionIds.at(-1) as string;
    expect(nextActionId).not.toBe(finishedRun);
    await renderSnapshot(nextActionId);
    expect(latestRun?.runState).toBe("streaming");

    await act(async () => {
      stream.end({ type: "run.completed" });
      await nextRun.run;
    });
  });

  it("hides a snapshot's run only after the server confirms this tab stopped it", async () => {
    let confirmStop!: (result: { ok: boolean; cancelled: boolean }) => void;
    transport.cancelChatRun.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirmStop = resolve;
        }),
    );
    await renderSnapshot("restored-run");
    expect(latestRun?.runState).toBe("streaming");

    await act(async () => latestRun?.stopRun());
    await renderSnapshot("restored-run");
    expect(latestRun?.runState).toBe("streaming");

    await act(async () => confirmStop({ ok: true, cancelled: true }));
    await renderSnapshot("restored-run");
    expect(latestRun?.runState).toBe("ready");
  });
});

describe("useChatRun across sessions", () => {
  it("keeps a running session's stream while another session's run starts and completes", async () => {
    const runInA = openRun();
    const transport = {
      startChatRun: vi.fn(async (sessionId: string) =>
        sessionId === "session-a" ? runInA.response : completed(),
      ),
    };
    const render = (activeSessionId: string) => renderProbe(transport, { activeSessionId });

    await render("session-a");
    const runA = await start("Build me a balanced portfolio with $50,000");
    expect(latestRun?.runStates["session-a"]).toBe("streaming");

    // The user opens a new chat and sends there while A is still streaming.
    await render("session-b");
    expect(latestRun?.runState).toBe("ready");
    await act(async () => latestRun?.startChatRun("What is AAPL trading at?"));

    expect(transport.startChatRun).toHaveBeenCalledTimes(2);
    expect(transport.startChatRun.mock.calls.map(([sessionId]) => sessionId)).toEqual([
      "session-a",
      "session-b",
    ]);
    expect(latestRun?.runStates["session-b"]).toBe("ready");
    expect(latestRun?.runStates["session-a"]).toBe("streaming");

    await act(async () => {
      runInA.end({ type: "run.completed", sessionId: "session-a" });
      await runA.run;
    });
    expect(latestRun?.runStates["session-a"]).toBe("ready");
  });
});
