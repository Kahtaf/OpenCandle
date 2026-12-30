// @vitest-environment jsdom

// While the terminal owns the open chat, a page's saved-state action must fail
// loudly. A quiet `false` reads as success: the page closes its form and the
// user believes the holding or alert was saved.

import React, { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type InvokeTool = (toolName: string, args: object) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  coordination: null as { sessionId: string; ownerKind: string } | null,
  invokeTool: vi.fn(),
  setToast: vi.fn(),
  pageInvokeTool: undefined as InvokeTool | undefined,
}));

vi.mock(
  "@tanstack/react-router",
  async () => (await import("../../support/app-shell.js")).routerModule,
);

vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", async () => {
  const { idleConnection } = await import("../../support/app-shell.js");
  return {
    useGuiConnection: () =>
      idleConnection({
        currentSessionId: "open-chat",
        currentSessionPersisted: true,
        coordination: mocks.coordination,
        setToast: mocks.setToast,
        invokeTool: mocks.invokeTool,
      }),
  };
});

// Stands in for any page that saves through the app's invokeTool.
vi.mock("../../../gui/web/src/features/market-state/MarketStatePage.jsx", () => ({
  MarketStatePage: ({ invokeTool }: { invokeTool: InvokeTool }) => {
    mocks.pageInvokeTool = invokeTool;
    return null;
  },
}));

import { AppShell } from "../../../gui/web/src/App.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { router } from "../../support/app-shell.js";
import { root, usePageRoot } from "../../support/dom.js";

beforeEach(() => {
  router.location = { pathname: "/portfolios", search: {} };
  mocks.invokeTool.mockReset().mockResolvedValue({ ok: true });
  mocks.setToast.mockReset();
  mocks.pageInvokeTool = undefined;
});

usePageRoot();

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
