import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { HttpError } from "../infra/http-client.js";
import type { ProviderId } from "../onboarding/providers.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

/**
 * Serves `key` from cache while fresh, else fetches and caches it. A failed
 * fetch falls back to a cached value within its stale limit, except a
 * credential failure, which cached data must never mask. `credentialProvider`
 * names the provider whose key an HTTP 401/403 rejects.
 */
export async function cachedFetch<T>(
  key: string,
  domain: keyof typeof TTL & keyof typeof STALE_LIMIT,
  fetcher: () => Promise<T>,
  credentialProvider?: ProviderId,
): Promise<T> {
  const cached = cache.get<T>(key);
  if (cached) return cached;

  try {
    const value = await fetcher();
    cache.set(key, value, TTL[domain]);
    return value;
  } catch (error) {
    if (error instanceof ProviderCredentialError) throw error;
    if (
      credentialProvider &&
      error instanceof HttpError &&
      (error.status === 401 || error.status === 403)
    ) {
      throw new ProviderCredentialError(credentialProvider, "stale", error.status);
    }
    const stale = cache.getStale<T>(key, STALE_LIMIT[domain]);
    if (stale) return stale.value;
    throw error;
  }
}
