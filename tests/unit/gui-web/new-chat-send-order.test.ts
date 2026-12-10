// @vitest-environment jsdom

// Issue #386 (send ordering): a message sent right after New chat goes to the
// new chat, never to the chat that was open when New chat was clicked.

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
  currentSessionId: "",
  realChatRun: false,
}));

// A chat is open; New chat asks the server for a new session and only then
// routes to it.
vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", () => ({
  useGuiConnection: () => ({
    role: "writer",
    supportsSessionActions: true,
    currentSessionId: guiMocks.currentSessionId,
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

// The real hook sends the run request through fetch; the stub isolates
// startRoutedChatRun from it.
vi.mock("../../../gui/web/src/hooks/useChatRun.jsx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../gui/web/src/hooks/useChatRun.jsx")>();
  return {
    ...actual,
    useChatRun: (options: Parameters<typeof actual.useChatRun>[0]) =>
      guiMocks.realChatRun
        ? actual.useChatRun(options)
        : {
            runState: "ready",
            localRunState: "ready",
            runStates: {},
            lastPrompt: "",
            startChatRun: guiMocks.startChatRun,
            stopRun: vi.fn(),
          },
  };
});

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
  Element.prototype.scrollTo = vi.fn();
  localStorage.clear();
  routerMocks.navigate.mockReset();
  routerMocks.location = { pathname: "/", search: {} };
  guiMocks.newSession.mockReset();
  guiMocks.startChatRun.mockReset();
  guiMocks.startChatRun.mockResolvedValue(undefined);
  guiMocks.currentSessionId = "";
  guiMocks.realChatRun = false;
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

async function pasteImage(name: string) {
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { items: [], files: [new File(["png"], name, { type: "image/png" })] },
  });
  await act(async () => {
    composer().dispatchEvent(paste);
  });
  await vi.waitFor(() => expect(document.body.textContent).toContain(name));
}

async function send() {
  const button = document.querySelector('button[aria-label="Send message"]');
  if (!button) throw new Error("send button not rendered");
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function clickNewChat() {
  const button = document.querySelector('button[aria-label="New chat"]');
  if (!button) throw new Error("New chat button not rendered");
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("a send right after New chat", () => {
  beforeEach(() => {
    routerMocks.location = { pathname: "/sessions/old-chat", search: {} };
    guiMocks.currentSessionId = "old-chat";
  });

  it("goes to the new chat once it exists, not the chat that was open", async () => {
    const creation = deferred<string>();
    guiMocks.newSession.mockReturnValue(creation.promise);
    renderApp();

    await clickNewChat();
    type("What is NVDA trading at?");
    await send();
    expect(guiMocks.startChatRun).not.toHaveBeenCalled();

    await act(async () => creation.resolve("new-chat"));

    await vi.waitFor(() => expect(guiMocks.startChatRun).toHaveBeenCalledTimes(1));
    expect(guiMocks.startChatRun).toHaveBeenCalledWith(
      "What is NVDA trading at?",
      expect.objectContaining({ sessionId: "new-chat" }),
    );
    expect(routerMocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { sessionId: "new-chat" } }),
    );
  });

  it("keeps the text when the new chat could not be created", async () => {
    // useGuiConnection.newSession shows the error toast and resolves "".
    guiMocks.newSession.mockResolvedValue("");
    const creation = deferred<string>();
    guiMocks.newSession.mockReturnValue(creation.promise);
    renderApp();

    await clickNewChat();
    type("What is NVDA trading at?");
    await send();
    await act(async () => creation.resolve(""));

    expect(guiMocks.startChatRun).not.toHaveBeenCalled();
    expect(composer().value).toBe("What is NVDA trading at?");
  });
});
