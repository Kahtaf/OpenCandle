// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceGrid } from "../../../gui/web/src/components/ui/source-grid.jsx";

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
