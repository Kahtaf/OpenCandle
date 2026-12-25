// @vitest-environment jsdom

// While the terminal owns the open chat, a page's saved-state action must fail
// loudly. A quiet `false` reads as success: the page closes its form and the
// user believes the holding or alert was saved.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type InvokeTool = (toolName: string, args: object) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  coordination: null as { sessionId: string; ownerKind: string } | null,
  invokeTool: vi.fn(),
  setToast: vi.fn(),
  pageInvokeTool: undefined as InvokeTool | undefined,
}));

vi.mock("@tanstack/react-router", async () => {
  const ReactModule = await import("react");
  return {
    useNavigate: () => vi.fn(),
    useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
      select({ location: { pathname: "/portfolios", search: {} } }),
    Link: ({ to, params: _params, children, ...props }) =>
      ReactModule.createElement("a", { href: String(to), ...props }, children),
  };
});

vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", () => ({
  useGuiConnection: () => ({
    role: "writer",
    supportsSessionActions: true,
    currentSessionId: "open-chat",
    currentSessionPersisted: true,
    sessions: [],
    sessionSnapshots: {},
    events: [],
    dashboard: null,
    askUserPrompts: [],
    modelSetup: { requirement: "ready", providers: [], availableModels: [] },
    catalog: null,
    coordination: mocks.coordination,
    setToast: mocks.setToast,
    send: vi.fn(),
    invokeTool: mocks.invokeTool,
    newSession: vi.fn(),
    loadSession: vi.fn(),
    adoptSessionId: vi.fn(),
  }),
}));

// Stands in for any page that saves through the app's invokeTool.
vi.mock("../../../gui/web/src/features/market-state/MarketStatePage.jsx", () => ({
  MarketStatePage: ({ invokeTool }: { invokeTool: InvokeTool }) => {
    mocks.pageInvokeTool = invokeTool;
    return null;
  },
}));

import { AppShell } from "../../../gui/web/src/App.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mocks.invokeTool.mockReset().mockResolvedValue({ ok: true });
  mocks.setToast.mockReset();
  mocks.pageInvokeTool = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Renders the app and saves a holding the way the portfolio page does. */
function saveHolding(coordination: typeof mocks.coordination): Promise<unknown> {
  mocks.coordination = coordination;
  act(() => {
    root.render(React.createElement(TooltipProvider, null, React.createElement(AppShell)));
  });
  if (!mocks.pageInvokeTool) throw new Error("market page not rendered");
  return Promise.resolve(mocks.pageInvokeTool("manage_portfolio", { action: "add" }));
}

describe("saved-state actions and a terminal-owned chat", () => {
  it("rejects the action and runs nothing when the terminal owns the open chat", async () => {
    await expect(saveHolding({ sessionId: "open-chat", ownerKind: "tui" })).rejects.toThrow(
      "OpenCandle is reconnecting to this session.",
    );
    expect(mocks.invokeTool).not.toHaveBeenCalled();
    expect(mocks.setToast).toHaveBeenCalledWith("OpenCandle is reconnecting to this session.");
  });

  it("runs the action when the terminal owns a different chat", async () => {
    await expect(saveHolding({ sessionId: "other-chat", ownerKind: "tui" })).resolves.toEqual({
      ok: true,
    });
    expect(mocks.invokeTool).toHaveBeenCalledTimes(1);
  });
});
