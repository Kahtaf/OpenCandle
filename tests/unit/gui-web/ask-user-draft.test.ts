// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { notifySessionActionError } from "../../../gui/web/src/lib/session-action-errors.js";
import { renderChatPanel } from "../../support/chat-panel.js";
import { container, setValue, useChatPage } from "../../support/dom.js";

useChatPage();

const pendingTextPrompt = {
  id: "ask-1",
  sessionId: "s1",
  question: "Which ticker?",
  questionType: "text",
  status: "pending",
  answer: null,
};

describe("ask_user prompt card", () => {
  it("keeps the typed answer until the question actually resolves", () => {
    const send = vi.fn(() => true);
    renderChatPanel({ askUserPrompts: [pendingTextPrompt], runState: "running", send });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Which ticker?"]');
    expect(input).not.toBeNull();
    if (!input) return;

    setValue(input, "AAPL");
    const submit = container.querySelector<HTMLButtonElement>('button[aria-label="Send answer"]');
    act(() => submit?.click());

    expect(send).toHaveBeenCalledWith("ask_user.answer", {
      id: "ask-1",
      sessionId: "s1",
      answer: "AAPL",
      actionId: expect.stringMatching(/^ask-user-answer-/),
    });
    // The server may still reject the answer (error toast); the question is
    // still pending, so the user's draft must survive for a retry.
    expect(input.value).toBe("AAPL");
  });

  it("sends an answer once while it is in flight, and allows a retry after it is rejected", () => {
    const send = vi.fn(() => true);
    renderChatPanel({ askUserPrompts: [pendingTextPrompt], runState: "running", send });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Which ticker?"]');
    if (!input) throw new Error("answer input missing");
    setValue(input, "AAPL");
    const submit = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Send answer"]')?.click();

    // A double click (or a second Enter) before the question resolves must
    // not send a second answer that fails as "Unknown or resolved question".
    act(() => submit());
    act(() => submit());
    expect(send).toHaveBeenCalledTimes(1);
    const firstActionId = (send.mock.calls[0] as unknown[])[1] as { actionId: string };

    // An unrelated request's failure does not re-enable the answer.
    act(() => notifySessionActionError("some-other-action"));
    act(() => submit());
    expect(send).toHaveBeenCalledTimes(1);

    // The server rejected this answer: the kept draft can be sent again.
    act(() => notifySessionActionError(firstActionId.actionId));
    expect(input.value).toBe("AAPL");
    act(() => submit());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("allows a retry when the answer never left the browser", () => {
    const send = vi.fn(() => false);
    renderChatPanel({ askUserPrompts: [pendingTextPrompt], runState: "running", send });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Which ticker?"]');
    if (!input) throw new Error("answer input missing");
    setValue(input, "AAPL");
    const submit = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Send answer"]')?.click();
    act(() => submit());
    act(() => submit());
    expect(send).toHaveBeenCalledTimes(2);
  });
});
