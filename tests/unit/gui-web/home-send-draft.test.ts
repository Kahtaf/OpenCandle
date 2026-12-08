// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routerMocks = vi.hoisted(() => ({
  location: { pathname: "/", search: {} as Record<string, unknown> },
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", async () => {
  const ReactModule = await import("react");
  return {
    useNavigate: () => routerMocks.navigate,
    useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
      select({ location: routerMocks.location }),
    Link: ({ to, params, children, ...props }) =>
      ReactModule.createElement(
        "a",
        { href: String(to).replace("$section", String(params?.section ?? "")), ...props },
        children,
      ),
  };
});

const guiMocks = vi.hoisted(() => ({
  newSession: vi.fn<() => Promise<string>>(),
  startChatRun: vi.fn(),
}));

// Home with no current session yet: every send first asks the server for a
// fresh session, so the composer depends on that request succeeding.
vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", () => ({
  useGuiConnection: () => ({
    role: "writer",
    supportsSessionActions: true,
    currentSessionId: "",
    currentSessionPersisted: false,
    sessions: [],
    sessionSnapshots: {},
    events: [],
    dashboard: null,
    askUserPrompts: [],
    modelSetup: { requirement: "ready", providers: [], availableModels: [] },
    catalog: null,
    coordination: null,
    setToast: vi.fn(),
    send: vi.fn(),
    invokeTool: vi.fn(),
    newSession: guiMocks.newSession,
    loadSession: vi.fn(),
    adoptSessionId: vi.fn(),
  }),
}));

vi.mock("../../../gui/web/src/hooks/useChatRun.jsx", () => ({
  useChatRun: () => ({
    runState: "ready",
    localRunState: "ready",
    runStates: {},
    lastPrompt: "",
    startChatRun: guiMocks.startChatRun,
    stopRun: vi.fn(),
  }),
}));

import { AppShell } from "../../../gui/web/src/App.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({}), { headers: { "content-type": "application/json" } }),
      ),
  );
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  routerMocks.navigate.mockReset();
  routerMocks.location = { pathname: "/", search: {} };
  guiMocks.newSession.mockReset();
  guiMocks.startChatRun.mockReset();
  guiMocks.startChatRun.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderApp() {
  act(() => {
    root.render(React.createElement(TooltipProvider, null, React.createElement(AppShell)));
  });
}

function composer(): HTMLTextAreaElement {
  const element = document.getElementById("chat-composer");
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("composer not rendered");
  return element;
}

function type(text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(composer(), text);
    composer().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function send() {
  const button = document.querySelector('button[aria-label="Send message"]');
  if (!button) throw new Error("send button not rendered");
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("home send keeps the typed prompt when no run starts", () => {
  it("restores the draft when the fresh session cannot be created", async () => {
    // useGuiConnection.newSession shows the error toast and resolves "".
    guiMocks.newSession.mockResolvedValue("");
    renderApp();

    type("compare AAPL and MSFT");
    await send();

    expect(guiMocks.newSession).toHaveBeenCalledTimes(1);
    expect(guiMocks.startChatRun).not.toHaveBeenCalled();
    expect(composer().value).toBe("compare AAPL and MSFT");
  });

  it("keeps a pasted image attached when the fresh session cannot be created", async () => {
    guiMocks.newSession.mockResolvedValue("");
    renderApp();

    type("what does this chart show?");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { items: [], files: [new File(["png"], "chart.png", { type: "image/png" })] },
    });
    await act(async () => {
      composer().dispatchEvent(paste);
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain("chart.png"));

    await send();

    expect(guiMocks.startChatRun).not.toHaveBeenCalled();
    expect(composer().value).toBe("what does this chart show?");
    expect(document.body.textContent).toContain("chart.png");
  });

  it("keeps a second prompt sent while the first send's session is still being created", async () => {
    let resolveSession: (sessionId: string) => void = () => {};
    guiMocks.newSession.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveSession = resolve;
      }),
    );
    renderApp();

    type("quote NVDA");
    await send();
    expect(composer().value).toBe("");

    type("and AMD");
    await send();
    expect(composer().value).toBe("and AMD");

    await act(async () => {
      resolveSession("fresh-session");
    });
    expect(guiMocks.startChatRun).toHaveBeenCalledTimes(1);
    expect(guiMocks.startChatRun.mock.calls[0]?.[0]).toBe("quote NVDA");
    expect(guiMocks.startChatRun.mock.calls[0]?.[1]).toMatchObject({
      sessionId: "fresh-session",
    });
    expect(composer().value).toBe("and AMD");
  });

  it("clears the draft once the run starts", async () => {
    guiMocks.newSession.mockResolvedValue("fresh-session");
    renderApp();

    type("quote NVDA");
    await send();

    expect(guiMocks.startChatRun).toHaveBeenCalledTimes(1);
    expect(composer().value).toBe("");
  });
});
