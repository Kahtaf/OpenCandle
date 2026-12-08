import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "@sinclair/typebox";
import { runWithAbortSignal } from "../infra/abort-context.js";
import { redactSecretText, redactSecretValues } from "../infra/secret-redaction.js";
import type { AgentTool } from "../types/agent-tool.js";

/**
 * How long a read-only tool may take to settle on its own after Stop before
 * the adapter gives up on it. A tool that honours the abort keeps its own
 * result; one that ignores it no longer holds the run, and with it the
 * session, open until it finishes.
 */
export const TOOL_ABORT_GRACE_MS = 200;

const ABORTED_MESSAGE = "Operation aborted";

export interface AgentToolAdapterOptions {
  /**
   * Only for side-effect-free tools: on Stop, abort the tool's provider
   * fetches and stop waiting for it after a short grace. A tool that changes
   * saved state (watchlists, portfolios, alerts, notifications) is always
   * awaited, so no write lands after its run has already been released.
   */
  abandonOnAbort?: boolean;
}

export function agentToolToPiTool<TParams extends TSchema, TDetails>(
  tool: AgentTool<TParams, TDetails>,
  options: AgentToolAdapterOptions = {},
): ToolDefinition<TParams, TDetails> {
  const execute: ToolDefinition<TParams, TDetails>["execute"] = async (
    toolCallId,
    params,
    signal,
    onUpdate,
    ctx,
  ) => {
    const executeWithContext = tool.execute as unknown as (
      id: string,
      params: unknown,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: unknown,
    ) => ReturnType<typeof tool.execute>;
    if (!options.abandonOnAbort) {
      return executeWithContext(toolCallId, params, signal, onUpdate, ctx);
    }
    if (signal?.aborted) throw new Error(ABORTED_MESSAGE);
    // Provider fetches made anywhere inside the tool see the run's signal.
    const execution = runWithAbortSignal(signal, () =>
      executeWithContext(toolCallId, params, signal, onUpdate, ctx),
    );
    if (!signal) return execution;
    return settleOrAbandonOnAbort(execution, signal);
  };
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: `${tool.name}: ${tool.description}`,
    parameters: tool.parameters,
    // Everything a tool returns or throws reaches the model, the Pi session
    // file and the GUI from here, so no configured provider key passes.
    execute: (...args) => withoutSecrets(execute(...args)),
  };
}

async function withoutSecrets<T extends { content: unknown[]; details: unknown }>(
  execution: Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await execution;
  } catch (error) {
    if (error instanceof Error) {
      // An own property, because `message` is a read-only getter on DOMException.
      for (const field of ["message", "stack"] as const) {
        const text = error[field];
        const redacted = text && redactSecretText(text);
        if (redacted !== text) Object.defineProperty(error, field, { value: redacted });
      }
    }
    throw error;
  }
  return redactStrings(result) as T;
}

/** Copies plain objects and arrays, redacting every string inside them. */
function redactStrings(value: unknown): unknown {
  if (typeof value === "string") return redactSecretValues(value);
  if (Array.isArray(value)) return value.map(redactStrings);
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redactStrings(entry)]),
  );
}

function settleOrAbandonOnAbort<T>(execution: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      graceTimer = setTimeout(() => reject(new Error(ABORTED_MESSAGE)), TOOL_ABORT_GRACE_MS);
    };
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      if (graceTimer) clearTimeout(graceTimer);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    execution.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}
