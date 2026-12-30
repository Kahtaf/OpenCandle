// @vitest-environment jsdom

import React, { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "@tanstack/react-router",
  async () => (await import("../../support/app-shell.js")).routerModule,
);

const guiMocks = vi.hoisted(() => ({ events: [] as unknown[] }));

vi.mock("../../../gui/web/src/hooks/useGuiConnection.jsx", async () => {
  const { idleConnection } = await import("../../support/app-shell.js");
  return { useGuiConnection: () => idleConnection({ events: guiMocks.events }) };
});

vi.mock(
  "../../../gui/web/src/hooks/useChatRun.jsx",
  async () => (await import("../../support/app-shell.js")).idleChatRunModule,
);

import { AppShell } from "../../../gui/web/src/App.jsx";
import { TooltipProvider } from "../../../gui/web/src/components/ui/tooltip.jsx";
import { ModelSelector } from "../../../gui/web/src/features/chat/model-selector.jsx";
import { notifySessionActionError } from "../../../gui/web/src/lib/session-action-errors.js";
import { router } from "../../support/app-shell.js";
import { renderChatPanel } from "../../support/chat-panel.js";
import { buttonNamed, click, queryAll, root, useChatPage } from "../../support/dom.js";

beforeEach(() => {
  router.navigate.mockClear();
  router.location = { pathname: "/", search: {} };
  guiMocks.events = [];
});

useChatPage();

const READY_SETUP = {
  requirement: "ready",
  providers: [
    {
      id: "openai",
      label: "OpenAI",
      envVar: "OPENAI_API_KEY",
      defaultModel: "gpt-6-luna",
      signupUrl: "https://platform.openai.com/api-keys",
    },
  ],
  currentModel: "openai/gpt-5-mini",
  availableModels: [{ provider: "openai", id: "gpt-5-mini", label: "openai/gpt-5-mini" }],
};

const NEEDS_SETUP = {
  requirement: "connect_auth",
  providers: READY_SETUP.providers,
  availableModels: [],
};

const MODEL_FAILURE_EVENTS = [
  {
    type: "custom.message",
    sessionId: "s1",
    messageId: "cm1",
    customType: "opencandle-model-run-failed",
    content: [{ type: "text", text: "Chat could not authenticate the configured model key." }],
    details: { source: "gui", reason: "model_auth", prompt: "quote NVDA" },
    seq: 1,
  },
];

function dialog() {
  return document.body.querySelector('[data-slot="dialog-content"]');
}

function modelSettingsNavigations() {
  return router.navigate.mock.calls.filter(
    ([options]) => options?.to === "/settings/$section" && options?.params?.section === "model",
  );
}

// main.jsx mounts the shell inside the tooltip provider; the shell itself has
// tooltip consumers, so the test frame has to match.
function renderApp() {
  act(() => {
    root.render(React.createElement(TooltipProvider, null, React.createElement(AppShell)));
  });
}

describe("composer model chip key management", () => {
  it("says the model is unavailable, not unconnected, when a chat's model cannot be read", () => {
    act(() => {
      root.render(
        React.createElement(ModelSelector, {
          modelSetup: {
            ...READY_SETUP,
            requirement: "unknown",
            currentModel: undefined,
            currentModelUnavailable: true,
          },
          send: vi.fn(),
        }),
      );
    });

    expect(buttonNamed("Model unavailable")).toBeTruthy();
  });
});

