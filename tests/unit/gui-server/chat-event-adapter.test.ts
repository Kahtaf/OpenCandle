import type { Message } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";
import { reduceChatEvents } from "../../../gui/shared/event-reducer.js";

describe("sessionEntriesToChatEvents", () => {
  it("renders persisted assistant failures instead of dropping empty error messages", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("a1", {
          role: "assistant",
          content: [],
          api: "openai-responses",
          provider: "openai",
          model: "gpt-5-mini",
          usage: usage(),
          stopReason: "error",
          errorMessage: "OpenAI API error (401): invalid_api_key",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toEqual([
      expect.objectContaining({ type: "session.updated", seq: 1 }),
      {
        type: "custom.message",
        sessionId: "s1",
        messageId: "model-error-a1",
        customType: "opencandle-model-run-failed",
        content: [{ type: "text", text: "OpenAI API error (401): invalid_api_key" }],
        details: {
          source: "persisted-assistant",
          reason: "model_error",
          provider: "openai",
          model: "gpt-5-mini",
        },
        seq: 2,
      },
    ]);
  });

  it("keeps the visible user prompt on a synthesized failure card for retry after reload", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "compare AAPL and MSFT",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", {
          role: "assistant",
          content: [],
          api: "openai-responses",
          provider: "openai",
          model: "gpt-5-mini",
          usage: usage(),
          stopReason: "error",
          errorMessage: "OpenAI API error (401): invalid_api_key",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "custom.message",
        customType: "opencandle-model-run-failed",
        details: expect.objectContaining({ prompt: "compare AAPL and MSFT" }),
      }),
    );
  });

  it("renders an empty model reply as a failure with Retry instead of nothing", () => {
    // Sessions written before the empty-response guard (#300) persisted the
    // provider's empty answer as an ordinary stop.
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", {
          ...assistantMessage(""),
          content: [],
          provider: "google",
          model: "gemini-2.5-flash",
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const transcript = reduceChatEvents(events).messages.map((message) => ({
      role: message.role,
      customType: message.customType,
      text: message.text,
      details: message.details,
    }));
    expect(transcript).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?", details: undefined },
      {
        role: "assistant",
        customType: "opencandle-model-run-failed",
        text: "Model response ended without visible text or tool calls.",
        details: expect.objectContaining({
          provider: "google",
          model: "gemini-2.5-flash",
          prompt: "What is NVDA?",
        }),
      },
    ]);
  });

  it("shows no failure card for an empty reply that the same turn recovered from", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", silentOverflowReply()),
        compactionEntry("c1", "u1"),
        messageEntry("a2", assistantMessage("NVDA closed at its last recorded price.")),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(transcriptOf(events)).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      { role: "assistant", customType: undefined, text: "NVDA closed at its last recorded price." },
    ]);
  });

  it("keeps the failure card when no reply follows the empty one in its turn", () => {
    // Pi compacts after a silent overflow but does not retry a stop reply, so
    // the question is still unanswered and Retry is the way forward.
    const unanswered = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", silentOverflowReply()),
        compactionEntry("c1", "u1"),
      ],
      { sessionId: "s1", startSeq: 1 },
    );
    const answeredNextTurn = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", silentOverflowReply()),
        compactionEntry("c1", "u1"),
        messageEntry("u2", { role: "user", content: "And AMD?", timestamp: Date.now() }),
        messageEntry("a2", assistantMessage("AMD closed at its last recorded price.")),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const emptyReplyCard = {
      role: "assistant",
      customType: "opencandle-model-run-failed",
      text: "Model response ended without visible text or tool calls.",
    };
    expect(transcriptOf(unanswered)).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      emptyReplyCard,
    ]);
    expect(transcriptOf(answeredNextTurn)).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      emptyReplyCard,
      { role: "user", customType: undefined, text: "And AMD?" },
      { role: "assistant", customType: undefined, text: "AMD closed at its last recorded price." },
    ]);
  });

  // Only a reply with visible text, a tool call or an image answers the turn.
  const emptyReplyCard = {
    role: "assistant",
    customType: "opencandle-model-run-failed",
    text: "Model response ended without visible text or tool calls.",
  };
  const emptyReplyThen = (stopReason: "length" | "aborted") =>
    sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", silentOverflowReply()),
        compactionEntry("c1", "u1"),
        messageEntry("a2", { ...assistantMessage(""), content: [], stopReason } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

  it("keeps the failure card when an empty length reply follows the empty one", () => {
    expect(transcriptOf(emptyReplyThen("length")).filter((row) => row.text !== "")).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      emptyReplyCard,
    ]);
  });

  it("keeps the failure card, not only Run stopped, when an aborted reply follows", () => {
    expect(transcriptOf(emptyReplyThen("aborted"))).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      emptyReplyCard,
      {
        role: "assistant",
        customType: "opencandle-run-cancelled",
        text: "Run stopped before it produced an answer.",
      },
    ]);
  });

  it("shows only the answer after OpenCandle retried a silent overflow", () => {
    // Shape the overflow retry writes: Pi's compaction, then a context edit
    // that hides the empty reply from the model, then the retried answer.
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "What is NVDA?", timestamp: Date.now() }),
        messageEntry("a1", silentOverflowReply()),
        compactionEntry("c1", "u1"),
        {
          type: "context_edit",
          id: "e1",
          parentId: "c1",
          timestamp: new Date().toISOString(),
          targetId: "a1",
          replacement: null,
        } as SessionEntry,
        messageEntry("a2", assistantMessage("NVDA closed at its last recorded price.")),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(transcriptOf(events)).toEqual([
      { role: "user", customType: undefined, text: "What is NVDA?" },
      { role: "assistant", customType: undefined, text: "NVDA closed at its last recorded price." },
    ]);
  });

  it("deduplicates only the assistant failure paired with an explicit failure card", () => {
    const failedAssistant = (): Message =>
      ({
        role: "assistant",
        content: [],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-5-mini",
        usage: usage(),
        stopReason: "error",
        errorMessage: "OpenAI API error (401): invalid_api_key",
        timestamp: Date.now(),
      }) as Message;
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("a1", failedAssistant()),
        {
          type: "custom_message",
          id: "cm1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-model-run-failed",
          content: "Chat could not authenticate the configured model key.",
        } as unknown as SessionEntry,
        messageEntry("u2", {
          role: "user",
          content: "second prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a2", failedAssistant()),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(
      events
        .filter(
          (event) =>
            event.type === "custom.message" && event.customType === "opencandle-model-run-failed",
        )
        .map((event) => (event.type === "custom.message" ? event.messageId : "")),
    ).toEqual(["cm1", "model-error-a2"]);
  });

  it("converts messages and paired tool calls into canonical events", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "quote NVDA",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_stock_quote",
              arguments: { symbol: "NVDA" },
            },
          ],
          api: "openai-responses",
          provider: "openai",
          model: "test",
          usage: usage(),
          stopReason: "tool_calls",
          timestamp: Date.now(),
        } as Message),
        messageEntry("t1", {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "get_stock_quote",
          content: [{ type: "text", text: "NVDA quote" }],
          details: {
            source: "ui",
            args: { symbol: "NVDA" },
            value: { symbol: "NVDA", price: 185 },
          },
          isError: false,
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.map((event) => event.type)).toEqual([
      "session.updated",
      "message.created",
      "message.completed",
      "message.created",
      "tool.started",
      "message.completed",
      "tool.completed",
    ]);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(events.find((event) => event.type === "tool.completed")).toMatchObject({
      toolCallId: "call-1",
      output: { source: "ui" },
    });
  });

  it("renders the original user text for workflow-transformed turns", () => {
    const events = sessionEntriesToChatEvents(
      [
        {
          type: "custom",
          id: "c1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-user-input",
          data: { original: "I own 200 ASTS shares. Worth selling covered calls?" },
        } as unknown as SessionEntry,
        messageEntry("u1", {
          role: "user",
          content: "Current date: 2026-06-12 Screen and rank options contracts for ASTS: ...",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const completed = events.find((event) => event.type === "message.completed");
    expect(completed).toMatchObject({
      content: [{ type: "text", text: "I own 200 ASTS shares. Worth selling covered calls?" }],
    });
    // The marker entry itself must not render as a separate message.
    expect(events.filter((event) => event.type === "message.created")).toHaveLength(1);
  });

  it("preserves a slash command persisted immediately before its workflow marker", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("original", "opencandle-user-input", {
          original: "/analyze MSFT",
          attachments: [],
        }),
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
          analystsTotal: 5,
        }),
        messageEntry("workflow-user-1", {
          role: "user",
          content: "Begin comprehensive analysis of MSFT.",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.completed",
        content: [{ type: "text", text: "/analyze MSFT" }],
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "custom.message",
        customType: "opencandle-workflow-step",
      }),
    );
  });

  it("adapts persisted workflow prompts into steps while preserving genuine user turns", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
          analystsTotal: 1,
        }),
        customEntry("original", "opencandle-user-input", {
          original: "Analyze NVDA",
        }),
        messageEntry("workflow-user-1", {
          role: "user",
          content: "Full valuation analyst prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-1", assistantMessage("Valuation output")),
        customEntry("analyst-1", "opencandle-analyst-step", {
          stage: "analyst_valuation",
          role: "valuation",
          parsed: true,
        }),
        messageEntry("workflow-user-2", {
          role: "user",
          content: "Full bear researcher prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-2", assistantMessage("Bear output")),
        customEntry("analyst-2", "opencandle-analyst-step", {
          stage: "debate_bear",
          side: "bear",
          parsed: true,
        }),
        messageEntry("workflow-user-3", {
          role: "user",
          content: "Full validation and synthesis prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-3", assistantMessage("Final synthesis")),
        customEntry("validation", "opencandle-validation", {
          passed: true,
          mismatches: [],
        }),
        customEntry("genuine-original", "opencandle-user-input", {
          original: "What is the biggest risk?",
        }),
        messageEntry("genuine-user", {
          role: "user",
          content: "What is the biggest risk?",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const userMessages = events.filter(
      (event) => event.type === "message.completed" && event.messageId.includes("user"),
    );
    expect(userMessages).toMatchObject([
      { content: [{ type: "text", text: "Analyze NVDA" }] },
      { content: [{ type: "text", text: "What is the biggest risk?" }] },
    ]);

    const workflowSteps = events.filter(
      (event) => event.type === "custom.message" && event.customType === "opencandle-workflow-step",
    );
    expect(workflowSteps).toMatchObject([
      {
        messageId: "workflow-step-workflow-user-1",
        content: [{ type: "text", text: "Full valuation analyst prompt" }],
        details: { label: "Valuation analyst", stage: "analyst_valuation", step: 1, total: 3 },
      },
      {
        messageId: "workflow-step-workflow-user-2",
        content: [{ type: "text", text: "Full bear researcher prompt" }],
        details: { label: "Bear researcher", stage: "debate_bear", step: 2, total: 3 },
      },
      {
        messageId: "workflow-step-workflow-user-3",
        content: [{ type: "text", text: "Full validation and synthesis prompt" }],
        details: { label: "Validation and synthesis", stage: "validation", step: 3, total: 3 },
      },
    ]);
  });

  it("keeps workflow format-retry prompts out of user bubbles", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
        }),
        customEntry("original", "opencandle-user-input", { original: "Analyze NVDA" }),
        messageEntry("workflow-user-1", {
          role: "user",
          content: "Full valuation analyst prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-1", assistantMessage("Incomplete output")),
        messageEntry("workflow-user-retry-1", {
          role: "user",
          content: "Return the exact required format",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-2", assistantMessage("Still incomplete")),
        messageEntry("workflow-user-retry-2", {
          role: "user",
          content: "Revise the prior response without new tools",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-3", assistantMessage("Structured output")),
        customEntry("analyst", "opencandle-analyst-step", {
          stage: "analyst_valuation",
          role: "valuation",
          parsed: true,
        }),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(
      events.filter(
        (event) =>
          event.type === "message.completed" && event.messageId.startsWith("workflow-user"),
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-workflow-step",
      ),
    ).toHaveLength(3);
  });

  it("closes the workflow group after terminal validation", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
        }),
        customEntry("original", "opencandle-user-input", { original: "Analyze NVDA" }),
        messageEntry("workflow-user-synthesis", {
          role: "user",
          content: "Synthesis prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-synthesis", assistantMessage("Synthesis output")),
        customEntry("validation", "opencandle-validation", { passed: true, mismatches: [] }),
        messageEntry("genuine-follow-up", {
          role: "user",
          content: "What is the biggest risk?",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(
      events.filter(
        (event) => event.type === "message.completed" && event.messageId === "genuine-follow-up",
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        (event) =>
          event.type === "custom.message" && event.messageId === "workflow-step-genuine-follow-up",
      ),
    ).toHaveLength(0);
  });

  it("closes a non-synthesis workflow group after its terminal completion marker", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("workflow", "opencandle-workflow", { workflow: "portfolio_builder" }),
        customEntry("original", "opencandle-user-input", { original: "Build a portfolio" }),
        messageEntry("workflow-user-final", {
          role: "user",
          content: "Present the final portfolio draft",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-final", assistantMessage("Portfolio output")),
        customEntry("workflow-complete", "opencandle-workflow-complete", {
          workflow: "portfolio_builder",
          status: "completed",
        }),
        messageEntry("genuine-follow-up", {
          role: "user",
          content: "What is the biggest risk?",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(
      events.filter(
        (event) => event.type === "message.completed" && event.messageId === "genuine-follow-up",
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        (event) =>
          event.type === "custom.message" && event.messageId === "workflow-step-genuine-follow-up",
      ),
    ).toHaveLength(0);
  });

  it("does not apply an analyst stage to earlier unclassified workflow prompts", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
        }),
        customEntry("original", "opencandle-user-input", { original: "Analyze NVDA" }),
        messageEntry("workflow-user-fetch", {
          role: "user",
          content: "Initial fetch prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-fetch", assistantMessage("Fetched facts")),
        messageEntry("workflow-user-analyst", {
          role: "user",
          content: "Valuation analyst prompt",
          timestamp: Date.now(),
        } as Message),
        messageEntry("assistant-analyst", assistantMessage("Analyst output")),
        customEntry("analyst", "opencandle-analyst-step", {
          stage: "analyst_valuation",
          role: "valuation",
          parsed: true,
        }),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const workflowSteps = events.filter(
      (event) => event.type === "custom.message" && event.customType === "opencandle-workflow-step",
    );
    expect(workflowSteps).toContainEqual(
      expect.objectContaining({
        messageId: "workflow-step-workflow-user-fetch",
        details: expect.objectContaining({ label: "Workflow step", stage: "workflow" }),
      }),
    );
    expect(workflowSteps).toContainEqual(
      expect.objectContaining({
        messageId: "workflow-step-workflow-user-analyst",
        details: expect.objectContaining({
          label: "Valuation analyst",
          stage: "analyst_valuation",
        }),
      }),
    );
  });

  it("surfaces original-input attachments beside the typed user text", () => {
    const events = sessionEntriesToChatEvents(
      [
        {
          type: "custom",
          id: "c1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-user-input",
          data: {
            original: "am I too concentrated?",
            attachments: [{ kind: "portfolio", label: "Portfolio" }],
          },
        } as unknown as SessionEntry,
        messageEntry("u1", {
          role: "user",
          content:
            "am I too concentrated?\n\n[Attached by user — portfolio]\nPortfolio lots:\n- ASTS",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const completed = events.find((event) => event.type === "message.completed");
    expect(completed).toMatchObject({
      content: [{ type: "text", text: "am I too concentrated?" }],
      attachments: [{ kind: "portfolio", label: "Portfolio" }],
    });
  });

  it("applies original-input attachments when the marker follows the accepted user message", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content:
            "am I too concentrated?\n\n[Attached by user — portfolio]\nPortfolio lots:\n- ASTS",
          timestamp: Date.now(),
        } as Message),
        {
          type: "custom",
          id: "c1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-user-input",
          data: {
            original: "am I too concentrated?",
            attachments: [{ kind: "portfolio", label: "Portfolio" }],
          },
        } as unknown as SessionEntry,
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const completed = events.find((event) => event.type === "message.completed");
    expect(completed).toMatchObject({
      content: [{ type: "text", text: "am I too concentrated?" }],
      attachments: [{ kind: "portfolio", label: "Portfolio" }],
    });
  });

  it("retries the user's own words when the original-input marker follows the message", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content:
            "am I too concentrated?\n\n[Attached by user — portfolio]\nPortfolio lots:\n- ASTS",
          timestamp: Date.now(),
        } as Message),
        customEntry("original", "opencandle-user-input", { original: "am I too concentrated?" }),
        messageEntry("a1", {
          role: "assistant",
          content: [],
          stopReason: "aborted",
          timestamp: Date.now(),
        } as unknown as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        customType: "opencandle-run-cancelled",
        details: expect.objectContaining({ prompt: "am I too concentrated?" }),
      }),
    );
  });

  it("does not expose an internal workflow prompt after a retroactive attachment marker", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content:
            "analyze this portfolio\n\n[Attached by user — portfolio]\nPortfolio lots:\n- ASTS",
          timestamp: Date.now(),
        } as Message),
        customEntry("original", "opencandle-user-input", {
          original: "analyze this portfolio",
          attachments: [{ kind: "portfolio", label: "Portfolio" }],
        }),
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
        }),
        messageEntry("workflow-user", {
          role: "user",
          content: "Internal analyst prompt",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.filter((event) => event.type === "message.created")).toHaveLength(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "custom.message",
        messageId: "workflow-step-workflow-user",
      }),
    );
  });

  it("preserves a slash command marker after an intervening custom entry", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("previous-user", {
          role: "user",
          content: "previous prompt",
          timestamp: Date.now(),
        } as Message),
        {
          type: "custom_message",
          id: "notice",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-model-setup",
          content: "Previous turn notice",
        } as unknown as SessionEntry,
        customEntry("original", "opencandle-user-input", { original: "/analyze MSFT" }),
        customEntry("workflow", "opencandle-workflow", {
          workflow: "comprehensive_analysis",
        }),
        messageEntry("workflow-user", {
          role: "user",
          content: "Internal analyst prompt",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.completed",
        messageId: "workflow-user",
        content: [{ type: "text", text: "/analyze MSFT" }],
      }),
    );
  });

  it("preserves visible custom messages as custom chat events", () => {
    const events = sessionEntriesToChatEvents(
      [
        {
          type: "custom_message",
          id: "setup-1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-model-setup",
          content: "Connect a model before chat can run.",
        } as unknown as SessionEntry,
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual({
      type: "custom.message",
      sessionId: "s1",
      messageId: "setup-1",
      customType: "opencandle-model-setup",
      content: [{ type: "text", text: "Connect a model before chat can run." }],
      seq: 2,
    });
    expect(events.some((event) => event.type === "message.created")).toBe(false);
  });

  it("rebuilds a chat whose session file holds a notice line with missing or non-text content", () => {
    const corruptNotice = (id: string, content: unknown) =>
      ({
        type: "custom_message",
        id,
        parentId: null,
        timestamp: new Date().toISOString(),
        customType: "Option quote notice",
        display: true,
        ...(content === undefined ? {} : { content }),
      }) as unknown as SessionEntry;

    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "Show options chain for AAPL",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", assistantMessage("Here is the chain.")),
        corruptNotice("missing", undefined),
        corruptNotice("number", 42),
        corruptNotice("bad-parts", [
          null,
          7,
          { type: "text", text: 3 },
          { type: "text", text: "ok" },
        ]),
        {
          type: "custom_message",
          id: "good",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "Evidence gap notice",
          content: [{ type: "text", text: "Risk check incomplete." }],
          display: true,
        } as unknown as SessionEntry,
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(transcriptOf(events)).toEqual([
      { role: "user", customType: undefined, text: "Show options chain for AAPL" },
      { role: "assistant", customType: undefined, text: "Here is the chain." },
      { role: "assistant", customType: "Option quote notice", text: "" },
      { role: "assistant", customType: "Option quote notice", text: "" },
      { role: "assistant", customType: "Option quote notice", text: "ok" },
      { role: "assistant", customType: "Evidence gap notice", text: "Risk check incomplete." },
    ]);
  });

  it("rebuilds a chat whose session file holds malformed message lines, with a placeholder for each", () => {
    const line = (id: string, message: unknown) =>
      ({
        type: "message",
        id,
        parentId: null,
        timestamp: new Date().toISOString(),
        ...(message === undefined ? {} : { message }),
      }) as unknown as SessionEntry;
    const toolCall = (id: string, name: string) =>
      messageEntry(`call-${id}`, {
        ...assistantMessage(""),
        content: [{ type: "toolCall", id, name, arguments: { symbol: "AAPL" } }],
        stopReason: "toolUse",
      } as Message);
    const toolResult = (id: string, name: string, content: unknown) =>
      line(`result-${id}`, {
        role: "toolResult",
        toolCallId: id,
        toolName: name,
        isError: false,
        timestamp: Date.now(),
        ...(content === undefined ? {} : { content }),
      });

    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "Quote AAPL",
          timestamp: Date.now(),
        } as Message),
        toolCall("quote-missing", "get_stock_quote"),
        toolResult("quote-missing", "get_stock_quote", undefined),
        toolCall("chain-missing", "get_option_chain"),
        toolResult("chain-missing", "get_option_chain", undefined),
        toolCall("quote-string", "get_stock_quote"),
        toolResult("quote-string", "get_stock_quote", "oops"),
        toolCall("chain-bad-parts", "get_option_chain"),
        toolResult("chain-bad-parts", "get_option_chain", [null, { type: "text", text: "Chain" }]),
        line("no-message", undefined),
        line("null-message", null),
        line("bad-assistant", {
          ...assistantMessage(""),
          content: [null, { type: "text", text: 3 }, { type: "text", text: "Done." }],
        }),
        line("bad-user", {
          role: "user",
          content: [null, 5, { type: "text", text: "Next" }],
          timestamp: Date.now(),
        }),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const unreadableResult = { message: "OpenCandle could not read this saved tool result." };
    const tools = [...reduceChatEvents(events).tools.values()].map((tool) => ({
      toolCallId: tool.toolCallId,
      status: tool.status,
      error: tool.error,
    }));
    expect(tools).toEqual([
      { toolCallId: "quote-missing", status: "failed", error: unreadableResult },
      { toolCallId: "chain-missing", status: "failed", error: unreadableResult },
      { toolCallId: "quote-string", status: "failed", error: unreadableResult },
      { toolCallId: "chain-bad-parts", status: "completed", error: undefined },
    ]);
    const unreadableMessage = {
      role: "assistant",
      customType: "Unreadable entry",
      text: "OpenCandle could not read this saved message.",
    };
    expect(transcriptOf(events).filter((message) => message.text !== "")).toEqual([
      { role: "user", customType: undefined, text: "Quote AAPL" },
      unreadableMessage,
      unreadableMessage,
      { role: "assistant", customType: undefined, text: "Done." },
      { role: "user", customType: undefined, text: "Next" },
    ]);
  });

  it("preserves final assistant prose after a normal Pi tool turn", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "Show options chain for AAPL",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_option_chain",
              arguments: { symbol: "AAPL" },
            },
          ],
          api: "google-generative-ai",
          provider: "google",
          model: "test",
          usage: usage(),
          stopReason: "toolUse",
          timestamp: Date.now(),
        } as Message),
        messageEntry("t1", {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "get_option_chain",
          content: [{ type: "text", text: "AAPL options chain" }],
          details: {
            symbol: "AAPL",
            underlyingPrice: 293.32,
            calls: [],
            puts: [],
          },
          isError: false,
          timestamp: Date.now(),
        } as Message),
        messageEntry("a2", {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "AAPL has near-dated options available around the current spot price.",
            },
          ],
          api: "google-generative-ai",
          provider: "google",
          model: "test",
          usage: usage(),
          stopReason: "stop",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.map((event) => event.type)).toEqual([
      "session.updated",
      "message.created",
      "message.completed",
      "message.created",
      "tool.started",
      "message.completed",
      "tool.completed",
      "message.created",
      "message.completed",
    ]);
    expect(events.find((event) => event.type === "tool.completed")).toMatchObject({
      toolCallId: "call-1",
      output: {
        details: {
          symbol: "AAPL",
          underlyingPrice: 293.32,
        },
      },
    });
    expect(events.at(-1)).toMatchObject({
      type: "message.completed",
      content: [
        {
          type: "text",
          text: "AAPL has near-dated options available around the current spot price.",
        },
      ],
    });
  });

  it("creates synthetic tool start events for orphan UI tool results", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("t1", {
          role: "toolResult",
          toolCallId: "ui-call-1",
          toolName: "get_option_chain",
          content: [{ type: "text", text: "chain" }],
          details: { source: "ui", args: { symbol: "NVDA" } },
          isError: false,
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1" },
    );

    expect(events.map((event) => event.type)).toEqual([
      "session.updated",
      "tool.started",
      "tool.completed",
    ]);
    expect(events[1]).toMatchObject({
      type: "tool.started",
      name: "get_option_chain",
      input: { symbol: "NVDA" },
    });
  });

  it("marks assistant tool calls without persisted results as interrupted", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "quote BTC",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_crypto_price",
              arguments: { id: "bitcoin" },
            },
          ],
          api: "google-generative-ai",
          provider: "google",
          model: "test",
          usage: usage(),
          stopReason: "toolUse",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.map((event) => event.type)).toEqual([
      "session.updated",
      "message.created",
      "message.completed",
      "message.created",
      "tool.started",
      "message.completed",
      "tool.failed",
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "tool.failed",
      toolCallId: "call-1",
      error: {
        message:
          "Tool call did not finish. The run may have been interrupted before OpenCandle received a tool result.",
      },
    });
  });

  it("can preserve unresolved tool calls while a live run is active", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("a1", {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "get_crypto_price",
              arguments: { id: "bitcoin" },
            },
          ],
          api: "google-generative-ai",
          provider: "google",
          model: "test",
          usage: usage(),
          stopReason: "toolUse",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", markUnresolvedToolCalls: false },
    );

    expect(events.map((event) => event.type)).toEqual([
      "session.updated",
      "message.created",
      "tool.started",
      "message.completed",
    ]);
  });

  it("preserves large multi-symbol OHLCV details through adaptation and reduction", () => {
    const bars = (offset: number) =>
      Array.from({ length: 100 }, (_, index) => ({
        date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
        timestamp: Math.floor(Date.UTC(2026, 0, index + 1) / 1_000),
        open: offset + index,
        high: offset + index + 2,
        low: offset + index - 2,
        close: offset + index + 1,
        volume: 1_000_000 + index,
      }));
    const details = {
      range: "1y",
      interval: "1d",
      baseDate: "2026-01-01",
      series: [
        {
          symbol: "AAPL",
          bars: bars(100),
          indexed: Array.from({ length: 100 }, (_, i) => 100 + i),
        },
        {
          symbol: "MSFT",
          bars: bars(200),
          indexed: Array.from({ length: 100 }, (_, i) => 100 + i / 2),
        },
      ],
      unavailableSymbols: [],
      freshness: {
        fetchedAt: "2026-04-10T00:00:00.000Z",
        providerDataAt: "2026-04-10T00:00:00.000Z",
        providerDataDate: "2026-04-10",
        cacheStatus: "live",
        marketSession: "closed_after_hours",
        isStaleForSession: false,
      },
    };
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("large-details", {
          role: "toolResult",
          toolCallId: "call-large-details",
          toolName: "get_price_comparison",
          content: [{ type: "text", text: "comparison" }],
          details,
          isError: false,
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );
    const state = reduceChatEvents(events);
    const output = [...state.tools.values()].find(
      (tool) => tool.id === "call-large-details",
    )?.output;

    expect(output?.details).toEqual(details);
  });

  it("surfaces a durable cancelled turn with the original prompt before the stopped notice", () => {
    const events = sessionEntriesToChatEvents(
      [customEntry("cancel-1", "opencandle-run-cancelled", { text: "hold then stop" })],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toEqual([
      expect.objectContaining({ type: "session.updated", seq: 1 }),
      {
        type: "message.created",
        sessionId: "s1",
        messageId: "cancelled-user-cancel-1",
        role: "user",
        seq: 2,
      },
      {
        type: "message.completed",
        sessionId: "s1",
        messageId: "cancelled-user-cancel-1",
        content: [{ type: "text", text: "hold then stop" }],
        seq: 3,
      },
      {
        type: "custom.message",
        sessionId: "s1",
        messageId: "cancel-1",
        customType: "opencandle-run-cancelled",
        content: [{ type: "text", text: "Run stopped before it produced an answer." }],
        details: { text: "hold then stop", prompt: "hold then stop" },
        seq: 4,
      },
    ]);
    const userMessages = events.filter(
      (event) => event.type === "message.created" && event.role === "user",
    );
    expect(userMessages).toHaveLength(1);
  });

  it("renders a Stop mid answer stream as a stopped turn that keeps the partial answer", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", {
          role: "user",
          content: "Stream the NVDA answer",
          timestamp: Date.now(),
        } as Message),
        messageEntry("a1", {
          ...assistantMessage("NVDA is trading"),
          stopReason: "aborted",
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "message.completed",
        messageId: "a1",
        content: [{ type: "text", text: "NVDA is trading" }],
      }),
    );
    const stopped = events.filter(
      (event) => event.type === "custom.message" && event.customType === "opencandle-run-cancelled",
    );
    expect(stopped).toEqual([
      expect.objectContaining({
        messageId: "stopped-a1",
        content: [{ type: "text", text: "Run stopped before it finished its answer." }],
        details: { reason: "aborted", prompt: "Stream the NVDA answer" },
      }),
    ]);
    // The stopped notice follows the partial answer.
    expect(events.indexOf(stopped[0]!)).toBeGreaterThan(
      events.findIndex((event) => event.type === "message.completed" && event.messageId === "a1"),
    );
    // Stopping is not a model failure.
    expect(
      events.some(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-model-run-failed",
      ),
    ).toBe(false);
  });

  it("renders an aborted turn whose persisted content is missing as stopped only", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "hold", timestamp: Date.now() } as Message),
        messageEntry("a1", {
          ...assistantMessage(""),
          content: undefined,
          stopReason: "aborted",
        } as unknown as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.some((event) => "messageId" in event && event.messageId === "a1")).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "custom.message",
        messageId: "stopped-a1",
        customType: "opencandle-run-cancelled",
        content: [{ type: "text", text: "Run stopped before it produced an answer." }],
      }),
    );
  });

  it("renders an aborted turn with no answer text as stopped without an empty bubble", () => {
    const events = sessionEntriesToChatEvents(
      [
        messageEntry("u1", { role: "user", content: "hold", timestamp: Date.now() } as Message),
        messageEntry("a1", {
          ...assistantMessage(""),
          content: [],
          stopReason: "aborted",
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    expect(events.some((event) => "messageId" in event && event.messageId === "a1")).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "custom.message",
        messageId: "stopped-a1",
        customType: "opencandle-run-cancelled",
        content: [{ type: "text", text: "Run stopped before it produced an answer." }],
        details: { reason: "aborted", prompt: "hold" },
      }),
    );
  });

  describe("Stop during a tool call", () => {
    const abortedAfterTool = (id: string) =>
      messageEntry(id, {
        ...assistantMessage(""),
        content: [],
        stopReason: "error",
        errorMessage: "This operation was aborted",
      } as Message);
    const toolUse = (id: string, toolCallId: string, name: string) =>
      messageEntry(id, {
        ...assistantMessage(""),
        content: [{ type: "toolCall", id: toolCallId, name, arguments: { symbol: "AAPL" } }],
        stopReason: "toolUse",
      } as Message);
    const toolResult = (id: string, toolCallId: string, name: string) =>
      messageEntry(id, {
        role: "toolResult",
        toolCallId,
        toolName: name,
        content: [{ type: "text", text: "AAPL: $189.42" }],
        isError: false,
        timestamp: Date.now(),
      } as Message);
    const modelFailures = (events: ReturnType<typeof sessionEntriesToChatEvents>) =>
      events.filter(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-model-run-failed",
      );
    const stoppedNotices = (events: ReturnType<typeof sessionEntriesToChatEvents>) =>
      events.filter(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-run-cancelled",
      );

    it("renders a user-stopped /analyze run whose next model call errored as Stopped", () => {
      const events = sessionEntriesToChatEvents(
        [
          customEntry("in-1", "opencandle-user-input", { original: "/analyze AAPL" }),
          customEntry("wf-1", "opencandle-workflow", { workflow: "comprehensive_analysis" }),
          messageEntry("u1", {
            role: "user",
            content: "Begin comprehensive analysis of AAPL.",
            timestamp: Date.now(),
          } as Message),
          toolUse("a1", "call-1", "get_stock_quote"),
          customEntry("wf-ev", "opencandle-workflow-event", {
            eventType: "workflow_interrupted",
            reason: "stopped",
          }),
          customEntry("wf-done", "opencandle-workflow-complete", {
            workflow: "comprehensive_analysis",
            status: "failed",
            reason: "stopped",
          }),
          toolResult("t1", "call-1", "get_stock_quote"),
          abortedAfterTool("a2"),
          customEntry("stop-1", "opencandle-run-stopped", {
            actionId: "chat-1",
            prompt: "/analyze AAPL",
            assistantEntryIds: ["a2"],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(modelFailures(events)).toEqual([]);
      expect(stoppedNotices(events)).toEqual([
        expect.objectContaining({
          messageId: "stopped-a2",
          content: [{ type: "text", text: "Run stopped before it produced an answer." }],
          details: { reason: "aborted", prompt: "/analyze AAPL" },
        }),
      ]);
    });

    it("renders a user-stopped plain agent run (ask_user tool) as Stopped", () => {
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", {
            role: "user",
            content: "What is the social media sentiment on AAPL?",
            timestamp: Date.now(),
          } as Message),
          toolUse("a1", "call-1", "get_sentiment_summary"),
          toolResult("t1", "call-1", "get_sentiment_summary"),
          abortedAfterTool("a2"),
          customEntry("stop-1", "opencandle-run-stopped", {
            actionId: "chat-1",
            prompt: "What is the social media sentiment on AAPL?",
            assistantEntryIds: ["a2"],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(modelFailures(events)).toEqual([]);
      expect(stoppedNotices(events)).toEqual([
        expect.objectContaining({
          messageId: "stopped-a2",
          details: { reason: "aborted", prompt: "What is the social media sentiment on AAPL?" },
        }),
      ]);
    });

    it("renders a Stop that landed while a workflow was idle between steps as Stopped", () => {
      // Every tool returned and the step's reply finished; the Stop retired
      // the workflow before its next prompt, so no aborted reply exists.
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", {
            role: "user",
            content: "Compare these assets side by side: AAPL, MSFT",
            timestamp: Date.now(),
          } as Message),
          toolUse("a1", "call-1", "get_stock_quote"),
          toolResult("t1", "call-1", "get_stock_quote"),
          messageEntry("a2", assistantMessage("Fetched the comparison data.")),
          customEntry("stop-1", "opencandle-run-stopped", {
            actionId: "chat-1",
            prompt: "Compare AAPL and MSFT",
            assistantEntryIds: [],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(stoppedNotices(events)).toEqual([
        expect.objectContaining({
          messageId: "stopped-stop-1",
          details: { reason: "stopped", prompt: "Compare AAPL and MSFT" },
        }),
      ]);
    });

    it("does not add a second Stopped notice when the turn already shows one", () => {
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", {
            role: "user",
            content: "What is AAPL trading at?",
            timestamp: Date.now(),
          } as Message),
          messageEntry("a1", {
            ...assistantMessage(""),
            content: [],
            stopReason: "aborted",
          } as Message),
          customEntry("stop-1", "opencandle-run-stopped", {
            actionId: "chat-1",
            prompt: "What is AAPL trading at?",
            assistantEntryIds: [],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(stoppedNotices(events)).toHaveLength(1);
    });

    it("keeps an abort-shaped error with no recorded Stop as a model failure", () => {
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", {
            role: "user",
            content: "What is AAPL trading at?",
            timestamp: Date.now(),
          } as Message),
          toolUse("a1", "call-1", "get_stock_quote"),
          toolResult("t1", "call-1", "get_stock_quote"),
          abortedAfterTool("a2"),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(stoppedNotices(events)).toEqual([]);
      expect(modelFailures(events)).toEqual([
        expect.objectContaining({
          content: [{ type: "text", text: "This operation was aborted" }],
          details: expect.objectContaining({ reason: "model_error" }),
        }),
      ]);
    });

    it("keeps a genuine model error in a stopped run as a model failure", () => {
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", {
            role: "user",
            content: "What is AAPL trading at?",
            timestamp: Date.now(),
          } as Message),
          messageEntry("a1", {
            ...assistantMessage(""),
            content: [],
            stopReason: "error",
            errorMessage: "401 Unauthorized: invalid API key",
          } as Message),
          customEntry("stop-1", "opencandle-run-stopped", {
            actionId: "chat-1",
            prompt: "What is AAPL trading at?",
            assistantEntryIds: ["a1"],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(stoppedNotices(events)).toEqual([]);
      expect(modelFailures(events)).toHaveLength(1);
    });

    it("does not reclassify an earlier turn's abort error when a later run is stopped", () => {
      const events = sessionEntriesToChatEvents(
        [
          messageEntry("u1", { role: "user", content: "first", timestamp: Date.now() } as Message),
          abortedAfterTool("a1"),
          customEntry("cancel-1", "opencandle-run-cancelled", { text: "second" }),
          customEntry("stop-2", "opencandle-run-stopped", {
            actionId: "chat-2",
            prompt: "second",
            assistantEntryIds: [],
          }),
        ],
        { sessionId: "s1", startSeq: 1 },
      );

      expect(modelFailures(events)).toHaveLength(1);
      expect(stoppedNotices(events).map((event) => event.messageId)).toEqual(["cancel-1"]);
    });
  });

  it("does not derive a user bubble when the cancelled marker has no text", () => {
    const events = sessionEntriesToChatEvents(
      [customEntry("cancel-2", "opencandle-run-cancelled", {})],
      { sessionId: "s1", startSeq: 1 },
    );
    expect(
      events.filter((event) => event.type === "message.created" && event.role === "user"),
    ).toHaveLength(0);
  });

  it("replays an attachment-bearing cancelled turn from the original input, then a plain turn with no leak", () => {
    const events = sessionEntriesToChatEvents(
      [
        customEntry("original-cancel", "opencandle-user-input", {
          original: "am I too concentrated?",
          attachments: [{ kind: "portfolio", label: "Portfolio" }],
        }),
        customEntry("cancel-3", "opencandle-run-cancelled", {
          // The marker stores the expanded workflow prompt, not the user's words.
          text: "Current date: 2026-07-15 Analyze the attached portfolio for concentration risk...",
        }),
        messageEntry("plain-user", {
          role: "user",
          content: "What is NVDA trading at?",
          timestamp: Date.now(),
        } as Message),
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const userMessages = events.filter(
      (event) => event.type === "message.created" && event.role === "user",
    );
    expect(userMessages.map((event) => event.messageId)).toEqual([
      "cancelled-user-cancel-3",
      "plain-user",
    ]);

    const cancelled = events.find(
      (event) =>
        event.type === "message.completed" && event.messageId === "cancelled-user-cancel-3",
    );
    expect(cancelled).toMatchObject({
      content: [{ type: "text", text: "am I too concentrated?" }],
      attachments: [{ kind: "portfolio", label: "Portfolio" }],
    });
    // Retry on the stopped turn re-sends the user's own words, not the
    // expanded workflow prompt the marker stores.
    expect(
      events.find(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-run-cancelled",
      ),
    ).toMatchObject({ details: { prompt: "am I too concentrated?" } });

    const plain = events.find(
      (event) => event.type === "message.completed" && event.messageId === "plain-user",
    );
    expect(plain).toMatchObject({
      content: [{ type: "text", text: "What is NVDA trading at?" }],
    });
    expect(plain).not.toHaveProperty("attachments");
  });
});

function messageEntry(id: string, message: Message): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    message,
  } as SessionEntry;
}

function customEntry(id: string, customType: string, data: Record<string, unknown>): SessionEntry {
  return {
    type: "custom",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    customType,
    data,
  } as unknown as SessionEntry;
}

function assistantMessage(text: string): Message {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "test",
    usage: usage(),
    stopReason: "stop",
    timestamp: Date.now(),
  } as Message;
}

