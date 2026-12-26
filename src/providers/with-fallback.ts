import type { ProviderResult } from "../runtime/evidence.js";
import { getProviderTracker } from "../runtime/run-context.js";
import { ProviderCredentialError } from "./provider-credential-error.js";
import { wrapProvider } from "./wrap-provider.js";

export interface FallbackEntry<T> {
  provider: string;
  fn: () => Promise<T>;
}

/**
 * Try providers in order, stopping at the first success.
 * Skips circuit-open providers. Each provider call goes through wrapProvider
 * (circuit check + failure recording + stale flag propagation).
 *
 * Stale cache fallback is NOT managed here — it happens inside each
 * provider function (Level B). By the time a provider throws to wrapProvider,
 * it already tried its own stale cache.
 *
 * A rejected key does not stop the chain: the remaining providers still run.
 * Only when none of them answers is the credential error thrown, so the tool
 * layer can offer key setup.
 *
 * With `hasAnswer`, an ok result that holds nothing (a search with no usable
 * hits) also passes the turn to the next provider. The first such result is
 * returned when no provider has more to give.
 */
export async function withFallback<T>(
  entries: FallbackEntry<T>[],
  hasAnswer: (data: T) => boolean = () => true,
): Promise<ProviderResult<T>> {
  const tracker = getProviderTracker();
  const attempted: string[] = [];
  const failures: string[] = [];
  let credentialError: ProviderCredentialError | undefined;
  let empty: ProviderResult<T> | undefined;

  for (const entry of entries) {
    if (tracker?.isCircuitOpen(entry.provider)) continue;
    attempted.push(entry.provider);

    let result: ProviderResult<T>;
    try {
      result = await wrapProvider(entry.provider, entry.fn);
    } catch (error) {
      if (!(error instanceof ProviderCredentialError)) throw error;
      credentialError ??= error;
      continue;
    }
    if (result.status === "ok") {
      if (hasAnswer(result.data)) return result;
      empty ??= result;
      continue;
    }
    failures.push(`${entry.provider}: ${result.reason}`);
    // wrapProvider already called recordFailure on the tracker
  }

  if (empty) return empty;
  if (credentialError) throw credentialError;

  return {
    status: "unavailable",
    reason:
      attempted.length > 0
        ? `all providers failed: ${failures.join("; ")}`
        : `all providers circuit-open: ${entries.map((e) => e.provider).join(", ")}`,
    provider: entries[0]?.provider ?? "unknown",
  };
}
