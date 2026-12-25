// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FieldRenderer } from "../../../gui/web/src/features/catalog/field-renderer.jsx";
import { schemaForWorkflow } from "../../../gui/web/src/features/catalog/workflow-schemas.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let current: unknown;

function renderField(workflow: string, name: string, initial: unknown) {
  const field = schemaForWorkflow(workflow).fields.find(
    (candidate: { name: string }) => candidate.name === name,
  );
  function Harness() {
    const [value, setValue] = React.useState(initial);
    current = value;
    return React.createElement(FieldRenderer, {
      field,
      value,
      onChange: (_name: string, next: unknown) => setValue(next),
    });
  }
  act(() => root.render(React.createElement(Harness)));
  return field as { label: string; helper?: string };
}

// Appends to whatever the control currently shows, as a keyboard does.
function typeCharacters(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  for (const character of text) {
    act(() => {
      setter?.call(input, input.value + character);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
}

function clickText(text: string) {
  const target = [...container.querySelectorAll("span")].find(
    (element) => element.textContent?.replace(/ \*$/, "") === text,
  );
  expect(target).toBeTruthy();
  act(() => target?.click());
}

function clickButton(text: string) {
  const target = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === text,
  );
  expect(target).toBeTruthy();
  act(() => target?.click());
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("number field with presets", () => {
  it.each(["50", "80", "85", "120", "37"])("keeps a typed %s whose prefix is a preset", (text) => {
    renderField("portfolio_builder", "positionCount", undefined);
    const input = container.querySelector("input") as HTMLInputElement;

    typeCharacters(input, text);

    expect(input.value).toBe(text);
    expect(current).toBe(Number(text));
  });

  it("clears the custom number when a preset is chosen", () => {
    renderField("portfolio_builder", "positionCount", undefined);
    const input = container.querySelector("input") as HTMLInputElement;
    typeCharacters(input, "5");

    clickButton("5");

    expect(current).toBe(5);
    expect(input.value).toBe("");
  });
});

describe("fields made of buttons", () => {
  it.each([
    ["compare_assets", "symbols", ["NVDA", "AMD"]],
    ["portfolio_builder", "positionCount", 8],
    ["portfolio_builder", "excludeSectors", undefined],
    ["compare_assets", "metrics", undefined],
  ])("leaves %s %s unchanged when its label or hint is clicked", (workflow, name, initial) => {
    const field = renderField(workflow, name, initial);

    clickText(field.label);
    if (field.helper) clickText(field.helper);

    expect(current).toEqual(initial);
  });

  it("still names the custom number input and the option group", () => {
    renderField("portfolio_builder", "positionCount", 8);
    expect(container.querySelector("input")?.getAttribute("aria-label")).toBe("Positions");

    renderField("compare_assets", "metrics", undefined);
    expect(container.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Focus on");
  });
});
