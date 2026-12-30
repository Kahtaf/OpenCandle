// @vitest-environment jsdom

import React, { act } from "react";
import { describe, expect, it } from "vitest";
import { SourceGrid } from "../../../gui/web/src/components/ui/source-grid.jsx";
import { container, root, usePageRoot } from "../../support/dom.js";

usePageRoot();

const sources = Array.from({ length: 6 }, (_, index) => ({
  url: `https://example.com/${index + 1}`,
  title: `Source ${index + 1}`,
}));

function shownLinks() {
  return [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
}

function clickToggle() {
  act(() => {
    container
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("SourceGrid", () => {
  it("shows every source from the overflow button, and folds them again", () => {
    act(() => root.render(React.createElement(SourceGrid, { sources, max: 3 })));
    expect(shownLinks()).toHaveLength(3);
    expect(container.querySelector("button")?.textContent).toBe("+3 sources");

    clickToggle();
    expect(shownLinks()).toEqual(sources.map((source) => source.url));
    expect(container.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");

    clickToggle();
    expect(shownLinks()).toHaveLength(3);
  });
});
