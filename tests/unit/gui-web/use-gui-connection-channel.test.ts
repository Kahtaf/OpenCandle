// @vitest-environment jsdom

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGuiConnection } from "../../../gui/web/src/hooks/useGuiConnection.jsx";
import { subscribeSessionActionErrors } from "../../../gui/web/src/lib/session-action-errors.js";
import { usePageRoot } from "../../support/dom.js";
import { renderWithTransport } from "../../support/gui-runtime.js";

const toasts = vi.hoisted(() => ({
  calls: [] as Array<{ description?: string; variant?: string }>,
}));
vi.mock("../../../gui/web/src/components/ui/use-toast.jsx", () => ({
  toast: (payload: { description?: string; variant?: string }) => toasts.calls.push(payload),
}));

type Connection = ReturnType<typeof useGuiConnection>;

type FakeChannel = {
  readyState: number;
  sent: string[];
  closed: boolean;
  deliver: (message: Record<string, unknown>) => void;
  drop: () => void;
  send: (message: string) => void;
  close: () => void;
};

function createFakeTransport(bootstrapData: Record<string, unknown>) {
  const channels: FakeChannel[] = [];
  let resolveBootstrap: ((data: Record<string, unknown>) => void) | undefined;
  const transport = {
    kind: "loopback",
    bootstrap: vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveBootstrap = resolve;
        }),
    ),
    postCommand: vi.fn(async () => bootstrapData),
    loadSession: vi.fn(async () => bootstrapData),
    createSession: vi.fn(async () => bootstrapData),
    openEventChannel: vi.fn(
      ({ onMessage, onClose }: { onMessage: (raw: string) => void; onClose: () => void }) => {
        const channel: FakeChannel = {
          readyState: 1,
          sent: [],
          closed: false,
          deliver: (message) => onMessage(JSON.stringify(message)),
          drop: () => {
            channel.readyState = 3;
            onClose();
          },
          send: (message) => channel.sent.push(message),
          close: () => {
            channel.closed = true;
            channel.readyState = 3;
            onClose();
          },
        };
        channels.push(channel);
        return channel;
      },
    ),
  };
  return {
    transport,
    channels,
    resolveBootstrap: (data: Record<string, unknown> = bootstrapData) => resolveBootstrap?.(data),
  };
}

const HTTP_BOOTSTRAP = {
  role: "writer",
  sessionId: "http-session",
  supportsSessionActions: true,
  coordination: { sessionId: "http-session", writable: true },
  catalog: { tools: [], workflows: [], providers: [] },
  modelSetup: { requirement: "ready", providers: [], availableModels: [] },
  sessions: [],
  snapshot: { sessionId: "http-session", entries: [{ id: "stale-http-entry" }], events: [] },
};

const BOOT = {
  type: "boot",
  role: "writer",
  sessionId: "live-session",
  supportsSessionActions: true,
  coordination: { sessionId: "live-session", writable: true },
  catalog: { tools: [], workflows: [], providers: [] },
  modelSetup: { requirement: "ready", providers: [], availableModels: [] },
  askUserPrompts: [],
};

const LIVE_SNAPSHOT = {
  type: "state.snapshot",
  sessionId: "live-session",
  entries: [{ id: "live-entry" }],
  events: [],
};

let latest: Connection | undefined;

function Probe() {
  latest = useGuiConnection();
  return null;
}

const render = (transport: unknown) => renderWithTransport(transport, React.createElement(Probe));

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  latest = undefined;
  toasts.calls = [];
});

afterEach(() => {
  vi.useRealTimers();
});

usePageRoot();