// An empty `stop` reply whose input exceeded the model's context window: the
// #300 guard leaves it as a stop so Pi can compact.
function silentOverflowReply(): Message {
  return {
    ...assistantMessage(""),
    content: [],
    usage: { ...usage(), input: 1_048_600, totalTokens: 1_048_600 },
  } as Message;
}

// Shape of the entry Pi's SessionManager.appendCompaction writes.
function compactionEntry(id: string, firstKeptEntryId: string): SessionEntry {
  return {
    type: "compaction",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    summary: "## Goal\nSummary of the earlier chat.",
    firstKeptEntryId,
    tokensBefore: 1_048_600,
    details: { readFiles: [], modifiedFiles: [] },
    fromHook: false,
  } as unknown as SessionEntry;
}

function transcriptOf(events: ReturnType<typeof sessionEntriesToChatEvents>) {
  return reduceChatEvents(events).messages.map((message) => ({
    role: message.role,
    customType: message.customType,
    text: message.text,
  }));
}

function usage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

describe("custom message details", () => {
  it("passes entry details through to the custom.message event", () => {
    const events = sessionEntriesToChatEvents(
      [
        {
          type: "custom_message",
          id: "cm1",
          parentId: null,
          timestamp: new Date().toISOString(),
          customType: "opencandle-model-run-failed",
          content: "Chat could not authenticate the configured model key.",
          details: { source: "gui", reason: "model_auth", prompt: "quote NVDA" },
        } as unknown as SessionEntry,
      ],
      { sessionId: "s1", startSeq: 1 },
    );

    const custom = events.find((event) => event.type === "custom.message");
    expect(custom).toMatchObject({
      customType: "opencandle-model-run-failed",
      details: { source: "gui", reason: "model_auth", prompt: "quote NVDA" },
    });
  });
});

describe("provider retry failures", () => {
  it("shows one terminal failure after automatic provider retries in a user turn", () => {
    const entries = [
      messageEntry("user", {
        role: "user",
        content: "Research this",
        timestamp: Date.now(),
      } as Message),
      ...[1, 2, 3, 4].map((attempt) =>
        messageEntry(`error-${attempt}`, {
          ...assistantMessage(""),
          stopReason: "error",
          errorMessage: "Provider timed out",
        } as Message),
      ),
    ];
    const events = sessionEntriesToChatEvents(entries, { sessionId: "retry-session" });
    expect(
      events.filter(
        (event) =>
          event.type === "custom.message" && event.customType === "opencandle-model-run-failed",
      ),
    ).toEqual([
      expect.objectContaining({
        messageId: "model-error-error-4",
        details: expect.objectContaining({ prompt: "Research this" }),
      }),
    ]);
  });
});
