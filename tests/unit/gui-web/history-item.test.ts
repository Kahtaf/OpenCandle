// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryItem } from "../../../gui/web/src/components/chat/history-item.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const session = { id: "s1", name: "First chat" };

function render() {
  const onOpen = vi.fn();
  act(() =>
    root.render(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(HistoryItem, {
          session,
          active: false,
          onOpen,
          onRename: vi.fn(),
          onDelete: vi.fn(),
        }),
      ),
    ),
  );
  return onOpen;
}

function chatRow() {
  return container.querySelector<HTMLElement>("[data-long-press-menu]");
}

function fire(element: Element | null | undefined, event: Event) {
  if (!element) throw new Error("element not found");
  act(() => {
    element.dispatchEvent(event);
  });
}

function click(element: Element | null | undefined) {
  fire(element, new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function menuItem(label: string) {
  return [...container.querySelectorAll('[role="menuitem"]')].find((item) =>
    item.textContent?.includes(label),
  );
}

describe("HistoryItem context menu", () => {
  it("opens the chat on the first click after a cancelled delete", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const onOpen = render();

    fire(chatRow(), new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(menuItem("Delete chat"));
    click(chatRow());

    expect(onOpen).toHaveBeenCalledWith(session);
  });

  it("opens the chat on the first click after a rename", () => {
    const onOpen = render();

    fire(chatRow(), new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(menuItem("Rename"));
    fire(
      container.querySelector("form"),
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    );
    click(chatRow());

    expect(onOpen).toHaveBeenCalledWith(session);
  });

  it("still ignores the click that ends the press which opened the menu", () => {
    const onOpen = render();

    fire(chatRow(), new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click(chatRow());

    expect(onOpen).not.toHaveBeenCalled();
  });
});
