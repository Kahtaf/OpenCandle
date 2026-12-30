// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderChatPanel } from "../../support/chat-panel.js";
import { useChatPage } from "../../support/dom.js";

useChatPage();

function stoppedEvents(prompt?: string) {
  return [
    {
      type: "custom.message",
      sessionId: "s1",
      messageId: "stopped-1",
      customType: "opencandle-run-cancelled",
      content: [{ type: "text", text: "Run stopped before it produced an answer." }],
      details: { reason: "aborted", ...(prompt === undefined ? {} : { prompt }) },
      seq: 1,
    },
  ];
}

function clickRetry() {
  const button = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === "Retry",
  );
  expect(button).toBeTruthy();
  act(() => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("ChatPanel Retry on a stopped turn", () => {
  it("re-runs the session's latest run through retryRun when the stopped prompt matches it", () => {
    const retryRun = vi.fn();
    const startChatRun = vi.fn();
    renderChatPanel({
      events: stoppedEvents("compare AAPL and MSFT"),
      lastPrompt: "compare AAPL and MSFT",
      retryRun,
      startChatRun,
    });

    clickRetry();

    expect(retryRun).toHaveBeenCalledTimes(1);
    // A stopped turn is terminal: never replay a prior (possibly completed) action id.
    expect(retryRun).toHaveBeenCalledWith(undefined, { freshActionId: true });
    expect(startChatRun).not.toHaveBeenCalled();
  });

  it("re-sends a stopped turn from an earlier page load as its own prompt", () => {
    const retryRun = vi.fn();
    const startChatRun = vi.fn();
    renderChatPanel({
      events: stoppedEvents("  quote NVDA  "),
      lastPrompt: "",
      retryRun,
      startChatRun,
    });

    clickRetry();

    expect(retryRun).not.toHaveBeenCalled();
    expect(startChatRun).toHaveBeenCalledTimes(1);
    expect(startChatRun.mock.calls[0]?.[0]).toBe("quote NVDA");
  });

  it("falls back to the last prompt when the stopped marker carries none", () => {
    const retryRun = vi.fn();
    renderChatPanel({ events: stoppedEvents(), lastPrompt: "analyze MSFT", retryRun });

    clickRetry();

    expect(retryRun).toHaveBeenCalledTimes(1);
  });

  it("does nothing when there is no prompt to retry", () => {
    const retryRun = vi.fn();
    const startChatRun = vi.fn();
    renderChatPanel({ events: stoppedEvents(), lastPrompt: "", retryRun, startChatRun });

    clickRetry();

    expect(retryRun).not.toHaveBeenCalled();
    expect(startChatRun).not.toHaveBeenCalled();
  });

  it("does not retry while another run is active", () => {
    const retryRun = vi.fn();
    const startChatRun = vi.fn();
    renderChatPanel({
      events: stoppedEvents("quote NVDA"),
      lastPrompt: "quote NVDA",
      runState: "streaming",
      retryRun,
      startChatRun,
    });

    clickRetry();

    expect(retryRun).not.toHaveBeenCalled();
    expect(startChatRun).not.toHaveBeenCalled();
  });
});
