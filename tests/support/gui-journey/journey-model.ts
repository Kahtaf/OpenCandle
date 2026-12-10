import type {
  ModelChatRequest,
  ModelScriptedReply,
} from "../../helpers/deterministic-model-server.js";

/**
 * Fixture-scripted model responses for the deterministic GUI journeys.
 *
 * These replies are synthesized at the transport boundary. They prove that the
 * real GUI/server/tool/session stack transports prompts, tool results, and
 * persisted events correctly; they are not evidence of model intelligence.
 */

export const QUOTE_PROMPT = "What is AAPL trading at?";
export const SECOND_PROMPT = "What is MSFT trading at?";
export const PREFERENCE_PROMPT = "I am an aggressive investor with a long time horizon.";
export const ASK_USER_PROMPT = "Ask me which horizon I want and then give the plan.";
/**
 * Opens an ask_user question; once Stop cancels it, the follow-up model
 * request fails with an abort-shaped error. Pi normalizes the cancelled
 * request to stopReason "aborted" after a Stop during a tool call.
 */
export const ASK_USER_STOP_PROMPT = "Ask me which horizon I want, unless I press Stop first.";
/** Holds the router model response so the run is active before the router settles. */
export const CANCEL_PROMPT = "Hold the NVDA router while I think about it.";
/** Holds the native Pi answer stream (the main-agent text after the tool result). */
export const STREAM_HOLD_PROMPT = "Stream the NVDA answer slowly while I watch.";
/** The router and model respond quickly; the real quote tool fetch is held. */
export const TOOL_HOLD_PROMPT = "Hold the NVDA tool while I think about it.";
/**
 * Dispatches the multi-step compare workflow. Its first step fetches the AAPL
 * quote; the model request that follows the tool result can be held so Stop
 * lands between workflow steps, after every executed tool has a result.
 */
export const COMPARE_HOLD_PROMPT = "Compare AAPL and MSFT side by side for me.";
/** Stopped during run setup, before the prompt reached the agent. */
export const SETUP_STOP_PROMPT = "What is MSFT trading at before I change my mind?";
/** The main-agent model call fails with a non-retryable provider error. */
export const MODEL_FAILURE_PROMPT = "Answer about NVDA on a model this key cannot call.";
/** The compare workflow's final (second) step answer. */
export const COMPARE_VERDICT_TEXT =
  "Comparison verdict: AAPL at $189.42 versus MSFT in this fixture comparison.";
/** Builds up chat history so Pi's compaction has an earlier turn to summarize. */
export const OVERFLOW_SETUP_PROMPT = "Explain diversification before this chat grows long.";
export const OVERFLOW_SETUP_ANSWER = Array.from(
  { length: 16 },
  () => "Diversification spreads risk across many holdings so one loss hurts less.",
).join(" ");
/** Its first model reply is a silent context overflow: an empty STOP over the window. */
export const OVERFLOW_PROMPT = "Explain rebalancing now that this chat is long.";
export const OVERFLOW_ANSWER = "Rebalancing brings a portfolio back to its target weights.";
/** Prompt tokens above the fixture model's 8192-token context window. */
const OVERFLOW_PROMPT_TOKENS = 9000;
const COMPARE_FETCH_STEP_MARKER = "Compare these assets side by side";
const COMPARE_PRESENT_STEP_MARKER = "Now present the side-by-side comparison";

const AS_OF = "2026-07-15T20:00:00.000Z";

const QUOTE_VALUES: Record<string, number> = { AAPL: 189.42, MSFT: 512.34, NVDA: 185.25 };

export interface HoldGate {
  /** Resolves only after release() is called. */
  wait(): Promise<void>;
  release(): void;
  /** How many model requests actually waited on this gate. */
  readonly waitCount: number;
}

export function createHoldGate(): HoldGate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waitCount = 0;
  return {
    wait() {
      waitCount += 1;
      return promise;
    },
    release: () => release(),
    get waitCount() {
      return waitCount;
    },
  };
}

