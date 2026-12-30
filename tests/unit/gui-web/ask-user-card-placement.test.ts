// @vitest-environment jsdom

import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";
import { renderChatPanel } from "../../support/chat-panel.js";
import { useChatPage } from "../../support/dom.js";

// User contract: a question card belongs to the turn that asked it. Stop a run
// while its question is open, ask something else, and the cancelled card must
// stay with the stopped turn, not sit under the newer answer (#224). The
// transcript is built from real session entries, shaped like a stopped
// `ask_user` turn followed by a completed one.

useChatPage();

const QUESTION = "What is your investment budget for this portfolio?";

function cancelledPrompt(id = "ask-user-1", question = QUESTION, toolCallId = "ask-1") {
  return {
    id,
    toolCallId,
    sessionId: "s1",
    question,
    questionType: "select",
    options: ["Under $10,000", "Over $10,000"],
    status: "cancelled",
    answer: null,
  };
}

function stoppedQuestionTurn(turn: number, callId = `ask-${turn}`): SessionEntry[] {
  return [
    ...openQuestionTurn(turn, callId, "Build me a portfolio"),
    entry(`r${turn}`, {
      role: "toolResult",
      toolCallId: callId,
      toolName: "ask_user",
      content: [{ type: "text", text: "User cancelled the selection." }],
      isError: false,
      timestamp: 1,
    }),
    entry(`x${turn}`, assistant([], "aborted")),
    {
      type: "custom",
      id: `stop${turn}`,
      parentId: null,
      timestamp: "2026-12-10T00:00:00.000Z",
      customType: "opencandle-run-stopped",
      data: { actionId: `chat-${turn}`, prompt: "Build me a portfolio" },
    } as unknown as SessionEntry,
  ];
}

function answeredQuoteTurn(): SessionEntry[] {
  return [
    entry("u-quote", {
      role: "user",
      content: [{ type: "text", text: "What is AAPL trading at?" }],
      timestamp: 1,
    }),
    entry(
      "a-quote",
      assistant([{ type: "text", text: "Apple last traded near its prior close." }], "stop"),
    ),
  ];
}

function renderTranscript(entries: SessionEntry[], askUserPrompts: unknown[]) {
  const events = sessionEntriesToChatEvents(entries, { sessionId: "s1" });
  renderChatPanel({ events, askUserPrompts });
}

function transcriptText(): string {
  return document.body.querySelector("[data-chat-transcript]")?.textContent ?? "";
}

function positionOf(text: string, from = 0): number {
  const index = transcriptText().indexOf(text, from);
  expect(index, `transcript should contain ${JSON.stringify(text)}`).toBeGreaterThanOrEqual(0);
  return index;
}

describe("ask_user question card placement", () => {
  it("keeps a cancelled question with its stopped turn when a later turn follows", () => {
    renderTranscript([...stoppedQuestionTurn(1), ...answeredQuoteTurn()], [cancelledPrompt()]);

    const cancelledCard = positionOf("The question was cancelled.");
    expect(cancelledCard).toBeLessThan(positionOf("What is AAPL trading at?"));
    expect(cancelledCard).toBeLessThan(positionOf("Apple last traded near its prior close."));
    expect(cancelledCard).toBeGreaterThan(positionOf("Build me a portfolio"));
  });

  it("gives a repeated question's cards to their own turns in order", () => {
    renderTranscript(
      [...stoppedQuestionTurn(1), ...answeredQuoteTurn(), ...stoppedQuestionTurn(2)],
      [cancelledPrompt("ask-user-1"), cancelledPrompt("ask-user-2", QUESTION, "ask-2")],
    );

    const first = positionOf("The question was cancelled.");
    const second = positionOf("The question was cancelled.", first + 1);
    const quote = positionOf("Apple last traded near its prior close.");
    expect(first).toBeLessThan(quote);
    expect(second).toBeGreaterThan(quote);
  });

  it("still shows a question whose turn is not in the transcript yet at the end", () => {
    const pending = {
      ...cancelledPrompt("ask-user-new", "Which account is this for?", "ask-new"),
      status: "pending",
    };
    renderTranscript(answeredQuoteTurn(), [pending]);

    expect(positionOf("Which account is this for?")).toBeGreaterThan(
      positionOf("Apple last traded near its prior close."),
    );
  });
});

describe("ask_user question cards after a GUI server restart", () => {
  // A restarted server keeps no record of earlier questions, but the resumed
  // transcript still holds their ask_user calls. A new question with the same
  // text must not be claimed by the first historical call.

  it("puts a repeated question's open card with the turn that is asking it", () => {
    renderTranscript(
      [...stoppedQuestionTurn(1), ...answeredQuoteTurn(), ...openQuestionTurn(2)],
      [{ ...cancelledPrompt("ask-user-1", QUESTION, "ask-2"), status: "pending" }],
    );

    const card = positionOf("Under $10,000");
    expect(card).toBeGreaterThan(positionOf("Apple last traded near its prior close."));
  });

  it("keeps a repeated question at the end until its own call reaches the transcript", () => {
    renderTranscript(
      [...stoppedQuestionTurn(1), ...answeredQuoteTurn()],
      [{ ...cancelledPrompt("ask-user-1", QUESTION, "ask-2"), status: "pending" }],
    );

    const card = positionOf("Under $10,000");
    expect(card).toBeGreaterThan(positionOf("Apple last traded near its prior close."));
  });
});

