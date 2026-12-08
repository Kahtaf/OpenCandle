import { AsyncLocalStorage } from "node:async_hooks";
import type { ProviderTracker } from "./provider-tracker.js";

/**
 * The ProviderTracker of the workflow run a tool executes for. Sessions run
 * workflows concurrently in one process, so each tool call carries its own
 * run's tracker through its async scope instead of reading a shared global.
 */
const providerTrackerStorage = new AsyncLocalStorage<ProviderTracker>();

/** Run `fn` with `tracker` as the current run's tracker, if there is one. */
export function runWithProviderTracker<T>(tracker: ProviderTracker | undefined, fn: () => T): T {
  if (!tracker) return providerTrackerStorage.exit(fn);
  return providerTrackerStorage.run(tracker, fn);
}

/** Get the current run's ProviderTracker, or undefined outside a workflow. */
export function getProviderTracker(): ProviderTracker | undefined {
  return providerTrackerStorage.getStore();
}
