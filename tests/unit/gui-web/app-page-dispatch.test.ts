import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "@tanstack/react-router",
  async () => (await import("../../support/app-shell.js")).routerModule,
);

vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", async () => {
  const { idleConnection } = await import("../../support/app-shell.js");
  return { useGuiConnection: () => idleConnection({ modelSetup: { requirement: "ready" } }) };
});

vi.mock(
  "../../../gui/web/src/hooks/useChatRun.jsx",
  async () => (await import("../../support/app-shell.js")).idleChatRunModule,
);

vi.mock("../../../gui/web/src/features/chat/ChatPanel.jsx", async () => {
  const ReactModule = await import("react");
  return { ChatPanel: () => ReactModule.createElement("div", { "data-page": "chat" }) };
});

vi.mock("../../../gui/web/src/features/settings/SettingsPage.jsx", async () => {
  const ReactModule = await import("react");
  return {
    SettingsPage: ({ section }: { section: string }) =>
      ReactModule.createElement("div", { "data-page": "settings", "data-section": section }),
  };
});

vi.mock("../../../gui/web/src/features/market-state/MarketStatePage.jsx", async () => {
  const ReactModule = await import("react");
  return {
    MarketStatePage: ({ domain }: { domain: string }) =>
      ReactModule.createElement("div", { "data-page": "market-state", "data-domain": domain }),
  };
});

vi.mock("../../../gui/web/src/features/symbol/SymbolPage.jsx", async () => {
  const ReactModule = await import("react");
  return {
    default: ({ ticker }: { ticker: string }) =>
      ReactModule.createElement("div", { "data-page": "symbol", "data-ticker": ticker }),
  };
});

import { AppShell } from "../../../gui/web/src/App.jsx";
import { router } from "../../support/app-shell.js";

function renderAt(pathname: string) {
  router.location = { pathname, search: {} };
  return renderToStaticMarkup(React.createElement(AppShell));
}

describe("AppShell page dispatch", () => {
  beforeEach(() => {
    router.navigate.mockClear();
  });

  it.each([
    ["/settings", "model"],
    ["/settings/providers", "providers"],
    ["/settings/preferences", "preferences"],
    ["/settings/data", "data"],
    ["/settings/bogus", "model"],
    ["/diagnostics", "diagnostics"],
  ])("renders %s with the %s section active", (pathname, section) => {
    const html = renderAt(pathname);

    expect(html).toContain('data-page="settings"');
    expect(html).toContain(`data-section="${section}"`);
    expect(html).not.toContain('data-page="chat"');
  });

  it("still dispatches symbol, market-state, and chat pages", () => {
    expect(renderAt("/symbol/AAPL")).toContain('data-page="symbol"');
    expect(renderAt("/watchlists")).toContain('data-page="market-state"');
    expect(renderAt("/sessions/abc")).toContain('data-page="chat"');
  });
});