export function createJourneyModelScript(
  gates: {
    routerHold?: HoldGate;
    answerHold?: HoldGate;
    /** Holds the compare workflow's model request that follows its tool result. */
    compareHold?: HoldGate;
    compareHoldActive?: () => boolean;
    /** Holds Pi's compaction summary request. */
    summaryHold?: HoldGate;
    /** Whether a model request after the first for OVERFLOW_PROMPT overflows too. */
    overflowAgain?: () => boolean;
  } = {},
) {
  const { routerHold, answerHold, compareHold, compareHoldActive, summaryHold, overflowAgain } =
    gates;
  let overflowAttempts = 0;
  const script = async (request: ModelChatRequest): Promise<ModelScriptedReply> => {
    const flat = JSON.stringify(request.messages);

    if (flat.includes("context summarization assistant")) {
      if (summaryHold) await summaryHold.wait();
      return { kind: "text", text: "## Goal\nThe user is learning about portfolio risk." };
    }

    if (flat.includes("routing agent")) {
      const turn = currentTurnText(request);
      if (turn.includes("Hold the NVDA router")) {
        // Early-Stop probe: the router response never settles, so the run is
        // genuinely active when the test presses Stop.
        if (routerHold) await routerHold.wait();
      }
      return { kind: "text", text: JSON.stringify(routerOutputFor(turn)) };
    }

    if (flat.includes("Write a 4-8 word title")) {
      const turn = latestUserText(request) ?? "";
      return { kind: "text", text: titleForPrompt(turn) };
    }

    const lastUserText = latestUserText(request) ?? "";
    if (lastUserText.includes(OVERFLOW_SETUP_PROMPT)) {
      // Real usage, well inside the window, so Pi does not compact yet.
      return { kind: "text", text: OVERFLOW_SETUP_ANSWER, promptTokens: 500 };
    }
    if (lastUserText.includes(OVERFLOW_PROMPT)) {
      overflowAttempts += 1;
      if (overflowAttempts === 1 || overflowAgain?.()) {
        return { kind: "text", text: "", promptTokens: OVERFLOW_PROMPT_TOKENS };
      }
      return { kind: "text", text: OVERFLOW_ANSWER };
    }
    if (lastUserText.includes(MODEL_FAILURE_PROMPT)) {
      return {
        kind: "error",
        message: "404 The model does not exist or you do not have access to it.",
      };
    }
    if (lastUserText.includes(COMPARE_PRESENT_STEP_MARKER)) {
      return { kind: "text", text: COMPARE_VERDICT_TEXT };
    }
    // Only this turn's tool results count: an earlier stopped turn in the same
    // session can leave a tool result in history.
    const hasToolResult = currentTurnMessages(request).some((message) => message.role === "tool");
    if (!hasToolResult) {
      if (lastUserText.includes("Ask me which horizon")) {
        return {
          kind: "tool_call",
          id: "call-ask-user",
          name: "ask_user",
          arguments: {
            question: "Which horizon should the plan target?",
            question_type: "select",
            options: ["1 month", "1 year"],
            reason: "The plan depends on the horizon.",
          },
        };
      }
      const symbol = symbolForPrompt(lastUserText) ?? "AAPL";
      return {
        kind: "tool_call",
        id: "call-gui-quote",
        name: "get_stock_quote",
        arguments: { symbol },
      };
    }

    const toolText = toolResultText(request);
    if (lastUserText.includes(COMPARE_FETCH_STEP_MARKER)) {
      // Between workflow steps: every executed tool already has its result.
      if (compareHold && compareHoldActive?.()) await compareHold.wait();
      return { kind: "text", text: "Fetched the comparison data for AAPL and MSFT." };
    }
    if (lastUserText.includes("unless I press Stop") && toolText.includes("User cancelled")) {
      return { kind: "error", message: "This operation was aborted" };
    }
    if (toolText.includes("User answered:")) {
      const answer = toolText.split("User answered:")[1]?.trim() ?? "";
      return {
        kind: "text",
        text: `Plan for a ${answer} horizon: keep a diversified core and rebalance each quarter.`,
      };
    }
    for (const [symbol, price] of Object.entries(QUOTE_VALUES)) {
      if (toolText.includes(price.toFixed(2))) {
        const text = `${symbol} is trading at $${price.toFixed(2)} as of ${AS_OF}.`;
        // Native Pi answer stream hold: the main-agent text that follows the
        // real tool result. The first half of this answer flushes, then the
        // stream pauses, so Stop lands on the answer stream itself rather than
        // on the router response.
        if (symbol === "NVDA" && lastUserText.includes("Stream the NVDA answer")) {
          return { kind: "text", text, pause: answerHold?.wait() };
        }
        return { kind: "text", text };
      }
    }
    return {
      kind: "text",
      text: "The quote provider is unavailable; no price can be confirmed.",
    };
  };
  return script;
}

