import { afterEach, describe, expect, it } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { HttpError } from "../../../src/infra/http-client.js";
import { InvalidSymbolError, SymbolDataError } from "../../../src/providers/errors.js";
import {
  ExternalToolError,
  ExternalToolNotInstalled,
} from "../../../src/providers/external-tool-error.js";
import { wrapProvider } from "../../../src/providers/wrap-provider.js";
import {
  type ProviderOutcome,
  runWithProviderOutcomeLog,
} from "../../../src/runtime/provider-outcomes.js";
import { ProviderTracker } from "../../../src/runtime/provider-tracker.js";
import { runWithProviderTracker } from "../../../src/runtime/run-context.js";

afterEach(() => {
  cache.clear();
});

describe("wrapProvider", () => {
  it("returns ok result on success", async () => {
    const result = await wrapProvider("yahoo", async () => ({ price: 185 }));
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.data).toEqual({ price: 185 });
      expect(result.timestamp).toBeTruthy();
      expect(result.provider).toBe("yahoo");
    }
  });

  it("returns unavailable on thrown error", async () => {
    const result = await wrapProvider("yahoo", async () => {
      throw new Error("HTTP 503 Service Unavailable");
    });
    expect(result.status).toBe("unavailable");
    if (result.status === "unavailable") {
      expect(result.reason).toBe("HTTP 503 Service Unavailable");
      expect(result.provider).toBe("yahoo");
    }
  });

  it("returns unavailable without calling fn when circuit is open", async () => {
    const tracker = new ProviderTracker(1);
    tracker.recordFailure("alphavantage");
    await runWithProviderTracker(tracker, async () => {
      let called = false;
      const result = await wrapProvider("alphavantage", async () => {
        called = true;
        return { data: "should not reach" };
      });

      expect(called).toBe(false);
      expect(result.status).toBe("unavailable");
      if (result.status === "unavailable") {
        expect(result.reason).toBe("provider_circuit_open");
        expect(result.provider).toBe("alphavantage");
      }
    });
  });

  it("records failure on tracker when provider throws", async () => {
    const tracker = new ProviderTracker(2);
    await runWithProviderTracker(tracker, async () => {
      await wrapProvider("yahoo", async () => {
        throw new Error("timeout");
      });

      expect(tracker.isCircuitOpen("yahoo")).toBe(false); // 1 failure, threshold 2

      await wrapProvider("yahoo", async () => {
        throw new Error("timeout again");
      });

      expect(tracker.isCircuitOpen("yahoo")).toBe(true); // 2 failures, circuit open
    });
  });

  it("does not record invalid symbols as provider failures", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("yahoo", async () => {
        throw new InvalidSymbolError("XXFAKEXX", "yahoo");
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "yahoo",
      });
      expect(tracker.isCircuitOpen("yahoo")).toBe(false);
    });
  });

  it("reports rejected symbol data for that symbol without recording a provider failure", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("yahoo", async () => {
        throw new SymbolDataError("SGOV", "yahoo", "inconsistent session OHLC");
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "yahoo",
        reason: expect.stringContaining("SGOV"),
      });
      expect(tracker.isCircuitOpen("yahoo")).toBe(false);
    });
  });

  it("does not record external-tool setup errors as provider failures", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("reddit", async () => {
        throw new ExternalToolNotInstalled("rdt", "uv tool install rdt-cli");
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "reddit",
        reason: "rdt is not installed. Install it with: uv tool install rdt-cli",
      });
      expect(tracker.isCircuitOpen("reddit")).toBe(false);
    });
  });

  it("does not record external-tool auth errors as provider failures", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("reddit", async () => {
        throw new ExternalToolError(
          "rdt",
          "No Reddit cookies found. Run rdt login.",
          "not_authenticated",
        );
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "reddit",
        reason: "No Reddit cookies found. Run rdt login.",
      });
      expect(tracker.isCircuitOpen("reddit")).toBe(false);
    });
  });

  it("does not record external-tool missing-session errors as provider failures", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("twitter", async () => {
        throw new ExternalToolError("twitter", "No Twitter session found");
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "twitter",
        reason: "No Twitter session found",
      });
      expect(tracker.isCircuitOpen("twitter")).toBe(false);
    });
  });

  it("records generic external-tool execution errors as provider failures", async () => {
    const tracker = new ProviderTracker(1);
    await runWithProviderTracker(tracker, async () => {
      const result = await wrapProvider("reddit", async () => {
        throw new ExternalToolError("rdt", "rdt-cli returned non-JSON output");
      });

      expect(result).toMatchObject({
        status: "unavailable",
        provider: "reddit",
        reason: "rdt-cli returned non-JSON output",
      });
      expect(tracker.isCircuitOpen("reddit")).toBe(true);
    });
  });

  it("works without run context (no tracker present)", async () => {
    // No provider tracker — tools called outside a workflow
    const result = await wrapProvider("yahoo", async () => ({ price: 100 }));
    expect(result.status).toBe("ok");

    const failResult = await wrapProvider("yahoo", async () => {
      throw new Error("fail");
    });
    expect(failResult.status).toBe("unavailable");
  });

  it("keeps stale cache metadata scoped to the provider call that observed it", async () => {
    const cachedAt = Date.now() - 500;
    cache.set("quote:stale", { price: 101 }, -1);

    const staleCall = wrapProvider("yahoo", async () => {
      const stale = cache.getStale<{ price: number }>("quote:stale", 60_000);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return stale?.value ?? { price: 0 };
    });

    const freshCall = wrapProvider("alphavantage", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { price: 202 };
    });

    const [staleResult, freshResult] = await Promise.all([staleCall, freshCall]);

    expect(staleResult.status).toBe("ok");
    expect(freshResult.status).toBe("ok");
    if (staleResult.status === "ok" && freshResult.status === "ok") {
      expect(staleResult.stale).toBe(true);
      expect(new Date(staleResult.timestamp).getTime()).toBeGreaterThanOrEqual(cachedAt);
      expect(freshResult.stale).toBeUndefined();
    }
  });
});

