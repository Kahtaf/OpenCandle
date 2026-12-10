import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  isContextOverflow,
} from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

const guardedRuntimes = new WeakSet<ModelRuntime>();

export const EMPTY_ASSISTANT_RESPONSE_MESSAGE =
  "Model response ended without visible text or tool calls.";

export function guardModelRuntimeAssistantResponses(runtime: ModelRuntime): void {
  if (guardedRuntimes.has(runtime)) return;
  const streamSimple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    let latest: AssistantMessage | undefined;
    void (async () => {
      try {
        const source = streamSimple(model, context, options);
        for await (const event of source) {
          if (event.type === "done") latest = event.message;
          else if (event.type === "error") latest = event.error;
          else {
            latest = event.partial;
            stream.push(event);
          }
        }
        const original = await source.result();
        const message = normalizeResponse(original, model.contextWindow);
        if (message.stopReason === "error" || message.stopReason === "aborted") {
          stream.push({ type: "error", reason: message.stopReason, error: message });
        } else {
          const reason = message.stopReason === "pending" ? "stop" : message.stopReason;
          stream.push({ type: "done", reason, message });
        }
        stream.end(message);
      } catch (error) {
        const message: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          timestamp: Date.now(),
          ...latest,
          stopReason: options?.signal?.aborted ? "aborted" : "error",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
        stream.push({
          type: "error",
          reason: message.stopReason === "aborted" ? "aborted" : "error",
          error: message,
        });
        stream.end(message);
      }
    })();
    return stream;
  };
  guardedRuntimes.add(runtime);
}

/** A completed reply with no visible text and no tool call. */
export function isEmptyAssistantStop(message: AssistantMessage): boolean {
  return (
    message.stopReason === "stop" &&
    !message.errorMessage &&
    !message.content.some(
      (block) =>
        block.type === "toolCall" || (block.type === "text" && block.text.trim().length > 0),
    )
  );
}

// A silent context overflow stays a plain stop so Pi compacts the session;
// registerOverflowRetry then asks the question again once.
function normalizeResponse(message: AssistantMessage, contextWindow: number): AssistantMessage {
  if (!isEmptyAssistantStop(message) || isContextOverflow(message, contextWindow)) return message;

  return {
    ...message,
    stopReason: "error",
    errorMessage: EMPTY_ASSISTANT_RESPONSE_MESSAGE,
    diagnostics: [
      ...(message.diagnostics ?? []),
      {
        type: "opencandle.empty_assistant_response",
        timestamp: Date.now(),
        details: { originalStopReason: "stop" },
      },
    ],
  };
}
