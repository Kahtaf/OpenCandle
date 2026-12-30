// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it } from "vitest";
import { FIRST_RUN_ONBOARDING_SEEN_KEY } from "../../../gui/web/src/features/onboarding/setup-dismissal.js";
import { renderChatPanel } from "../../support/chat-panel.js";
import { container, mountRoot, root, useChatPage } from "../../support/dom.js";

useChatPage();

const NEEDS_SETUP = {
  requirement: "connect_auth",
  providers: [
    {
      id: "openai",
      label: "OpenAI",
      envVar: "OPENAI_API_KEY",
      defaultModel: "gpt-6-luna",
      signupUrl: "https://platform.openai.com/api-keys",
    },
  ],
  availableModels: [],
};

// A new chat, a route change, a reload, and a second tab all give the panel a
// fresh mount. Remounting is the only way to tell a remembered dismissal apart
// from state that merely survived a re-render.
function remountPanel(props: Record<string, unknown> = {}) {
  act(() => root.unmount());
  container.remove();
  document.body.replaceChildren();
  mountRoot();
  renderChatPanel({ modelSetup: NEEDS_SETUP, ...props });
}

function seenRecord() {
  return localStorage.getItem(FIRST_RUN_ONBOARDING_SEEN_KEY);
}

function dialog() {
  return document.body.querySelector('[data-slot="dialog-content"]');
}

function composer() {
  return document.getElementById("chat-composer") as HTMLTextAreaElement | null;
}

function closeDialog() {
  act(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
}

describe("first-run model setup dialog in ChatPanel", () => {
  it("opens automatically when setup is required and leaves the home surface behind it", () => {
    renderChatPanel({ modelSetup: NEEDS_SETUP });

    expect(dialog()).toBeTruthy();
    expect(dialog()?.textContent).toContain("OpenCandle is a research agent");
    // The setup card no longer replaces the home surface.
    expect(container.querySelector('[data-slot="home-dashboard"]')).toBeTruthy();
    // A standard modal dialog: the surface behind it is inert while it is up.
    expect(container.getAttribute("aria-hidden")).toBe("true");
  });

  it("does not open on the boot placeholder before a real setup broadcast arrives", () => {
    // During boot the connection state carries requirement "unknown" while the
    // role can already read "writer". That proves nothing about setup and must
    // not flash the dialog open, which also left a stuck Radix exit zombie
    // when the real "ready" broadcast closed it a frame later.
    renderChatPanel({
      modelSetup: { requirement: "unknown", providers: [], availableModels: [] },
    });

    expect(dialog()).toBeNull();
  });

  it("frees the composer for drafting as soon as the dialog is dismissed", () => {
    renderChatPanel({ modelSetup: NEEDS_SETUP });
    // The invariant is "setup does not strand you", not "the composer works
    // underneath an open dialog" — dismissal is one Escape or one click.
    closeDialog();
    expect(dialog()).toBe(null);

    const textarea = composer();
    expect(textarea).toBeTruthy();
    expect(textarea?.disabled).toBe(false);
    expect(textarea?.closest("[aria-hidden='true']")).toBe(null);
    expect(container.getAttribute("aria-hidden")).toBe(null);

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(textarea, "Draft while I find my key");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(composer()?.value).toBe("Draft while I find my key");
  });

  it("records that onboarding was seen as soon as the dialog opens", () => {
    expect(seenRecord()).toBe(null);

    renderChatPanel({ modelSetup: NEEDS_SETUP });

    // Opening is what the record is about. A user who read the dialog and
    // navigated away without an explicit dismissal has still seen it.
    expect(dialog()).toBeTruthy();
    expect(seenRecord()).toBe("true");
  });

  it("does not record onboarding as seen on a boot where the dialog never opened", () => {
    // The boot placeholder and a reconnecting tab both keep the dialog closed.
    // Neither may burn a first-timer's one automatic opening.
    renderChatPanel({
      modelSetup: { requirement: "unknown", providers: [], availableModels: [] },
    });
    expect(seenRecord()).toBe(null);

    remountPanel({ role: "connecting" });
    expect(seenRecord()).toBe(null);

    remountPanel({ modelSetup: { requirement: "ready", providers: [], availableModels: [] } });
    expect(seenRecord()).toBe(null);
  });

  it("treats the legacy dismissal record as already seen and migrates it", () => {
    localStorage.removeItem("opencandle.onboarding.first-run-seen.v1");
    localStorage.setItem("opencandle.onboarding.first-run-dismissed.v1", "true");

    renderChatPanel({ modelSetup: NEEDS_SETUP });

    expect(dialog()).toBeNull();
    expect(localStorage.getItem("opencandle.onboarding.first-run-seen.v1")).toBe("true");
    expect(localStorage.getItem("opencandle.onboarding.first-run-dismissed.v1")).toBeNull();
  });

  it("stays closed across later mounts once onboarding has been seen", () => {
    renderChatPanel({ modelSetup: NEEDS_SETUP });
    closeDialog();
    expect(dialog()).toBe(null);

    // Starting a new chat, changing route, reloading, or opening a second tab.
    remountPanel();
    expect(dialog()).toBe(null);

    // A reconnecting mount reports no requirement yet, and must not forget.
    remountPanel({ role: "connecting", modelSetup: undefined });
    expect(dialog()).toBe(null);
    expect(seenRecord()).toBe("true");

    // A saved key satisfies setup.
    remountPanel({ modelSetup: { requirement: "ready", providers: [], availableModels: [] } });
    expect(dialog()).toBe(null);

    // Keys cleared later: onboarding is a first-run introduction, not a nag.
    // Setup is reached from the composer's model control or Settings instead.
    remountPanel({ modelSetup: { ...NEEDS_SETUP } });
    expect(dialog()).toBe(null);
    remountPanel({ modelSetup: { ...NEEDS_SETUP, requirement: "api_key" } });
    expect(dialog()).toBe(null);
  });

  it("stays closed when setup regresses after being completed from the open dialog", () => {
    // The dialog closes by prop when setup completes, so Radix never fires
    // onOpenChange. The mounted panel must still count that as seen: a later
    // key clearing in the same mount must not reopen the dialog.
    renderChatPanel({ modelSetup: NEEDS_SETUP });
    expect(dialog()).toBeTruthy();

    renderChatPanel({ modelSetup: { requirement: "ready", providers: [], availableModels: [] } });
    expect(dialog()).toBeNull();

    renderChatPanel({ modelSetup: NEEDS_SETUP });
    expect(dialog()).toBeNull();
  });

  it("moves focus to the composer when the first-run dialog closes", async () => {
    renderChatPanel({ modelSetup: NEEDS_SETUP });
    closeDialog();

    // Radix defers its close-autofocus event to a macrotask.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.activeElement).toBe(composer());
  });
});
