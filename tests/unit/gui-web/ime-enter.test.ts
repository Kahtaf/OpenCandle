// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatComposer } from "../../../gui/web/src/components/chat/chat-composer.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { SymbolChips } from "../../../gui/web/src/features/catalog/form-primitives.jsx";
import { SymbolSearchInput } from "../../../gui/web/src/features/market-state/MarketStatePage.jsx";
import { RuntimeTransportContext } from "../../../gui/web/src/runtime/runtime-transport-context.js";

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

function render(element: React.ReactElement, transportKind = "loopback") {
  act(() =>
    root.render(
      React.createElement(
        RuntimeTransportContext.Provider,
        { value: { kind: transportKind } as never },
        React.createElement(TooltipProvider, null, element),
      ),
    ),
  );
}

function pressEnter(element: Element | null, init: KeyboardEventInit = {}) {
  if (!element) throw new Error("element not found");
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

// Chrome and Firefox flag the confirming Enter with isComposing. Safari ends
// the composition first and reports only the legacy key code 229.
const IME_ENTERS: Array<[string, KeyboardEventInit]> = [
  ["isComposing", { isComposing: true }],
  ["key code 229", { keyCode: 229 }],
];

describe("Enter that confirms an IME composition", () => {
  it.each(IME_ENTERS)("does not send the chat draft (%s)", (_signal, init) => {
    const onSubmit = vi.fn();
    render(
      React.createElement(ChatComposer, {
        draft: "トヨタの株",
        setDraft: vi.fn(),
        disabled: false,
        setupBlocked: false,
        placeholder: "Ask anything",
        canSend: true,
        onSubmit,
        onOpenCatalog: vi.fn(),
        modelSetup: { requirement: "ready" },
        send: vi.fn(),
        setToast: vi.fn(),
      }),
    );
    const textarea = container.querySelector("textarea");

    expect(pressEnter(textarea, init).defaultPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();

    pressEnter(textarea);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(IME_ENTERS)("does not add a ticker chip (%s)", (_signal, init) => {
    const onChange = vi.fn();
    render(React.createElement(SymbolChips, { value: [], onChange }));
    const input = container.querySelector("input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, "aapl");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    pressEnter(input, init);
    expect(onChange).not.toHaveBeenCalled();

    pressEnter(input);
    expect(onChange).toHaveBeenCalledWith(["AAPL"]);
  });

  it.each(IME_ENTERS)("does not pick a ticker in the market search (%s)", (_signal, init) => {
    const onSelectedChange = vi.fn();
    render(
      React.createElement(SymbolSearchInput, {
        query: "aapl",
        selected: "",
        disabled: false,
        onQueryChange: vi.fn(),
        onSelectedChange,
        navigate: vi.fn(),
      } as never),
      "hosted",
    );
    const input = container.querySelector("input");

    pressEnter(input, init);
    expect(onSelectedChange).not.toHaveBeenCalled();

    pressEnter(input);
    expect(onSelectedChange).toHaveBeenCalledWith("AAPL");
  });
});