describe("wrapProvider outcome log", () => {
  async function outcomesOf(fn: () => Promise<unknown>, provider = "coingecko") {
    const log: ProviderOutcome[] = [];
    await runWithProviderOutcomeLog(log, () => wrapProvider(provider, fn));
    return log;
  }

  it("records a 429 as rate limited and any other failure as unavailable", async () => {
    expect(
      await outcomesOf(async () => {
        throw new HttpError(429, "Too Many Requests", "");
      }),
    ).toEqual([
      {
        provider: "coingecko",
        status: "rate_limited",
        reason: "rate limited: HTTP 429 Too Many Requests",
      },
    ]);
    expect(
      await outcomesOf(async () => {
        throw new Error("HTTP 503 Service Unavailable");
      }),
    ).toEqual([
      { provider: "coingecko", status: "unavailable", reason: "HTTP 503 Service Unavailable" },
    ]);
  });

  it("records a served call, including a stale cache serve, as ok", async () => {
    expect(await outcomesOf(async () => ({ price: 1 }))).toEqual([
      { provider: "coingecko", status: "ok" },
    ]);
  });

  it("records nothing for a symbol the provider rejected", async () => {
    expect(
      await outcomesOf(async () => {
        throw new InvalidSymbolError("XXFAKEXX", "yahoo");
      }, "yahoo"),
    ).toEqual([]);
    expect(
      await outcomesOf(async () => {
        throw new SymbolDataError("XXFAKEXX", "yahoo", "no chart data returned");
      }, "yahoo"),
    ).toEqual([]);
  });

  it("records nothing for a missing local setup such as absent cookies", async () => {
    expect(
      await outcomesOf(async () => {
        throw new ExternalToolNotInstalled("bird", "npm i -g bird");
      }, "twitter"),
    ).toEqual([]);
  });

  it("records the open circuit as unavailable", async () => {
    const tracker = new ProviderTracker();
    for (let i = 0; i < 5; i++) tracker.recordFailure("coingecko");
    const log: ProviderOutcome[] = [];
    await runWithProviderOutcomeLog(log, () =>
      runWithProviderTracker(tracker, () => wrapProvider("coingecko", async () => 1)),
    );
    expect(log).toEqual([
      { provider: "coingecko", status: "unavailable", reason: "provider_circuit_open" },
    ]);
  });

  it("redacts and bounds a recorded reason", async () => {
    const [outcome] = await outcomesOf(async () => {
      throw new Error(
        `GET https://api.example.com/v1?apikey=sk-live-abcdef1234567890 failed ${"x".repeat(500)}`,
      );
    });
    expect(outcome.reason).not.toContain("sk-live-abcdef1234567890");
    expect(outcome.reason?.length).toBeLessThanOrEqual(160);
  });
});
