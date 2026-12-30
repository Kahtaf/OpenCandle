// @vitest-environment jsdom

import React, { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { MobileToolDrawerContent } from "../../../gui/web/src/features/chat/tool-drawer.jsx";
import { container, root, usePageRoot } from "../../support/dom.js";

usePageRoot();

describe("tool drawer Escape", () => {
  it("closes on Escape unless another control already handled it", () => {
    const onClose = vi.fn();
    act(() =>
      root.render(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(MobileToolDrawerContent, {
            run: { status: "completed", steps: [] },
            onClose,
            Surface: "section",
            Title: "span",
          }),
        ),
      ),
    );
    const suggestions = document.createElement("textarea");
    suggestions.addEventListener("keydown", (event) => event.preventDefault());
    container.append(suggestions);
    const pressEscape = () =>
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

    act(() => {
      suggestions.dispatchEvent(pressEscape());
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      document.body.dispatchEvent(pressEscape());
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