describe("useGuiConnection event channel (issue #334)", () => {
  it("ends on the live socket when its boot message arrives after the fallback started", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);

    // The boot message is late: the HTTP fallback serves the page meanwhile.
    await advance(1_600);
    expect(fake.transport.bootstrap).toHaveBeenCalledTimes(1);
    await act(async () => fake.resolveBootstrap());
    expect(latest?.currentSessionId).toBe("http-session");

    // ~3 s in, the same socket finally boots and pushes the session.
    await advance(1_400);
    await act(async () => {
      fake.channels[0].deliver(BOOT);
      fake.channels[0].deliver(LIVE_SNAPSHOT);
    });

    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0].closed).toBe(false);
    expect(latest?.role).toBe("writer");
    expect(latest?.currentSessionId).toBe("live-session");
    expect(latest?.sessionSnapshots["live-session"].entries).toEqual([{ id: "live-entry" }]);

    // Commands now travel over the live socket, not the HTTP fallback.
    await act(async () => {
      latest?.send("model.setup.refresh");
    });
    expect(fake.channels[0].sent).toHaveLength(1);
    expect(fake.transport.postCommand).not.toHaveBeenCalled();
  });

  it("keeps the catalog when a runtime status does not carry one", async () => {
    const catalog = {
      tools: [{ name: "get_stock_quote" }],
      workflows: [{ id: "compare" }],
      providers: [{ id: "yahoo" }],
    };
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);
    await act(async () => fake.channels[0].deliver({ ...BOOT, catalog }));
    expect(latest?.catalog).toEqual(catalog);

    // The hosted transport's offline and ownership notices state only the role.
    await act(async () =>
      fake.channels[0].deliver({
        type: "runtime.status",
        role: "offline",
        coordination: { ownerKind: "offline", writable: false },
        supportsSessionActions: false,
        modelSetup: BOOT.modelSetup,
      }),
    );

    expect(latest?.role).toBe("offline");
    expect(latest?.catalog).toEqual(catalog);
  });

  it("serves commands and the post-run read over HTTP while an open socket's boot is overdue", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);

    // The socket is open but has not booted: nothing will be pushed over it yet.
    await advance(1_600);
    await act(async () => fake.resolveBootstrap());
    await act(async () => {
      latest?.send("model.setup.refresh");
      latest?.syncSessionAfterRun("http-session");
    });
    expect(fake.channels[0].sent).toHaveLength(0);
    expect(fake.transport.postCommand).toHaveBeenCalledTimes(1);
    expect(fake.transport.loadSession).toHaveBeenCalledWith("http-session");
  });

  it("keeps the writer role while loading a chat another process is writing", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);
    await act(async () => fake.channels[0].deliver(BOOT));

    fake.transport.loadSession.mockResolvedValue({
      ...HTTP_BOOTSTRAP,
      role: "follower",
      coordination: { sessionId: "older-session", writable: false },
      sessionId: "older-session",
      snapshot: { sessionId: "older-session", entries: [], events: [] },
    });
    await act(async () => {
      await latest?.loadSession("older-session");
    });

    expect(latest?.currentSessionId).toBe("older-session");
    expect(latest?.role).toBe("writer");
  });

  it("keeps the current session and role when a new chat is created beside a running one", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);
    await act(async () => fake.channels[0].deliver(BOOT));

    fake.transport.createSession.mockResolvedValue({
      ...HTTP_BOOTSTRAP,
      role: "follower",
      coordination: { sessionId: "http-session", writable: false },
      detached: true,
    });
    await act(async () => {
      await latest?.newSession();
    });

    expect(latest?.currentSessionId).toBe("live-session");
    expect(latest?.role).toBe("writer");
    expect(latest?.sessionSnapshots["http-session"].entries).toEqual([{ id: "stale-http-entry" }]);
  });

  it("drops an HTTP fallback bootstrap that resolves after the socket booted", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);

    await advance(1_600);
    await act(async () => {
      fake.channels[0].deliver(BOOT);
      fake.channels[0].deliver(LIVE_SNAPSHOT);
    });
    // The fallback request was already in flight; its older answer lands late.
    await act(async () => fake.resolveBootstrap());

    expect(latest?.currentSessionId).toBe("live-session");
    expect(latest?.sessionSnapshots["live-session"].entries).toEqual([{ id: "live-entry" }]);
  });

  it("ignores a replaced socket's boot timer after an online reconnect", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);

    // A real socket reports its close asynchronously, so the old boot timer is still armed.
    const replaced = fake.channels[0];
    replaced.close = () => {
      replaced.closed = true;
    };
    await advance(1_000);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(fake.channels).toHaveLength(2);

    // Past the old socket's deadline but inside the new one's: no HTTP fallback yet.
    await advance(600);
    expect(fake.transport.bootstrap).not.toHaveBeenCalled();
    await act(async () => {
      fake.channels[1].deliver(BOOT);
      latest?.send("model.setup.refresh");
    });
    expect(fake.channels[1].sent).toHaveLength(1);
    expect(fake.transport.postCommand).not.toHaveBeenCalled();
  });

  it("retries a socket that closes on the fallback with bounded backoff, keeping the fallback state", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);

    await advance(1_600);
    await act(async () => fake.resolveBootstrap());
    expect(latest?.role).toBe("writer");

    const delays: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const opened = fake.channels.length;
      await act(async () => fake.channels[opened - 1].drop());
      // The fallback keeps serving: a dropped retry is not a disconnect.
      expect(latest?.role).toBe("writer");
      let waited = 0;
      while (fake.channels.length === opened) {
        await advance(250);
        waited += 250;
        expect(waited).toBeLessThanOrEqual(30_000);
      }
      delays.push(waited);
    }
    // Backoff grows, then stays at its ceiling.
    expect(delays[1]).toBeGreaterThan(delays[0]);
    expect(delays[5]).toBe(delays[4]);
    // One HTTP fallback load, however many socket retries.
    expect(fake.transport.bootstrap).toHaveBeenCalledTimes(1);

    await act(async () => {
      fake.channels.at(-1)?.deliver(BOOT);
      fake.channels.at(-1)?.deliver(LIVE_SNAPSHOT);
    });
    expect(latest?.currentSessionId).toBe("live-session");
  });
});

