// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatRun } from "../../../gui/web/src/hooks/useChatRun.jsx";
import { RuntimeTransportContext } from "../../../gui/web/src/runtime/runtime-transport-context.js";

let latestRun: ReturnType<typeof useChatRun> | undefined;
let root: Root;
let container: HTMLDivElement;

function Probe({ onRunError }: { onRunError: (sessionId: string) => void }) {
  latestRun = useChatRun({
    activeSessionId: "session-1",
    setToast: vi.fn(),
    onRunStart: vi.fn(),
    onRunError,
  });
  return null;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  latestRun = undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("useChatRun terminal state", () => {
  it("accepts a completed response after an SSE keepalive comment", async () => {
    const transport = {
      startChatRun: vi.fn(
        async () =>
          new Response(': keepalive\n\ndata: {"type":"run.completed"}\n\n', {
            headers: { "content-type": "text/event-stream" },
          }),
      ),
    };
    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError: vi.fn() }),
        ),
      ),
    );
    await act(async () => latestRun?.startChatRun("Research AAPL"));
    expect(latestRun?.runState).toBe("ready");
  });

  it.each([null, 'data: {"type":"run.started"}\n\n'])(
    "does not report completion when the stream ends without a terminal event (%s)",
    async (body) => {
      const onRunError = vi.fn();
      const transport = {
        startChatRun: vi.fn(
          async () =>
            new Response(body, {
              headers: { "content-type": "text/event-stream" },
            }),
        ),
      };
      await act(async () =>
        root.render(
          React.createElement(
            RuntimeTransportContext.Provider,
            { value: transport },
            React.createElement(Probe, { onRunError }),
          ),
        ),
      );
      await act(async () => latestRun?.startChatRun("Research AAPL"));
      expect(latestRun?.runState).toBe("failed");
      expect(onRunError).toHaveBeenCalledWith("session-1");
    },
  );

  it("clears the optimistic queued projection when SSE reports a terminal failure", async () => {
    const onRunError = vi.fn();
    const transport = {
      startChatRun: vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"type":"run.failed","error":{"message":"Runtime stopped"}}\n\n',
                  ),
                );
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      ),
    };

    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError }),
        ),
      ),
    );

    await act(async () => latestRun?.startChatRun("Research AAPL"));

    expect(onRunError).toHaveBeenCalledOnce();
    expect(onRunError).toHaveBeenCalledWith("session-1");
    expect(latestRun?.runState).toBe("failed");
  });

  it("does not start a second run for a chat whose reply is still streaming", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const transport = {
      startChatRun: vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
                controller.enqueue(new TextEncoder().encode('data: {"type":"run.started"}\n\n'));
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      ),
    };
    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError: vi.fn() }),
        ),
      ),
    );
    let first: Promise<unknown> | undefined;
    await act(async () => {
      first = latestRun?.startChatRun("Research AAPL");
    });
    expect(latestRun?.runState).toBe("streaming");

    let second: Promise<unknown> | undefined;
    await act(async () => {
      second = latestRun?.startChatRun("And MSFT?");
    });

    expect(transport.startChatRun).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toEqual({ started: false, sessionId: "session-1" });

    await act(async () => {
      stream.enqueue(new TextEncoder().encode('data: {"type":"run.completed"}\n\n'));
      stream.close();
      await first;
    });
    expect(latestRun?.runState).toBe("ready");
  });

  it("keeps a new run active when the previous Stop acknowledgement arrives late", async () => {
    let confirmStop!: (result: { ok: boolean; cancelled: boolean }) => void;
    const stopped = new Promise<{ ok: boolean; cancelled: boolean }>((resolve) => {
      confirmStop = resolve;
    });
    const transport = {
      startChatRun: vi.fn(
        (_id: string, _body: unknown, signal: AbortSignal) =>
          new Promise<Response>((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new DOMException("Stopped", "AbortError")),
            );
          }),
      ),
      cancelChatRun: vi.fn(() => stopped),
    };
    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError: vi.fn() }),
        ),
      ),
    );
    let first: Promise<unknown> | undefined;
    await act(async () => {
      first = latestRun?.startChatRun("First request");
    });
    await act(async () => latestRun?.stopRun());
    await act(async () => first);
    let second: Promise<unknown> | undefined;
    await act(async () => {
      second = latestRun?.startChatRun("Next request");
    });
    expect(latestRun?.runState).toBe("connecting");
    await act(async () => confirmStop({ ok: true, cancelled: true }));
    expect(latestRun?.runState).toBe("connecting");
    await act(async () => latestRun?.stopRun());
    await act(async () => second);
  });

  it("retries a stopped run with a fresh action id instead of replaying the stopped one", async () => {
    const startBodies: Array<{ actionId: string }> = [];
    const cancelBodies: Array<{ targetActionId: string }> = [];
    const transport = {
      startChatRun: vi.fn(
        (_sessionId: string, body: { actionId: string }, signal: AbortSignal) =>
          new Promise<Response>((_resolve, reject) => {
            startBodies.push(body);
            signal.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
            );
          }),
      ),
      cancelChatRun: vi.fn(async (_sessionId: string, body: { targetActionId: string }) => {
        cancelBodies.push(body);
        return { ok: true, cancelled: true, duplicate: false };
      }),
    };

    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError: vi.fn() }),
        ),
      ),
    );

    let firstRun: Promise<unknown> | undefined;
    await act(async () => {
      firstRun = latestRun?.startChatRun("Research AAPL");
    });
    await act(async () => latestRun?.stopRun());
    await act(async () => firstRun);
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
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"run.completed"}\n\n'));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }),
    };

    await act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(Probe, { onRunError: vi.fn() }),
        ),
      ),
    );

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
    function ToastProbe() {
      latestRun = useChatRun({
        activeSessionId: "session-1",
        setToast: (message: string) => {
          if (message) toasts.push(message);
        },
        onRunStart: vi.fn(),
        onRunError: vi.fn(),
      });
      return null;
    }
    const busy = (activeActionId?: string) =>
      new Response(
        JSON.stringify({
          error: "Session already has an active run",
          code: "session_busy",
          ...(activeActionId ? { activeActionId } : {}),
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    const completed = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"run.completed"}\n\n'));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );

    async function renderWith(transport: unknown) {
      toasts.length = 0;
      await act(async () =>
        root.render(
          React.createElement(
            RuntimeTransportContext.Provider,
            { value: transport },
            React.createElement(ToastProbe),
          ),
        ),
      );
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
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener("abort", () =>
                  reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
                );
              });
            }
            // The stopped run still owns the session for a moment.
            return call === 2 ? busy(startBodies[0]?.actionId) : completed();
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      let firstRun: Promise<unknown> | undefined;
      await act(async () => {
        firstRun = latestRun?.startChatRun("Compare AAPL and MSFT");
      });
      await act(async () => latestRun?.stopRun());
      await act(async () => firstRun);
      toasts.length = 0;

      let retry: Promise<unknown> | undefined;
      await act(async () => {
        retry = latestRun?.startChatRun("Compare AAPL and MSFT");
      });
      // Busy is not an error while the stopped run winds down.
      expect(latestRun?.runState).toBe("connecting");
      await act(async () => retry);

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
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener("abort", () =>
                  reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
                );
              });
            }
            return busy("chat-from-another-tab");
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      let firstRun: Promise<unknown> | undefined;
      await act(async () => {
        firstRun = latestRun?.startChatRun("Compare AAPL and MSFT");
      });
      await act(async () => latestRun?.stopRun());
      await act(async () => firstRun);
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
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener("abort", () =>
                  reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
                );
              });
            }
            return busy(firstActionId);
          },
        ),
        cancelChatRun: vi.fn(async () => ({ ok: false })),
      };
      let firstActionId = "";
      await renderWith(transport);

      let firstRun: Promise<unknown> | undefined;
      await act(async () => {
        firstRun = latestRun?.startChatRun("Compare AAPL and MSFT");
      });
      await act(async () => latestRun?.stopRun());
      await act(async () => firstRun);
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
            return new Promise<Response>((_resolve, reject) => {
              signal.addEventListener("abort", () =>
                reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
              );
            });
          }
          return call === 2 ? completed() : busy();
        }),
        cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true, duplicate: false })),
      };
      await renderWith(transport);

      let firstRun: Promise<unknown> | undefined;
      await act(async () => {
        firstRun = latestRun?.startChatRun("Compare AAPL and MSFT");
      });
      await act(async () => latestRun?.stopRun());
      await act(async () => firstRun);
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
  type Snapshots = Record<string, { activeRun: { actionId: string } | null }>;
  let startedActionIds: string[];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const transport = {
    startChatRun: vi.fn(async (_sessionId: string, body: { actionId: string }) => {
      startedActionIds.push(body.actionId);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode('data: {"type":"run.started"}\n\n'));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }),
    cancelChatRun: vi.fn(async () => ({ ok: true, cancelled: true })),
  };
  function SnapshotProbe({ sessionSnapshots }: { sessionSnapshots: Snapshots }) {
    latestRun = useChatRun({
      activeSessionId: "session-1",
      sessionSnapshots,
      setToast: vi.fn(),
      onRunStart: vi.fn(),
      onRunError: vi.fn(),
    });
    return null;
  }
  const renderSnapshot = (activeRunId: string | null) =>
    act(async () =>
      root.render(
        React.createElement(
          RuntimeTransportContext.Provider,
          { value: transport },
          React.createElement(SnapshotProbe, {
            sessionSnapshots: {
              "session-1": { activeRun: activeRunId ? { actionId: activeRunId } : null },
            },
          }),
        ),
      ),
    );
  async function runToEnd(terminal: string) {
    let run: Promise<unknown> | undefined;
    await act(async () => {
      run = latestRun?.startChatRun("Research AAPL");
    });
    const actionId = startedActionIds.at(-1) as string;
    await renderSnapshot(actionId);
    expect(latestRun?.runState).toBe("streaming");
    await act(async () => {
      stream.enqueue(new TextEncoder().encode(`data: ${terminal}\n\n`));
      stream.close();
      await run;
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

    let nextRun: Promise<unknown> | undefined;
    await act(async () => {
      nextRun = latestRun?.startChatRun("And MSFT?");
    });
    const nextActionId = startedActionIds.at(-1) as string;
    expect(nextActionId).not.toBe(finishedRun);
    await renderSnapshot(nextActionId);
    expect(latestRun?.runState).toBe("streaming");

    await act(async () => {
      stream.enqueue(new TextEncoder().encode('data: {"type":"run.completed"}\n\n'));
      stream.close();
      await nextRun;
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
