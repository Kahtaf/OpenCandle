import { describe, expect, it } from "vitest";
import { withFallback } from "../../../src/providers/with-fallback.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";

describe("withFallback", () => {
  it("returns primary result when it succeeds", async () => {
    const result = await withFallback([
      { provider: "yahoo", fn: async () => ({ price: 185 }) },
      { provider: "alphavantage", fn: async () => ({ price: 184 }) },
    ]);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toEqual({ price: 185 });
    }
  });

  it("falls back when primary fails", async () => {
    const result = await withFallback([
      {
        provider: "yahoo",
        fn: async () => {
          throw new Error("503");
        },
      },
      { provider: "alphavantage", fn: async () => ({ price: 184 }) },
    ]);

    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toEqual({ price: 184 });
    }
  });

  it("returns unavailable when all providers fail", async () => {
    const result = await withFallback([
      {
        provider: "yahoo",
        fn: async () => {
          throw new Error("503");
        },
      },
      {
        provider: "alphavantage",
        fn: async () => {
          throw new Error("429");
        },
      },
    ]);

    expect(result.status).toBe("unavailable");
    if (result.status === "unavailable") {
      expect(result.reason).toContain("yahoo");
      expect(result.reason).toContain("alphavantage");
    }
  });

  it("preserves provider failure reasons when all providers fail", async () => {
    const result = await withFallback([
      {
        provider: "yahoo",
        fn: async () => {
          throw new Error("Invalid symbol XXFAKEXX for yahoo");
        },
      },
      {
        provider: "alphavantage",
        fn: async () => {
          throw new Error("not found");
        },
      },
    ]);

    expect(result.status).toBe("unavailable");
    if (result.status === "unavailable") {
      expect(result.reason).toContain("Invalid symbol XXFAKEXX for yahoo");
      expect(result.reason).toContain("not found");
    }
  });

  it("skips circuit-open providers", async () => {
    const tracker = new ProviderTracker(1);
    tracker.recordFailure("yahoo"); // circuit open
    await runWithProviderTracker(tracker, async () => {
      let yahooCalled = false;
      const result = await withFallback([
        {
          provider: "yahoo",
          fn: async () => {
            yahooCalled = true;
            return { price: 185 };
          },
        },
        { provider: "alphavantage", fn: async () => ({ price: 184 }) },
      ]);

      expect(yahooCalled).toBe(false);
      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.data).toEqual({ price: 184 });
      }
    });
  });

  it("returns unavailable when all providers are circuit-open", async () => {
    const tracker = new ProviderTracker(1);
    tracker.recordFailure("yahoo");
    tracker.recordFailure("alphavantage");
    await runWithProviderTracker(tracker, async () => {
      const result = await withFallback([
        { provider: "yahoo", fn: async () => ({ price: 185 }) },
        { provider: "alphavantage", fn: async () => ({ price: 184 }) },
      ]);

      expect(result.status).toBe("unavailable");
      if (result.status === "unavailable") {
        expect(result.reason).toContain("circuit-open");
      }
    });
  });

  it("works without run context (no tracker)", async () => {
    // No provider tracker — ad-hoc usage outside a workflow
    const result = await withFallback([
      {
        provider: "yahoo",
        fn: async () => {
          throw new Error("fail");
        },
      },
      { provider: "alphavantage", fn: async () => ({ price: 184 }) },
    ]);

    expect(result.status).toBe("ok");
  });
});
