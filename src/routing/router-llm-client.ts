import type { Api, Model, Usage } from "@earendil-works/pi-ai";
import type { RouterLlmClient } from "./router-types.js";

/** Pi usage-entry kinds for calls made through this client, which run outside the agent's messages. */
export const ROUTER_USAGE_KIND = "router";
export const SESSION_TITLE_USAGE_KIND = "session_title";

export type PiModelCompletion = typeof import("@earendil-works/pi-ai/compat").completeSimple;
type CompleteSimpleResponse = Awaited<ReturnType<PiModelCompletion>>;

const defaultPiModelCompletion: PiModelCompletion = async (...args) => {
  const { completeSimple } = await import("@earendil-works/pi-ai/compat");
  return completeSimple(...args);
};

/**
 * Build a router LLM client backed by pi-ai's `completeSimple`. The client
 * is intentionally thin: prompt in, raw text out. Schema validation and
 * retry logic live in `router.ts`.
 *
 * Zero tools are passed — the router operates on text alone. Temperature
 * is pinned low for structured-output stability.
 *
 * Router calls run outside the agent's own messages, so their usage is not in
 * the session's totals; `onUsage` receives each response's usage so the
 * caller can record it.
 */
export function createPiAiRouterClient(
  model: Model<"anthropic-messages"> | Model<Api>,
  complete: PiModelCompletion = defaultPiModelCompletion,
  hooks: { onUsage?: (usage: Usage) => void } = {},
): RouterLlmClient {
  const completeAndReport: PiModelCompletion = async (...args) => {
    const response = await complete(...args);
    if (response.usage) {
      // Recording usage is bookkeeping; a failure there (a stale extension
      // context) must not throw away a good router response.
      try {
        hooks.onUsage?.(response.usage);
      } catch (error) {
        console.warn(
          `router usage not recorded: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return response;
  };
  return {
    async complete(prompt: string, signal?: AbortSignal): Promise<string> {
      // Never open a request for an already-aborted run.
      signal?.throwIfAborted?.();
      const request = {
        messages: [
          {
            role: "user" as const,
            content: prompt,
            timestamp: Date.now(),
          },
        ],
        // Explicitly no tools — spec requirement.
        tools: [],
      };
      const options = {
        ...(model.reasoning ? {} : { temperature: 0 }),
        maxTokens: 2000,
        reasoning: "minimal" as const,
        ...(signal ? { signal } : {}),
      };
      let response: CompleteSimpleResponse;
      try {
        response = await completeAndReport(model, request, options);
      } catch (error) {
        if (!isUnsupportedTemperatureError(error)) throw error;
        // Do not open the temperature retry for a run the user already stopped.
        signal?.throwIfAborted?.();
        const { temperature: _temperature, ...retryOptions } = options;
        response = await completeAndReport(model, request, retryOptions);
      }
      if (response.stopReason === "error" && isUnsupportedTemperatureError(response.errorMessage)) {
        signal?.throwIfAborted?.();
        const { temperature: _temperature, ...retryOptions } = options;
        response = await completeAndReport(model, request, retryOptions);
      }

      if (response.stopReason === "error" || response.stopReason === "aborted") {
        throw new Error(`router LLM call failed: ${response.errorMessage ?? response.stopReason}`);
      }

      const text = response.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("");
      if (!text) {
        throw new Error("router LLM call returned no text content");
      }
      return text;
    },
  };
}

function isUnsupportedTemperatureError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unsupported parameter/i.test(message) && /temperature/i.test(message);
}
