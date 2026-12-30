// @vitest-environment jsdom
import React, { act } from "react";
import { expect, it, vi } from "vitest";
import SymbolPage from "../../../gui/web/src/features/symbol/SymbolPage.jsx";
import { TOOL_INVOKE_TIMEOUT_MESSAGE } from "../../../gui/web/src/hooks/useGuiConnection.jsx";
import { buttonNamed, usePageRoot } from "../../support/dom.js";
import { renderWithTransport } from "../../support/gui-runtime.js";

vi.mock("../../../gui/web/src/components/market-chart.jsx", () => ({ MarketChart: () => null }));

usePageRoot();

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
  await renderWithTransport(
    transport,
    React.createElement(SymbolPage, { ticker: "MSFT", role: "writer", invokeTool, setToast }),
  );

  await act(async () => buttonNamed("Add to watchlist")?.click());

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
});
