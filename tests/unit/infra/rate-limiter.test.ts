import { describe, expect, it, vi } from "vitest";
import { RateLimitedError } from "../../../src/infra/http-client.js";
import { ALPHA_VANTAGE_RATE_LIMIT, RateLimiter } from "../../../src/infra/rate-limiter.js";
import { RunThrottle, runWithRunThrottle, runWithToolStatus } from "../../../src/infra/throttle.js";

describe("RateLimiter", () => {
  it("allows requests within limit", async () => {
    const limiter = new RateLimiter();
    limiter.configure("test", 3, 1); // 3 tokens, 1/sec refill

    // Should not throw for 3 rapid requests
    await limiter.acquire("test");
    await limiter.acquire("test");
    await limiter.acquire("test");
  });

  it("tells each queued call how long its own wait is, counting the calls ahead of it (#373)", async () => {
    vi.useFakeTimers();
    try {
      const limiter = new RateLimiter();
      limiter.configure("slow", 1, 5 / 60, "Slow API"); // 1 token, one every 12s
      await limiter.acquire("slow");
      const statuses: string[] = [];

      const queued = ["a", "b", "c"].map(() =>
        runWithToolStatus(
          (text) => statuses.push(text),
          () => limiter.acquire("slow"),
        ),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(statuses).toEqual([
        "Slow API rate limit: waiting 12s for a request slot",
        "Slow API rate limit: waiting 24s for a request slot",
        "Slow API rate limit: waiting 36s for a request slot",
      ]);
      await vi.advanceTimersByTimeAsync(36_000);
      await Promise.all(queued);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails at once, taking no slot, for a URL whose host the run is cooling down (#373)", async () => {
    vi.useFakeTimers();
    try {
      const limiter = new RateLimiter();
      limiter.configure("slow", 1, 5 / 60, "Slow API");
      const throttle = new RunThrottle();
      throttle.startCooldown("api.slow.example", 20_000);

      await expect(
        runWithRunThrottle(throttle, () => limiter.acquire("slow", "https://api.slow.example/v1")),
      ).rejects.toThrow(
        new RateLimitedError(
          "Slow API",
          "rate limit: skipped while it cools down for 20s after a 429",
        ),
      );
      // The slot is still free for a call to another host.
      await runWithRunThrottle(throttle, () => limiter.acquire("slow", "https://other.example/"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the host when skipping a cooling-down host for an unconfigured bucket (#373)", async () => {
    const throttle = new RunThrottle();
    throttle.startCooldown("api.unlimited.example", 10_000);

    await expect(
      runWithRunThrottle(throttle, () =>
        new RateLimiter().acquire("unconfigured", "https://api.unlimited.example/v1"),
      ),
    ).rejects.toThrow(
      "HTTP 429 Too Many Requests: api.unlimited.example rate limit: skipped while it cools down",
    );
  });

  it("passes through unconfigured providers", async () => {
    const limiter = new RateLimiter();
    // Should not throw or block
    await limiter.acquire("unknown");
  });

  it("waits when tokens are exhausted", async () => {
    vi.useFakeTimers();
    const limiter = new RateLimiter();
    limiter.configure("test", 1, 10); // 1 token, 10/sec refill

    await limiter.acquire("test"); // consumes the 1 token

    const acquirePromise = limiter.acquire("test");
    // Should be waiting for a token
    vi.advanceTimersByTime(200);
    await acquirePromise; // Should resolve after refill
    vi.useRealTimers();
  });

  it("refills tokens over time", async () => {
    vi.useFakeTimers();
    const limiter = new RateLimiter();
    limiter.configure("test", 2, 1); // 2 tokens, 1/sec refill

    await limiter.acquire("test");
    await limiter.acquire("test");
    // tokens exhausted

    vi.advanceTimersByTime(2000); // 2 seconds → 2 tokens refilled

    // Should work without waiting
    await limiter.acquire("test");
    await limiter.acquire("test");
    vi.useRealTimers();
  });

  it("paces Alpha Vantage requests at the free-tier minute limit by default", async () => {
    vi.useFakeTimers();
    try {
      const limiter = new RateLimiter();
      limiter.configure(
        "alphavantage",
        ALPHA_VANTAGE_RATE_LIMIT.maxTokens,
        ALPHA_VANTAGE_RATE_LIMIT.refillRate,
      );

      for (let i = 0; i < ALPHA_VANTAGE_RATE_LIMIT.maxTokens; i += 1) {
        await limiter.acquire("alphavantage");
      }

      let acquired = false;
      const acquirePromise = limiter.acquire("alphavantage").then(() => {
        acquired = true;
      });

      const waitMs = Math.ceil((1 / ALPHA_VANTAGE_RATE_LIMIT.refillRate) * 1000);
      await vi.advanceTimersByTimeAsync(waitMs - 1);
      expect(acquired).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await acquirePromise;
      expect(acquired).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let concurrent waiters spend the same refilled token", async () => {
    vi.useFakeTimers();
    try {
      const limiter = new RateLimiter();
      limiter.configure("test", 1, 10); // 1 token, 10/sec refill

      await limiter.acquire("test");

      let firstAcquired = false;
      let secondAcquired = false;
      const first = limiter.acquire("test").then(() => {
        firstAcquired = true;
      });
      const second = limiter.acquire("test").then(() => {
        secondAcquired = true;
      });

      await vi.advanceTimersByTimeAsync(100);
      await first;
      expect(firstAcquired).toBe(true);
      expect(secondAcquired).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      await second;
      expect(secondAcquired).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("configures a sec_edgar bucket on the shared limiter", async () => {
    vi.useFakeTimers();
    try {
      const { rateLimiter } = await import("../../../src/infra/rate-limiter.js");

      // Drain whatever tokens the bucket holds; an unconfigured provider
      // would never block, so a pending acquire proves the bucket exists.
      for (let i = 0; i < 20; i++) {
        const drain = rateLimiter.acquire("sec_edgar");
        await vi.advanceTimersByTimeAsync(0);
        let drained = false;
        void drain.then(() => {
          drained = true;
        });
        await Promise.resolve();
        if (!drained) {
          await vi.advanceTimersByTimeAsync(10_000);
          await drain;
          return;
        }
        await drain;
      }
      throw new Error("sec_edgar acquire never blocked; bucket is not configured");
    } finally {
      vi.useRealTimers();
    }
  });

  it("paces the shared LSE v3 bucket at 60 requests/minute without a burst", async () => {
    vi.useFakeTimers();
    try {
      const { rateLimiter } = await import("../../../src/infra/rate-limiter.js");

      await rateLimiter.acquire("lse");

      let acquired = false;
      const acquirePromise = rateLimiter.acquire("lse").then(() => {
        acquired = true;
      });

      await vi.advanceTimersByTimeAsync(999);
      expect(acquired).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await acquirePromise;
      expect(acquired).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