describe("ask_user question cards when the model reuses one tool-call id", () => {
  // Some OpenAI-compatible servers send the same tool-call id every turn (#405).
  const REUSED = "call-ask-user";

  it("puts the open card after a restart with the newest turn, not the first", () => {
    renderTranscript(
      [
        ...answeredQuestionTurn(1, REUSED),
        ...answeredQuestionTurn(2, REUSED),
        ...openQuestionTurn(3, REUSED),
      ],
      [{ ...cancelledPrompt("ask-user-1", QUESTION, REUSED), status: "pending" }],
    );

    const card = positionOf("Under $10,000");
    expect(card).toBeGreaterThan(positionOf("Plan for turn 2."));
    expect(card).toBeGreaterThan(positionOf("Rebalance my portfolio"));
  });

  it("gives each turn's card to that turn when every call has the same id", () => {
    renderTranscript(
      [
        ...stoppedQuestionTurn(1, REUSED),
        ...answeredQuoteTurn(),
        ...stoppedQuestionTurn(2, REUSED),
      ],
      [
        cancelledPrompt("ask-user-1", QUESTION, REUSED),
        cancelledPrompt("ask-user-2", QUESTION, REUSED),
      ],
    );

    const first = positionOf("The question was cancelled.");
    const second = positionOf("The question was cancelled.", first + 1);
    const quote = positionOf("Apple last traded near its prior close.");
    expect(first).toBeLessThan(quote);
    expect(second).toBeGreaterThan(quote);
  });

  it("keeps a newer same-id turn's card with that turn when an older call has no card", () => {
    // Restarted after turn 1: only turn 2's (cancelled) question has a card.
    renderTranscript(
      [
        ...stoppedQuestionTurn(1, REUSED),
        ...stoppedQuestionTurn(2, REUSED),
        ...answeredQuoteTurn(),
      ],
      [cancelledPrompt("ask-user-2", QUESTION, REUSED)],
    );

    const card = positionOf("The question was cancelled.");
    const secondTurn = positionOf("Build me a portfolio", positionOf("Build me a portfolio") + 1);
    expect(card).toBeGreaterThan(secondTurn);
    expect(card).toBeLessThan(positionOf("Apple last traded near its prior close."));
  });

  it("keeps an open card at the end while its reused-id call has not streamed in", () => {
    renderTranscript(
      [...answeredQuestionTurn(1, REUSED), ...answeredQuoteTurn()],
      [{ ...cancelledPrompt("ask-user-1", QUESTION, REUSED), status: "pending" }],
    );

    expect(positionOf("Under $10,000")).toBeGreaterThan(
      positionOf("Apple last traded near its prior close."),
    );
  });

  it("keeps two same-id questions in one turn in call order", () => {
    renderTranscript(
      [
        entry("u1", {
          role: "user",
          content: [{ type: "text", text: "Build me a portfolio" }],
          timestamp: 1,
        }),
        entry(
          "a1",
          assistant(
            [
              {
                type: "toolCall",
                id: REUSED,
                name: "ask_user",
                arguments: { question: "Which budget?", questionType: "select" },
              },
              {
                type: "toolCall",
                id: REUSED,
                name: "ask_user",
                arguments: { question: "Which horizon?", questionType: "select" },
              },
            ],
            "toolUse",
          ),
        ),
      ],
      [
        {
          ...cancelledPrompt("ask-user-1", "Which budget?", REUSED),
          status: "pending",
          options: ["Budget option"],
        },
        {
          ...cancelledPrompt("ask-user-2", "Which horizon?", REUSED),
          status: "pending",
          options: ["Horizon option"],
        },
      ],
    );

    expect(positionOf("Budget option")).toBeLessThan(positionOf("Horizon option"));
  });
});

function answeredQuestionTurn(turn: number, callId: string): SessionEntry[] {
  return [
    ...openQuestionTurn(turn, callId, `Plan request ${turn}`),
    entry(`r${turn}`, {
      role: "toolResult",
      toolCallId: callId,
      toolName: "ask_user",
      content: [{ type: "text", text: "User answered: Over $10,000" }],
      isError: false,
      timestamp: 1,
    }),
    entry(`f${turn}`, assistant([{ type: "text", text: `Plan for turn ${turn}.` }], "stop")),
  ];
}

function openQuestionTurn(
  turn: number,
  callId = `ask-${turn}`,
  userText = "Rebalance my portfolio",
): SessionEntry[] {
  return [
    entry(`u${turn}`, {
      role: "user",
      content: [{ type: "text", text: userText }],
      timestamp: 1,
    }),
    entry(
      `a${turn}`,
      assistant(
        [
          {
            type: "toolCall",
            id: callId,
            name: "ask_user",
            arguments: { question: QUESTION, questionType: "select" },
          },
        ],
        "toolUse",
      ),
    ),
  ];
}

function entry(id: string, message: Message): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-12-10T00:00:00.000Z",
    message,
  } as SessionEntry;
}

function assistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "test",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}
