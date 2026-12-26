import type { Provider } from "@earendil-works/pi-ai";
import { createFirstClassModelProviders } from "../../../src/pi/model-provider-catalog.js";

/** Browser-safe replacement for Pi's all-provider catalog. */
export function builtinProviders(): Provider[] {
  return createFirstClassModelProviders();
}

export function getBuiltinModelDataGeneratedAt(): number | undefined {
  return undefined;
}

export function radiusProvider(): never {
  throw new Error("Radius providers are unavailable in browser-hosted OpenCandle");
}

/**
 * Pi adds this provider to every model runtime it creates. Its Google sign-in
 * is outside the hosted provider allowlist, so it offers no models or sign-in.
 */
export function googleAiUltraProvider(): Provider {
  const unavailable = (): never => {
    throw new Error("Google AI Ultra is unavailable in browser-hosted OpenCandle");
  };
  return {
    id: "google-ai-ultra",
    name: "Google AI Ultra plan",
    auth: {},
    getModels: () => [],
    stream: unavailable,
    streamSimple: unavailable,
  };
}

/** OpenRouter is outside the hosted provider allowlist. */
export function personalizeOpenRouterCatalog(): never {
  throw new Error("OpenRouter is unavailable in browser-hosted OpenCandle");
}