function routerOutputFor(turn: string): Record<string, unknown> {
  if (turn.includes("Compare AAPL and MSFT")) {
    return {
      routeKind: "workflow_dispatch",
      workflow: "compare_assets",
      entities: { symbols: ["AAPL", "MSFT"] },
      slots: {},
      preference_updates: [],
      missing_required: [],
      tool_bundles: [],
      diagnostics: [],
      reasoning: "Compare the requested assets.",
    };
  }
  if (turn.includes("aggressive investor")) {
    return {
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      entities: { symbols: [] },
      slots: {},
      preference_updates: [
        { key: "risk_profile", value: "aggressive", confidence: "high", source: "inferred" },
      ],
      missing_required: [],
      tool_bundles: [],
      diagnostics: [],
      reasoning: "Stable disposition stated in the turn.",
    };
  }
  const symbol = symbolForPrompt(turn);
  return {
    routeKind: "agent_task",
    workflow: "general_finance_qa",
    entities: { symbols: symbol ? [symbol] : [] },
    slots: {},
    preference_updates: [],
    missing_required: [],
    tool_bundles: symbol ? ["core_market"] : [],
    diagnostics: [],
    reasoning: "Simple request routed to the main agent.",
  };
}

function symbolForPrompt(text: string): string | undefined {
  for (const symbol of ["AAPL", "MSFT", "NVDA"]) {
    if (text.includes(symbol)) return symbol;
  }
  return undefined;
}

function titleForPrompt(text: string): string {
  if (text.includes("Compare AAPL and MSFT")) return "AAPL MSFT compare probe";
  if (text.includes("AAPL")) return "AAPL quote journey";
  if (text.includes("MSFT")) return "MSFT quote journey";
  if (text.includes("aggressive")) return "Aggressive investor profile";
  if (text.includes("unless I press Stop")) return "Horizon stop probe";
  if (text.includes("Ask me which horizon")) return "Horizon plan";
  if (text.includes("Hold the NVDA router")) return "NVDA router hold probe";
  if (text.includes("Stream the NVDA answer")) return "NVDA answer hold probe";
  if (text.includes("Hold the NVDA tool")) return "NVDA tool hold probe";
  return "GUI journey session";
}

function currentTurnText(request: ModelChatRequest): string {
  const flat = request.messages.map(messageText).join("\n");
  const marker = "--- CURRENT TURN ---";
  const index = flat.lastIndexOf(marker);
  return index === -1 ? flat : flat.slice(index + marker.length).trim();
}

function latestUserText(request: ModelChatRequest): string | undefined {
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message = request.messages[index];
    if (message?.role === "user") {
      const text = messageText(message);
      if (text) return text;
    }
  }
  return undefined;
}

function currentTurnMessages(request: ModelChatRequest): ModelChatRequest["messages"] {
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    if (request.messages[index]?.role === "user") return request.messages.slice(index + 1);
  }
  return request.messages;
}

function toolResultText(request: ModelChatRequest): string {
  return currentTurnMessages(request)
    .filter((message) => message.role === "tool")
    .map((message) => messageText(message))
    .join("\n");
}

/** Pi sends user turns as blocks (`[{type:"text",text}]`) and router prompts as plain strings. */
function messageText(message: ModelChatRequest["messages"][number]): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .flatMap((block) =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
          ? [(block as { text: string }).text]
          : [],
      )
      .join("");
  }
  return "";
}