// Issue #386: a stored chat's model change can wait out a crashed process's
// lock for about 15 s. The chip shows the pick as pending until it lands or fails.
describe("composer model chip pending change", () => {
  const TWO_MODELS = {
    ...READY_SETUP,
    availableModels: [
      ...READY_SETUP.availableModels,
      { provider: "openai", id: "gpt-5.5", label: "openai/gpt-5.5" },
    ],
  };

  function renderSelector(props: Record<string, unknown>) {
    act(() => {
      root.render(
        React.createElement(ModelSelector, {
          modelSetup: TWO_MODELS,
          sessionId: "chat-a",
          send: vi.fn(() => true),
          ...props,
        }),
      );
    });
  }

  // What the chip says: its accessible name while a pick is pending, else its text.
  function chipLabel() {
    const chip = queryAll<HTMLButtonElement>("button")[0];
    const pending = chip?.getAttribute("aria-busy") === "true";
    return pending ? chip?.getAttribute("aria-label") : chip?.textContent?.trim();
  }

  function pick(send: ReturnType<typeof vi.fn>, modelId: string): string {
    click(queryAll("button")[0]);
    const item = queryAll<HTMLButtonElement>('[role="menuitemradio"]').find((button) =>
      button.textContent?.includes(modelId),
    );
    click(item);
    return String(send.mock.calls.at(-1)?.[1]?.actionId ?? "");
  }

  it("shows a pick as pending until the chat's model becomes it", () => {
    const send = vi.fn(() => true);
    renderSelector({ send });

    const actionId = pick(send, "gpt-5.5");

    expect(send).toHaveBeenCalledWith("model.setup.select_model", {
      provider: "openai",
      modelId: "gpt-5.5",
      actionId,
    });
    expect(actionId).not.toBe("");
    expect(chipLabel()).toBe("Switching to gpt-5.5…");
    // The narrow chip shows the model it is switching to, not the old one.
    expect(queryAll("button")[0]?.textContent?.trim()).toBe("gpt-5.5");

    renderSelector({ send, modelSetup: { ...TWO_MODELS, currentModel: "openai/gpt-5.5" } });
    expect(chipLabel()).toBe("gpt-5.5");
    renderSelector({ send, modelSetup: TWO_MODELS });
    expect(chipLabel()).toBe("gpt-5-mini");
  });

  it("drops a pending pick that the server refused", () => {
    const send = vi.fn(() => true);
    renderSelector({ send });

    const actionId = pick(send, "gpt-5.5");
    act(() => notifySessionActionError(actionId));

    expect(chipLabel()).toBe("gpt-5-mini");
  });

  it("stops showing a pick as pending after a minute with no answer", () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(() => true);
      renderSelector({ send });
      pick(send, "gpt-5.5");

      act(() => {
        vi.advanceTimersByTime(59_000);
      });
      expect(chipLabel()).toBe("Switching to gpt-5.5…");
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(chipLabel()).toBe("gpt-5-mini");
    } finally {
      vi.useRealTimers();
    }
  });

  // A reload during the wait starts with no local pick; the server's
  // snapshot still names the model the chat is switching to.
  it("shows the server's pending model after a reload", () => {
    renderSelector({ modelSetup: { ...TWO_MODELS, pendingModel: "openai/gpt-5.5" } });
    expect(chipLabel()).toBe("Switching to gpt-5.5…");

    renderSelector({
      modelSetup: { ...TWO_MODELS, currentModel: "openai/gpt-5.5", pendingModel: "openai/gpt-5.5" },
    });
    expect(chipLabel()).toBe("gpt-5.5");
  });

  it("shows no pending pick on another chat", () => {
    const send = vi.fn(() => true);
    renderSelector({ send });

    pick(send, "gpt-5.5");
    renderSelector({ send, sessionId: "chat-b" });

    expect(chipLabel()).toBe("gpt-5-mini");
  });
});

describe("a send while a stored chat's model switch is pending (#386)", () => {
  function typeInComposer(text: string) {
    const element = document.getElementById("chat-composer") as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return element;
  }

  it("keeps a second message and says the first is waiting for the switch, not a reply", () => {
    const startChatRun = vi.fn();
    renderChatPanel({
      sessionId: "s1",
      runState: "connecting",
      startChatRun,
      modelSetup: {
        ...READY_SETUP,
        availableModels: [
          ...READY_SETUP.availableModels,
          { provider: "openai", id: "gpt-5.5", label: "openai/gpt-5.5" },
        ],
        pendingModel: "openai/gpt-5.5",
      },
    });

    const composer = typeInComposer("And MSFT?");

    expect(startChatRun).not.toHaveBeenCalled();
    expect(composer.value).toBe("And MSFT?");
    expect(document.body.textContent).toContain(
      "Not sent. Your last message is waiting for the switch to gpt-5.5; send this after its reply, or stop it.",
    );
    expect(document.body.textContent).not.toContain("Wait for the reply to finish");
  });
});

describe("app-level model setup entry points", () => {
  it("navigates to the Model settings section from the composer chip", () => {
    renderApp();

    // Nothing mounts a manage-variant dialog at the app level any more.
    expect(dialog()).toBe(null);

    click(buttonNamed("Manage model keys…"));

    expect(modelSettingsNavigations()).toHaveLength(1);
    expect(dialog()).toBe(null);
  });

  it("navigates to the Model settings section from the transcript CTA", () => {
    guiMocks.events = MODEL_FAILURE_EVENTS;
    renderApp();

    click(buttonNamed("Fix model key"));

    expect(modelSettingsNavigations()).toHaveLength(1);
    expect(dialog()).toBe(null);
  });
});

describe("first-run onboarding never navigates to settings", () => {
  it("stays on the chat route when the dialog is dismissed or satisfied", () => {
    const onOpenModelSetup = vi.fn();
    renderChatPanel({ modelSetup: NEEDS_SETUP, onOpenModelSetup });
    expect(dialog()).toBeTruthy();

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(dialog()).toBe(null);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(onOpenModelSetup).not.toHaveBeenCalled();

    // Completing setup is likewise not a reason to move the user to Settings.
    renderChatPanel({ modelSetup: READY_SETUP, onOpenModelSetup });
    expect(router.navigate).not.toHaveBeenCalled();
    expect(onOpenModelSetup).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/");
  });
});
