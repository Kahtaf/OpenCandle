import type { ProviderResult } from "../runtime/evidence.js";
import { ProviderCredentialError } from "./provider-credential-error.js";
import { wrapProvider } from "./wrap-provider.js";

/**
 * An Alpha Vantage call for a tool that has another source. A missing or
 * rejected key is one more reason to use that source, so it comes back as
 * unavailable instead of stopping the tool for key setup.
 */
export async function optionalAlphaVantage<T>(
  apiKey: string | undefined,
  fn: (apiKey: string) => Promise<T>,
): Promise<ProviderResult<T>> {
  if (!apiKey) {
    return {
      status: "unavailable",
      reason: "Alpha Vantage API key not configured",
      provider: "alphavantage",
    };
  }
  try {
    return await wrapProvider("alphavantage", () => fn(apiKey));
  } catch (error) {
    if (error instanceof ProviderCredentialError) {
      return {
        status: "unavailable",
        reason: "Alpha Vantage rejected the configured API key",
        provider: "alphavantage",
      };
    }
    throw error;
  }
}