function toastTexts() {
  return toasts.calls.map((call) => call.description);
}

/** Renders the hook with its socket open but never booted, so commands use HTTP. */
async function renderOnHttpFallback(postCommand: (...args: unknown[]) => Promise<unknown>) {
  const fake = createFakeTransport(HTTP_BOOTSTRAP);
  fake.transport.postCommand = vi.fn(postCommand) as never;
  await render(fake.transport);
  await advance(1_600);
  await act(async () => fake.resolveBootstrap());
  return fake;
}

// Model setup notices and refusals reach the user whether the command went over the socket or the
// HTTP fallback.
describe("model setup notices and refusals (#386)", () => {
  it("toasts a key save's notice that arrives over the socket", async () => {
    const fake = createFakeTransport(HTTP_BOOTSTRAP);
    await render(fake.transport);
    await act(async () => {
      fake.channels[0].deliver(BOOT);
      fake.channels[0].deliver({
        type: "model.setup.notice",
        actionId: "save-1",
        notice: "Saved the OpenAI key. The open chat keeps its model.",
      });
    });

    expect(toastTexts()).toContain("Saved the OpenAI key. The open chat keeps its model.");
  });

  it("toasts a key save's notice that comes back from the HTTP fallback", async () => {
    const fake = await renderOnHttpFallback(async () => ({
      ...HTTP_BOOTSTRAP,
      notice: "Saved the OpenAI key. The open chat keeps its model.",
    }));

    await act(async () => {
      latest?.send("model.setup.save_api_key", { provider: "openai", apiKey: "sk-test" });
    });

    expect(fake.transport.postCommand).toHaveBeenCalledTimes(1);
    expect(toastTexts()).toContain("Saved the OpenAI key. The open chat keeps its model.");
  });

  it("reports an HTTP-fallback refusal to the pick that sent it, by its action id", async () => {
    const failed: string[] = [];
    const unsubscribe = subscribeSessionActionErrors((actionId: string) => failed.push(actionId));
    try {
      await renderOnHttpFallback(async () => {
        throw new Error("This chat is open in another OpenCandle window or a running tool.");
      });

      await act(async () => {
        latest?.send("model.setup.select_model", {
          provider: "openai",
          modelId: "gpt-5.5",
          actionId: "pick-1",
        });
      });

      expect(failed).toEqual(["pick-1"]);
      expect(toastTexts()).toContain(
        "This chat is open in another OpenCandle window or a running tool.",
      );
    } finally {
      unsubscribe();
    }
  });
});
