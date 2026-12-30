// @vitest-environment jsdom

import React, { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "@tanstack/react-router",
  async () => (await import("../../support/app-shell.js")).routerModule,
);

const guiMocks = vi.hoisted(() => ({
  catalog: {
    tools: [],
    workflows: [],
    providers: [
      {
        id: "alpha_vantage",
        kind: "api-key",
        displayName: "Alpha Vantage",
        envVar: "ALPHA_VANTAGE_API_KEY",
        status: "absent",
        source: "absent",
        unlocks: ["company fundamentals"],
      },
    ],
  } as Record<string, unknown>,
}));

vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", async () => {
  const { idleConnection } = await import("../../support/app-shell.js");
  return { useGuiConnection: () => idleConnection({ catalog: guiMocks.catalog }) };
});

vi.mock(
  "../../../gui/web/src/hooks/useChatRun.jsx",
  async () => (await import("../../support/app-shell.js")).idleChatRunModule,
);

vi.mock("../../../gui/web/src/features/chat/ChatPanel.jsx", async () => {
  const ReactModule = await import("react");
  return { ChatPanel: () => ReactModule.createElement("div", { "data-page": "chat" }) };
});

import { AppShell } from "../../../gui/web/src/App.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { router } from "../../support/app-shell.js";
import { container, root, usePageRoot } from "../../support/dom.js";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  router.navigate.mockClear();
  router.location = { pathname: "/", search: {} };
});

usePageRoot();

function renderAt(pathname: string, search: Record<string, unknown> = {}) {
  router.location = { pathname, search };
  act(() => {
    root.render(React.createElement(TooltipProvider, null, React.createElement(AppShell)));
  });
}

function providerSettingsNavigations() {
  return router.navigate.mock.calls.filter(
    ([options]) => options?.to === "/settings/$section" && options?.params?.section === "providers",
  );
}

function resolvedSearch(options: { search?: (current: Record<string, unknown>) => unknown }) {
  return typeof options.search === "function"
    ? options.search(router.location.search as Record<string, unknown>)
    : options.search;
}

describe("legacy provider deep links", () => {
  it("sends ?drawer=providers to the Data providers section with the provider kept", () => {
    renderAt("/", { drawer: "providers", provider: "alpha_vantage" });

    const [options] = providerSettingsNavigations()[0] ?? [];
    expect(options).toBeTruthy();
    expect(options.replace).toBe(true);
    expect(resolvedSearch(options)).toMatchObject({ drawer: undefined, provider: "alpha_vantage" });
    // The catalog sheet must not also open on the way through.
    expect(document.body.querySelector('[data-slot="sheet-content"]')).toBe(null);
  });

  it("sends a catalog link that names a provider to the same place", () => {
    renderAt("/", { drawer: "catalog", provider: "alpha_vantage" });

    expect(providerSettingsNavigations()).toHaveLength(1);
  });

  it("leaves a plain catalog link alone", () => {
    renderAt("/", { drawer: "catalog" });

    expect(providerSettingsNavigations()).toHaveLength(0);
  });

  it("opens the catalog from Ctrl+K without the provider a settings link left behind", () => {
    renderAt("/settings/providers", { provider: "alpha_vantage" });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
    });

    const [options] = router.navigate.mock.calls.at(-1) ?? [];
    expect(resolvedSearch(options)).toEqual({ drawer: "catalog", provider: undefined });
  });

  it("opens the named provider row once Settings renders", () => {
    renderAt("/settings/providers", { provider: "alpha_vantage" });

    const trigger = container.querySelector(
      '[data-slot="provider-row"][data-provider="alpha_vantage"] [data-slot="provider-row-trigger"]',
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Save key");
  });
});
