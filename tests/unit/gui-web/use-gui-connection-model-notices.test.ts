// @vitest-environment jsdom

// Issue #386: model setup notices and refusals reach the user whether the
// command went over the socket or the HTTP fallback.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGuiConnection } from "../../../gui/web/src/hooks/useGuiConnection.jsx";
import { subscribeSessionActionErrors } from "../../../gui/web/src/lib/session-action-errors.js";
import { RuntimeTransportContext } from "../../../gui/web/src/runtime/runtime-transport-context.js";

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
let root: Root | undefined;
let container: HTMLDivElement | undefined;

function Probe() {
  latest = useGuiConnection();
  return null;
}

async function render(transport: unknown) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root?.render(
      React.createElement(
        RuntimeTransportContext.Provider,
        { value: transport as never },
        React.createElement(Probe),
      ),
    ),
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  latest = undefined;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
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

beforeEach(() => {
  toasts.calls = [];
});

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
