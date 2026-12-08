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
  currentSessionId: "",
  realChatRun: false,
}));

// Home with no current session yet: every send first asks the server for a
// fresh session, so the composer depends on that request succeeding.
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

describe("send keeps the typed prompt when the server never accepts the run", () => {
  const NOT_SENT_NOTE = "Not sent. Wait for the reply to finish, or stop it, then send.";
  const runRequests: string[] = [];

  // Every request answers {} except the run request, which `answerRun` decides.
  function serveRuns(answerRun: () => Promise<Response>) {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (/\/api\/sessions\/[^/]+\/runs$/.test(url)) {
          runRequests.push(url);
          return answerRun();
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { headers: { "content-type": "application/json" } }),
        );
      }),
    );
  }

  // Like useGuiConnection.newSession: the created session becomes current.
  function createSessionSucceeds() {
    guiMocks.newSession.mockImplementation(async () => {
      guiMocks.currentSessionId = "fresh-session";
      return "fresh-session";
    });
  }

  function sse(events: object[]): Response {
    const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }

  beforeEach(() => {
    guiMocks.realChatRun = true;
    runRequests.length = 0;
  });

  it("restores the draft when the run request fails on the network after the session was created", async () => {
    createSessionSucceeds();
    serveRuns(() => Promise.reject(new TypeError("Failed to fetch")));
    renderApp();

    type("compare AAPL and MSFT");
    await send();

    expect(runRequests).toEqual(["/api/sessions/fresh-session/runs"]);
    await vi.waitFor(() => expect(composer().value).toBe("compare AAPL and MSFT"));
  });

  it("restores the draft when the server rejects the run request", async () => {
    createSessionSucceeds();
    serveRuns(async () =>
      Response.json({ error: "Session is busy" }, { status: 409, statusText: "Conflict" }),
    );
    renderApp();

    type("compare AAPL and MSFT");
    await send();

    expect(runRequests).toHaveLength(1);
    await vi.waitFor(() => expect(composer().value).toBe("compare AAPL and MSFT"));
  });

  it("keeps a pasted image attached when the run request fails", async () => {
    createSessionSucceeds();
    serveRuns(() => Promise.reject(new TypeError("Failed to fetch")));
    renderApp();

    type("what does this chart show?");
    await pasteImage("chart.png");
    await send();

    expect(runRequests).toHaveLength(1);
    await vi.waitFor(() => expect(composer().value).toBe("what does this chart show?"));
    expect(document.body.textContent).toContain("chart.png");
  });

  it("does not move a failed send's image into a session the user opened meanwhile", async () => {
    createSessionSucceeds();
    let failRun: (error: Error) => void = () => {};
    serveRuns(
      () =>
        new Promise<Response>((_resolve, reject) => {
          failRun = reject;
        }),
    );
    renderApp();

    type("what does this chart show?");
    await pasteImage("chart.png");
    await send();
    await vi.waitFor(() => expect(runRequests).toHaveLength(1));

    // While the run request is pending, the user opens another chat.
    guiMocks.currentSessionId = "other-session";
    routerMocks.location = { pathname: "/sessions/other-session", search: {} };
    renderApp();
    await act(async () => {
      failRun(new TypeError("Failed to fetch"));
    });

    await vi.waitFor(() => expect(composer().value).toBe("what does this chart show?"));
    expect(document.body.textContent).not.toContain("chart.png");
  });

  it("restores the draft when a send in the open session on a session page fails", async () => {
    guiMocks.currentSessionId = "open-session";
    routerMocks.location = { pathname: "/sessions/open-session", search: {} };
    serveRuns(() => Promise.reject(new TypeError("Failed to fetch")));
    renderApp();

    type("quote NVDA");
    await send();

    expect(runRequests).toEqual(["/api/sessions/open-session/runs"]);
    await vi.waitFor(() => expect(composer().value).toBe("quote NVDA"));
  });

  it("keeps a follow-up sent while the reply is still streaming and says it was not sent", async () => {
    guiMocks.currentSessionId = "open-session";
    routerMocks.location = { pathname: "/sessions/open-session", search: {} };
    // The first run is accepted and its stream stays open until the test ends it.
    let finishRun = () => {};
    serveRuns(async () => {
      const encode = (event: object) =>
        new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encode({ type: "run.started", sessionId: "open-session" }));
          finishRun = () => {
            controller.enqueue(encode({ type: "run.completed", sessionId: "open-session" }));
            controller.close();
          };
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });
    renderApp();

    type("quote NVDA");
    await send();
    await vi.waitFor(() => expect(runRequests).toHaveLength(1));
    expect(document.body.textContent).not.toContain(NOT_SENT_NOTE);

    type("and AMD");
    await act(async () => {
      composer().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(runRequests).toHaveLength(1);
    expect(composer().value).toBe("and AMD");
    const statuses = [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent);
    expect(statuses).toContain(NOT_SENT_NOTE);

    // Once the reply finishes, the note goes away and the follow-up sends.
    await act(async () => {
      finishRun();
    });
    await vi.waitFor(() => expect(document.body.textContent).not.toContain(NOT_SENT_NOTE));
    await send();
    expect(runRequests).toHaveLength(2);
  });

  it("restores the draft when a home send in the empty current session fails", async () => {
    guiMocks.currentSessionId = "open-session";
    serveRuns(() => Promise.reject(new TypeError("Failed to fetch")));
    renderApp();

    type("quote NVDA");
    await send();

    expect(guiMocks.newSession).not.toHaveBeenCalled();
    expect(runRequests).toEqual(["/api/sessions/open-session/runs"]);
    await vi.waitFor(() => expect(composer().value).toBe("quote NVDA"));
  });

  it("does not restore the draft when the stream fails after the server accepted the run", async () => {
    createSessionSucceeds();
    // The stream opens, so the prompt is already in the transcript, then
    // drops before a terminal event.
    serveRuns(async () => sse([{ type: "run.started", sessionId: "fresh-session" }]));
    renderApp();

    type("compare AAPL and MSFT");
    await send();

    await vi.waitFor(() => expect(runRequests).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(composer().value).toBe("");
  });

  it("does not restore the draft when the stream reports a run failure", async () => {
    createSessionSucceeds();
    serveRuns(async () =>
      sse([
        { type: "run.started", sessionId: "fresh-session" },
        { type: "run.failed", sessionId: "fresh-session", error: { message: "model error" } },
      ]),
    );
    renderApp();

    type("compare AAPL and MSFT");
    await send();

    await vi.waitFor(() => expect(runRequests).toHaveLength(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(composer().value).toBe("");
  });
});
