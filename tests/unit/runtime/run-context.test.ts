import { describe, expect, it } from "vitest";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { getProviderTracker, runWithProviderTracker } from "../../../src/runtime/run-context.js";

describe("run-context", () => {
  it("returns undefined outside a run scope", () => {
    expect(getProviderTracker()).toBeUndefined();
  });

  it("returns the scope's tracker across awaits and only inside the scope", async () => {
    const tracker = new ProviderTracker();
    await runWithProviderTracker(tracker, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(getProviderTracker()).toBe(tracker);
    });
    expect(getProviderTracker()).toBeUndefined();
  });

  it("gives a call made with no active run no tracker, even inside another scope", () => {
    const tracker = new ProviderTracker();
    runWithProviderTracker(tracker, () => {
      runWithProviderTracker(undefined, () => {
        expect(getProviderTracker()).toBeUndefined();
      });
    });
  });
});
