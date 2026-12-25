// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationSection } from "../../../gui/web/src/features/settings/sections/AutomationSection.jsx";
import { RuntimeTransportProvider } from "../../../gui/web/src/runtime/runtime-transport-provider.jsx";

let container: HTMLDivElement;
let root: Root;

function makeTransport(kind: string) {
  return {
    kind,
    bootstrap: vi.fn(async () => ({
      sessionId: "session-1",
      coordination: { sessionId: "session-1", ownerKind: "hosted", writable: kind !== "offline" },
    })),
    invokeTool: vi.fn(async () => ({ ok: true })),
    getDiagnostics: vi.fn(async () => ({
      sections: [],
      metadata: { notificationWebhookConfigured: false },
    })),
  };
}

async function render(kind: string, role: string) {
  const transport = makeTransport(kind);
  await act(async () => {
    root.render(
      React.createElement(
        RuntimeTransportProvider,
        { transport },
        React.createElement(AutomationSection, { role, setToast: vi.fn() }),
      ),
    );
    await Promise.resolve();
  });
  return transport;
}

function saveButton() {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.toLowerCase().includes("save"),
  );
}

describe("Settings automation section gating", () => {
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

  it("offers no schedule controls in the web app", async () => {
    await render("hosted", "writer");
    expect(saveButton()).toBeUndefined();
    expect(document.body.querySelector('input[type="time"]')).toBeNull();
  });

  it("keeps a local follower read-only", async () => {
    await render("loopback", "follower");
    const save = saveButton();
    expect(save).toBeTruthy();
    expect(save?.disabled).toBe(true);
  });

  it("tells hosted users automation is on-demand only", async () => {
    await render("hosted", "writer");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Nothing runs in the background");
    expect(text).not.toContain("while OpenCandle is open");
  });
});
