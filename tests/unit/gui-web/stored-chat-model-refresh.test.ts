// @vitest-environment jsdom

// Issue #386: another GUI server process can change a stored chat's model.
// This window re-reads the open chat's model when it comes to the foreground
// and when its model picker opens, unless its own pick, send or reply is in
// flight. No watcher, channel or timer is involved.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { ChatPanel } from "../../../gui/web/src/features/chat/ChatPanel.jsx";
import { ModelSelector } from "../../../gui/web/src/features/chat/model-selector.jsx";
import { ToolDrawerProvider } from "../../../gui/web/src/features/chat/tool-drawer-context.jsx";
import { useGuiConnection } from "../../../gui/web/src/hooks/useGuiConnection.jsx";
import { RuntimeTransportContext } from "../../../gui/web/src/runtime/runtime-transport-context.js";

const toasts = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("../../../gui/web/src/components/ui/use-toast.jsx", () => ({
  toast: (payload: unknown) => toasts.calls.push(payload),
}));

type Connection = ReturnType<typeof useGuiConnection>;

let latest: Connection | undefined;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = vi.fn();
  latest = undefined;
  toasts.calls = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  document.body.replaceChildren();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
});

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

const STORED_ENTRIES = [{ id: "entry-1" }];

const STORED_SNAPSHOT = {
  type: "session.snapshot",
  sessionId: "stored",
  entries: STORED_ENTRIES,
  events: [],
  sessionModel: { currentModel: "journey/model-b", availableThinkingLevels: [] },
};

function storedBootstrap(sessionModel: Record<string, unknown>, extra = {}) {
  return {
    role: "writer",
    sessionId: "stored",
    supportsSessionActions: true,
    coordination: { sessionId: "stored", writable: true },
    catalog: { tools: [], workflows: [], providers: [] },
    modelSetup: { requirement: "ready", providers: [], availableModels: [] },
    sessions: [],
    snapshot: {
      sessionId: "stored",
      entries: [{ id: "entry-1" }, { id: "entry-from-disk" }],
      events: [],
      sessionModel,
      ...extra,
    },
  };
}

function createTransport(loadSession: () => Promise<unknown>) {
  const channels: Array<{ deliver: (message: Record<string, unknown>) => void }> = [];
  const transport = {
    kind: "loopback",
    bootstrap: vi.fn(() => new Promise(() => {})),
    postCommand: vi.fn(),
    loadSession: vi.fn(loadSession),
    openEventChannel: vi.fn(({ onMessage }: { onMessage: (raw: string) => void }) => {
      const channel = {
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        deliver: (message: Record<string, unknown>) => onMessage(JSON.stringify(message)),
      };
      channels.push(channel);
      return channel;
    }),
  };
  return { transport, channels };
}

function Probe() {
  latest = useGuiConnection();
  return null;
}

async function renderConnection(loadSession: () => Promise<unknown>) {
  const fake = createTransport(loadSession);
  await act(async () =>
    root?.render(
      React.createElement(
        RuntimeTransportContext.Provider,
        { value: fake.transport as never },
        React.createElement(Probe),
      ),
    ),
  );
  await act(async () => {
    fake.channels[0].deliver(BOOT);
    fake.channels[0].deliver(STORED_SNAPSHOT);
  });
  return fake;
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
}

