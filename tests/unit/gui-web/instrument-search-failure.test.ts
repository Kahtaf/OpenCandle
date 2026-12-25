// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSymbolResolution } from "../../../gui/web/src/features/chat/use-symbol-resolution.js";
import { SymbolActionPanel } from "../../../gui/web/src/features/market-state/MarketStatePage.jsx";
import { RuntimeTransportProvider } from "../../../gui/web/src/runtime/runtime-transport-provider.jsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function render(element: React.ReactElement, response: unknown) {
  const transport = { kind: "loopback", searchInstruments: vi.fn(async () => response) };
  await act(async () => {
    root.render(React.createElement(RuntimeTransportProvider, { transport }, element));
  });
}

function Resolution() {
  return React.createElement("p", null, useSymbolResolution("AAPL").error);
}

async function search(query: string) {
  const input = container.querySelector('[role="combobox"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(500));
}

// The search endpoint answers 200 with an error field when its provider fails.
const OUTAGE = { query: "AAPL", candidates: [], error: "Yahoo search is down" };

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("instrument search failures", () => {
  it("reports a provider outage instead of an unresolved symbol", async () => {
    await render(React.createElement(Resolution), OUTAGE);
    expect(container.textContent).toBe("Yahoo search is down");
  });

  it("still calls a symbol unresolved when the search ran and found nothing", async () => {
    await render(React.createElement(Resolution), { query: "AAPL", candidates: [] });
    expect(container.textContent).toBe("unresolved symbol");
  });

  it("says in the ticker search box that the search failed", async () => {
    const form = React.createElement(SymbolActionPanel, { onSubmit: vi.fn() });
    await render(form, OUTAGE);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await search("AAPL");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Ticker search failed: Yahoo search is down",
    );
  });
});
