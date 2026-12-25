// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoldingForm } from "../../../gui/web/src/features/market-state/MarketStatePage.jsx";
import { RuntimeTransportProvider } from "../../../gui/web/src/runtime/runtime-transport-provider.jsx";

const QUOTES: Record<string, unknown> = {
  AAPL: { status: "ok", price: 200, currency: "USD" },
  "SHOP.TO": { status: "ok", price: 154.2, currency: "CAD" },
  "DEAD.TO": { status: "unavailable", reason: "No quote" },
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function searchInput() {
  return container.querySelector('[role="combobox"]') as HTMLInputElement;
}

function costInput() {
  return container.querySelectorAll<HTMLInputElement>('input[type="number"]')[1];
}

function currency() {
  return (container.querySelector("select") as HTMLSelectElement).value;
}

// Enter on an exact symbol selects it in the hosted runtime without a search.
async function selectSymbol(symbol: string) {
  await act(async () => setValue(searchInput(), symbol));
  await act(async () => {
    searchInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("HoldingForm autofill", () => {
  beforeEach(async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const transport = {
      kind: "hosted",
      searchInstruments: vi.fn(async () => ({ candidates: [] })),
      getInstrumentQuote: vi.fn(async (symbol: string) => QUOTES[symbol]),
    };
    await act(async () => {
      root.render(
        React.createElement(
          RuntimeTransportProvider,
          { transport },
          React.createElement(HoldingForm, { onSubmit: vi.fn(), navigate: vi.fn() }),
        ),
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("replaces the previous symbol's cost and currency with the new quote", async () => {
    await selectSymbol("AAPL");
    expect([costInput().value, currency()]).toEqual(["200", "USD"]);

    await selectSymbol("SHOP.TO");
    expect([costInput().value, currency()]).toEqual(["154.2", "CAD"]);
  });

  it("leaves cost and currency blank when the new symbol has no quote", async () => {
    await selectSymbol("AAPL");
    await selectSymbol("DEAD.TO");

    expect([costInput().value, currency()]).toEqual(["", ""]);
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      true,
    );
  });

  it("keeps a cost the user typed", async () => {
    await selectSymbol("AAPL");
    await act(async () => setValue(costInput(), "120"));
    await selectSymbol("SHOP.TO");

    expect([costInput().value, currency()]).toEqual(["120", "CAD"]);
  });
});
