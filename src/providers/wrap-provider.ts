import { currentAbortSignal } from "../infra/abort-context.js";
import { runWithStaleMetadata } from "../infra/cache.js";
import { HttpError } from "../infra/http-client.js";
import { redactSecretText } from "../infra/secret-redaction.js";
import type { ProviderResult } from "../runtime/evidence.js";
import { recordProviderOutcome } from "../runtime/provider-outcomes.js";
import { getProviderTracker } from "../runtime/run-context.js";
import { InvalidSymbolError, SymbolDataError } from "./errors.js";
import { ExternalToolError, ExternalToolNotInstalled } from "./external-tool-error.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

/**
 * Wrap a provider function call so that thrown exceptions are caught
 * and returned as a structured `ProviderResultUnavailable`.
 *
 * `ProviderCredentialError` is the one exception: it is re-thrown
 * unchanged so the tool layer can catch it and emit a tagged
 * `[OPENCANDLE_CREDENTIAL_REQUIRED ...]` tool-result content block
 * (see `src/onboarding/tool-tags.ts`). Swallowing credential errors
 * into `unavailable` would hide the just-in-time setup offer from
 * the `tool_result` interception handler.
 *
 * When a run context is active, checks circuit breaker state before
 * calling and records failures after.
 *
 * After a successful provider call, propagates stale cache metadata recorded
 * in the current provider call's async scope.
 *
 * Each call records its outcome for the executing tool call (see
 * `runtime/provider-outcomes.ts`): ok, rate limited, or unavailable. A symbol
 * the provider rejected or a missing local setup is not an outage and
 * records nothing.
 */
export async function wrapProvider<T>(
  providerId: string,
  fn: () => Promise<T>,
): Promise<ProviderResult<T>> {
  const tracker = getProviderTracker();

  if (tracker?.isCircuitOpen(providerId)) {
    recordProviderOutcome({
      provider: providerId,
      status: "unavailable",
      reason: "provider_circuit_open",
    });
    return {
      status: "unavailable",
      reason: "provider_circuit_open",
      provider: providerId,
    };
  }

  try {
    const { value: data, cache } = await runWithStaleMetadata(fn);
    const timestamp = cache ? new Date(cache.cachedAt).toISOString() : new Date().toISOString();
    recordProviderOutcome({ provider: providerId, status: "ok" });
    return {
      status: "ok",
      data,
      timestamp,
      provider: providerId,
      cached: cache?.status === "cached" ? true : undefined,
      stale: cache?.status === "stale" ? true : undefined,
    };
  } catch (error) {
    // The user stopped the run: this is not a provider failure. Do not count
    // it toward the circuit (a Retry must find the provider healthy) and do
    // not offer it as unavailable data for fallbacks.
    if (currentAbortSignal()?.aborted) throw error;
    // Credential errors are re-thrown so the tool-layer `withCredentialCheck`
    // helper can convert them into LLM-visible tagged content. Do NOT record
    // these as tracker failures — they are a user-config problem, not a
    // provider reliability problem.
    if (error instanceof ProviderCredentialError) {
      throw error;
    }
    if (isExternalToolSetupError(error)) {
      return {
        status: "unavailable",
        reason: redactSecretText(error.message),
        provider: providerId,
      };
    }
    if (error instanceof InvalidSymbolError || error instanceof SymbolDataError) {
      return {
        status: "unavailable",
        reason: redactSecretText(error.message),
        provider: providerId,
      };
    }
    // A 429 that outlasted the HTTP client's retries means the provider is
    // throttling us, not down. Report it, but keep the circuit closed so the
    // run's later calls still reach the provider.
    if (error instanceof HttpError && error.status === 429) {
      const reason = `rate limited: ${redactSecretText(error.message)}`;
      recordProviderOutcome({ provider: providerId, status: "rate_limited", reason });
      return {
        status: "unavailable",
        reason,
        provider: providerId,
      };
    }
    tracker?.recordFailure(providerId);
    const reason = error instanceof Error ? redactSecretText(error.message) : "unknown_error";
    recordProviderOutcome({ provider: providerId, status: "unavailable", reason });
    return {
      status: "unavailable",
      reason,
      provider: providerId,
    };
  }
}

function isExternalToolSetupError(
  error: unknown,
): error is ExternalToolError | ExternalToolNotInstalled {
  if (error instanceof ExternalToolNotInstalled) return true;
  if (!(error instanceof ExternalToolError)) return false;

  const code = error.code?.toLowerCase() ?? "";
  const message = error.message.toLowerCase();
  return (
    code.includes("auth") ||
    code.includes("session") ||
    code.includes("unauthorized") ||
    code.includes("expired") ||
    message.includes("no twitter cookies") ||
    message.includes("no twitter session") ||
    message.includes("no reddit cookies") ||
    message.includes("session missing") ||
    message.includes("not authenticated") ||
    message.includes("no cookies") ||
    message.includes("rdt login") ||
    message.includes("401") ||
    message.includes("unauthorized") ||
    message.includes("expired")
  );
}
