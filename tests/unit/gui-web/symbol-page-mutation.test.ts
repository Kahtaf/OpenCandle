// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SymbolPage from "../../../gui/web/src/features/symbol/SymbolPage.jsx";
import { TOOL_INVOKE_TIMEOUT_MESSAGE } from "../../../gui/web/src/hooks/useGuiConnection.jsx";
import { RuntimeTransportContext } from "../../../gui/web/src/runtime/runtime-transport-context.js";

vi.mock("../../../gui/web/src/components/market-chart.jsx", () => ({ MarketChart: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("says a watchlist add that outlasts the wait is still running, not failed", async () => {
  const unavailable = async () => ({ status: "unavailable", bars: [] });
  const transport = {
    getMarketState: async () => ({ instruments: [], watchlists: [] }),
    getMarketQuotes: async () => ({}),
    getInstrumentQuote: unavailable,
    getInstrumentEndpoint: unavailable,
    getInstrumentHistory: unavailable,
    searchInstruments: async () => ({ candidates: [] }),
  };
  const invokeTool = vi.fn().mockRejectedValue(new Error(TOOL_INVOKE_TIMEOUT_MESSAGE));
  const setToast = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      React.createElement(
        RuntimeTransportContext.Provider,
        { value: transport },
        React.createElement(SymbolPage, { ticker: "MSFT", role: "writer", invokeTool, setToast }),
      ),
    ),
  );

  const add = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Add to watchlist",
  );
  await act(async () => add?.click());

  expect(invokeTool).toHaveBeenCalledWith(
    "manage_watchlist",
    { action: "add", symbol: "MSFT" },
    "",
    { recordTranscript: false },
  );
  expect(setToast).toHaveBeenCalledWith(TOOL_INVOKE_TIMEOUT_MESSAGE, {
    destructive: false,
    title: "Operation still running",
  });
  await act(async () => root.unmount());
});