describe("foreground signal", () => {
  it("counts a focus or a return to visible, not a hide, while the socket stays open", async () => {
    const fake = await renderConnection(async () => storedBootstrap({}));
    const before = latest?.foregroundSignal ?? 0;

    setVisibility("visible");
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(latest?.foregroundSignal).toBe(before + 1);

    setVisibility("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(latest?.foregroundSignal).toBe(before + 1);

    setVisibility("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(latest?.foregroundSignal).toBe(before + 2);
    // The open socket is kept: the signal does not reconnect it.
    expect(fake.transport.openEventChannel).toHaveBeenCalledTimes(1);
  });
});

describe("refreshSessionModel", () => {
  it("takes the stored chat's model from disk and leaves its transcript as shown", async () => {
    const fake = await renderConnection(async () =>
      storedBootstrap({ currentModel: "journey/model-c", availableThinkingLevels: [] }),
    );
    const entriesBefore = latest?.sessionSnapshots.stored?.entries;

    await act(async () => latest?.refreshSessionModel("stored"));

    expect(fake.transport.loadSession).toHaveBeenCalledWith("stored");
    const snapshot = latest?.sessionSnapshots.stored;
    expect(snapshot?.sessionModel?.currentModel).toBe("journey/model-c");
    // Same entries array: nothing in the transcript re-renders or scrolls.
    expect(snapshot?.entries).toBe(entriesBefore);
    expect(snapshot?.entries.map((entry: { id: string }) => entry.id)).toEqual(["entry-1"]);
  });

  it("keeps what is shown, without a toast, when the read fails", async () => {
    await renderConnection(async () => {
      throw new Error("ECONNRESET");
    });
    const before = latest?.sessionSnapshots.stored;

    await act(async () => latest?.refreshSessionModel("stored"));

    expect(latest?.sessionSnapshots.stored).toBe(before);
    expect(toasts.calls).toEqual([]);
  });

  it("keeps the shown model when the server cannot read the chat's model", async () => {
    await renderConnection(async () => ({
      ...storedBootstrap({}),
      snapshot: { sessionId: "stored", entries: [], events: [], sessionModelUnavailable: true },
    }));

    await act(async () => latest?.refreshSessionModel("stored"));

    expect(latest?.sessionSnapshots.stored?.sessionModel?.currentModel).toBe("journey/model-b");
  });

  it("drops a read that a newer pushed snapshot overtook", async () => {
    let finish: (value: unknown) => void = () => {};
    const fake = await renderConnection(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );

    let refreshed: Promise<unknown> | undefined;
    act(() => {
      refreshed = latest?.refreshSessionModel("stored");
    });
    await act(async () =>
      fake.channels[0].deliver({
        ...STORED_SNAPSHOT,
        sessionModel: { currentModel: "journey/model-d", availableThinkingLevels: [] },
      }),
    );
    await act(async () => {
      finish(storedBootstrap({ currentModel: "journey/model-c", availableThinkingLevels: [] }));
      await refreshed;
    });

    expect(latest?.sessionSnapshots.stored?.sessionModel?.currentModel).toBe("journey/model-d");
  });
});

const TWO_MODELS = {
  requirement: "ready",
  providers: [],
  currentModel: "openai/gpt-5-mini",
  availableModels: [
    { provider: "openai", id: "gpt-5-mini", label: "openai/gpt-5-mini" },
    { provider: "openai", id: "gpt-5.5", label: "openai/gpt-5.5" },
  ],
};

function renderSelector(props: Record<string, unknown>) {
  act(() => {
    root?.render(
      React.createElement(ModelSelector, {
        modelSetup: TWO_MODELS,
        sessionId: "chat-a",
        send: vi.fn(() => true),
        ...props,
      }),
    );
  });
}

function chip() {
  return document.body.querySelector("button") as HTMLButtonElement;
}

function click(element: Element | null | undefined) {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function pickGpt55() {
  click(chip());
  const item = [...document.body.querySelectorAll('[role="menuitemradio"]')].find((button) =>
    button.textContent?.includes("gpt-5.5"),
  );
  click(item);
}

describe("model picker refresh", () => {
  it("re-reads the chat's model when the picker opens", () => {
    const onRefresh = vi.fn();
    renderSelector({ onRefresh });

    click(chip());

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("re-reads the chat's model when the window comes to the foreground, not on mount", () => {
    const onRefresh = vi.fn();
    renderSelector({ onRefresh, foregroundSignal: 3 });
    expect(onRefresh).not.toHaveBeenCalled();

    renderSelector({ onRefresh, foregroundSignal: 4 });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("does not re-read while this window's send or reply is in flight", () => {
    const onRefresh = vi.fn();
    renderSelector({ onRefresh, refreshBlocked: true, foregroundSignal: 1 });

    renderSelector({ onRefresh, refreshBlocked: true, foregroundSignal: 2 });
    click(chip());

    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("does not re-read while this window's pick is pending", () => {
    const onRefresh = vi.fn();
    renderSelector({ onRefresh, foregroundSignal: 1 });
    pickGpt55();
    onRefresh.mockClear();

    renderSelector({ onRefresh, foregroundSignal: 2 });
    click(chip());

    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe("chat panel refresh wiring", () => {
  function renderPanel(props: Record<string, unknown>) {
    act(() => {
      root?.render(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(
            ToolDrawerProvider,
            null,
            React.createElement(ChatPanel, {
              // One transcript row keeps the composer in the same place, so a
              // run state change does not remount the picker.
              events: [
                {
                  type: "custom.message",
                  sessionId: "chat-a",
                  messageId: "cm1",
                  customType: "opencandle-model-run-failed",
                  content: [{ type: "text", text: "Earlier reply failed." }],
                  details: { source: "gui", reason: "model_auth", prompt: "quote NVDA" },
                  seq: 1,
                },
              ],
              liveEvents: [],
              askUserPrompts: [],
              modelSetup: TWO_MODELS,
              role: "writer",
              runState: "ready",
              catalog: { tools: [], workflows: [], providers: [] },
              send: vi.fn(),
              startChatRun: vi.fn(),
              setToast: vi.fn(),
              onOpenCommandPalette: vi.fn(),
              sessionId: "chat-a",
              draft: "half-typed question",
              setDraft: vi.fn(),
              ...props,
            }),
          ),
        ),
      );
    });
  }

  it("refreshes the open chat on foreground, and not while its reply streams", () => {
    const refreshSessionModel = vi.fn();
    renderPanel({ refreshSessionModel, foregroundSignal: 1, runState: "streaming" });
    renderPanel({ refreshSessionModel, foregroundSignal: 2, runState: "streaming" });
    expect(refreshSessionModel).not.toHaveBeenCalled();

    renderPanel({ refreshSessionModel, foregroundSignal: 3 });
    expect(refreshSessionModel).toHaveBeenCalledWith("chat-a");
    // The model update keeps the composer's text.
    renderPanel({
      refreshSessionModel,
      foregroundSignal: 3,
      modelSetup: { ...TWO_MODELS, currentModel: "openai/gpt-5.5" },
    });
    expect((document.getElementById("chat-composer") as HTMLTextAreaElement).value).toBe(
      "half-typed question",
    );
  });
});
