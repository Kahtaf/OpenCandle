import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithAbortSignal } from "../../../src/infra/abort-context.js";
import { HttpError, httpGet, httpPost } from "../../../src/infra/http-client.js";
import {
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  MAX_RATE_LIMIT_COOLDOWN_MS,
  MIN_RATE_LIMIT_COOLDOWN_MS,
  MIN_RATE_LIMIT_RETRY_MS,
  RunThrottle,
  runWithRunThrottle,
} from "../../../src/infra/throttle.js";

describe("httpGet", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("returns parsed JSON on success", async () => {
    const mockData = { price: 150.25, symbol: "AAPL" };
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockData),
    });

    const result = await httpGet<typeof mockData>("https://api.example.com/quote");
    expect(result).toEqual(mockData);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("throws HttpError on 4xx responses without retrying", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: () => Promise.resolve("Resource not found"),
    });

    await expect(httpGet("https://api.example.com/missing")).rejects.toThrow(HttpError);
    expect(fetch).toHaveBeenCalledTimes(1); // No retry on client errors
  });

  it("retries on 5xx errors up to maxRetries", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: () => Promise.resolve(""),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: () => Promise.resolve(""),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ recovered: true }),
      });

    const result = await httpGet("https://api.example.com/flaky", {
      maxRetries: 2,
      retryDelayMs: 1,
    });
    expect(result).toEqual({ recovered: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("throws after exhausting retries", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      text: () => Promise.resolve(""),
    });

    await expect(
      httpGet("https://api.example.com/down", { maxRetries: 1, retryDelayMs: 1 }),
    ).rejects.toThrow(HttpError);
    expect(fetch).toHaveBeenCalledTimes(2); // initial + 1 retry
  });

  it("retries on network errors", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ data: "ok" }),
      });

    const result = await httpGet("https://api.example.com/retry", {
      maxRetries: 1,
      retryDelayMs: 1,
    });
    expect(result).toEqual({ data: "ok" });
  });

  it("passes custom headers", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    });

    await httpGet("https://api.example.com/auth", {
      headers: { Authorization: "Bearer token123" },
    });

    expect(fetch).toHaveBeenCalledWith(
      "https://api.example.com/auth",
      expect.objectContaining({
        method: "GET",
        headers: { Authorization: "Bearer token123" },
      }),
    );
  });

  it("HttpError exposes status, statusText, and body", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      text: () => Promise.resolve("Rate limited"),
    });

    try {
      await httpGet("https://api.example.com/limited", { maxRetries: 0 });
      expect.fail("Should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      const err = e as HttpError;
      expect(err.status).toBe(429);
      expect(err.statusText).toBe("Too Many Requests");
      expect(err.body).toBe("Rate limited");
    }
  });

  it("retries HTTP 429 after the Retry-After delay", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? "2" : null) },
        text: () => Promise.resolve("Rate limited"),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ recovered: true }),
      });

    const resultPromise = httpGet("https://api.example.com/limited", {
      maxRetries: 1,
      retryDelayMs: 1,
      maxRetryAfterMs: 5_000,
    });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ recovered: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("honours a Retry-After HTTP date", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T20:00:00.000Z"));
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "retry-after" ? "Wed, 15 Jul 2026 20:00:03 GMT" : null,
        },
        text: () => Promise.reject(new Error("body unavailable")),
      })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ recovered: true }) });

    const resultPromise = httpGet("https://api.example.com/limited", {
      maxRetries: 1,
      retryDelayMs: 1,
      maxRetryAfterMs: 5_000,
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ recovered: true });
  });

  it("aborts a request that exceeds its timeout", async () => {
    vi.useFakeTimers();
    let aborted = false;
    globalThis.fetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("This operation was aborted", "AbortError"));
          });
        }),
    ) as typeof fetch;

    const resultPromise = httpGet("https://api.example.com/slow", {
      timeoutMs: 100,
      maxRetries: 0,
    });
    resultPromise.catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    await expect(resultPromise).rejects.toThrow(/aborted/i);
    expect(aborted).toBe(true);
  });

  it("caps oversized Retry-After delays to the safe default", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? "60" : null) },
        text: () => Promise.resolve("Rate limited"),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ recovered: true }),
      });

    const resultPromise = httpGet("https://api.example.com/limited", {
      maxRetries: 1,
      retryDelayMs: 1,
    });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ recovered: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("caps oversized Retry-After delays to the configured maximum", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? "60" : null) },
        text: () => Promise.resolve("Rate limited"),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ recovered: true }),
      });

    const resultPromise = httpGet("https://api.example.com/limited", {
      maxRetries: 1,
      retryDelayMs: 1,
      maxRetryAfterMs: 250,
    });

    await vi.advanceTimersByTimeAsync(249);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ recovered: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("httpPost", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("sends a JSON POST body and returns typed JSON", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });

    const result = await httpPost<{ ok: boolean }>(
      "https://scanner.tradingview.com/america/scan2",
      { columns: ["name", "close"] },
      { headers: { Origin: "https://www.tradingview.com" }, maxRetries: 0 },
    );

    expect(result).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(
      "https://scanner.tradingview.com/america/scan2",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ columns: ["name", "close"] }),
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          Origin: "https://www.tradingview.com",
        }),
      }),
    );
  });

  it("throws HttpError with response body and does not retry 4xx responses", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      text: () => Promise.resolve("invalid field"),
    });

    await expect(httpPost("https://example.test", { bad: true })).rejects.toMatchObject({
      status: 400,
      statusText: "Bad Request",
      body: "invalid field",
    } satisfies Partial<HttpError>);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  describe("inside a stopped run", () => {
    it("does not start a request once the run was stopped", async () => {
      globalThis.fetch = vi.fn();
      const controller = new AbortController();
      controller.abort();
      await expect(
        runWithAbortSignal(controller.signal, () => httpGet("https://api.example.com/quote")),
      ).rejects.toBeDefined();
      expect(fetch).not.toHaveBeenCalled();
    });

    it("stops waiting to retry when the run is stopped during the retry delay", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        text: () => Promise.resolve(""),
      });
      const controller = new AbortController();
      const request = runWithAbortSignal(controller.signal, () =>
        httpGet("https://api.example.com/quote", { retryDelayMs: 60_000 }),
      );
      request.catch(() => {});
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      // Let the failed attempt reach its 60s retry delay.
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort();
      await expect(request).rejects.toBeDefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("does not wait to retry when the run is stopped while reading an error body", async () => {
      const controller = new AbortController();
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        text: () => {
          controller.abort();
          return Promise.resolve("");
        },
      });
      await expect(
        runWithAbortSignal(controller.signal, () =>
          httpGet("https://api.example.com/quote", { retryDelayMs: 60_000 }),
        ),
      ).rejects.toBeDefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("does not retry a request the stopped run aborted", async () => {
      const controller = new AbortController();
      globalThis.fetch = vi.fn(() => {
        controller.abort();
        return Promise.reject(new DOMException("This operation was aborted", "AbortError"));
      }) as typeof fetch;
      await expect(
        runWithAbortSignal(controller.signal, () =>
          httpGet("https://api.example.com/quote", { retryDelayMs: 1 }),
        ),
      ).rejects.toThrow(/aborted/i);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});

describe("Retry-After that asks for no wait (#373)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function throttledWith(retryAfter: string) {
    return {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: {
        get: (name: string) => (name.toLowerCase() === "retry-after" ? retryAfter : null),
      },
      text: () => Promise.resolve("Rate limited"),
    };
  }

  const NO_WAIT_FORMS = [
    ["zero seconds", () => "0"],
    ["negative seconds", () => "-5"],
    ["a date in the past", () => new Date(Date.now() - 60_000).toUTCString()],
  ] as const;

  for (const [form, retryAfter] of NO_WAIT_FORMS) {
    it(`backs off at least ${MIN_RATE_LIMIT_RETRY_MS}ms between retries for ${form}`, async () => {
      vi.useFakeTimers({ now: new Date("2026-07-15T20:00:00Z") });
      globalThis.fetch = vi.fn().mockResolvedValue(throttledWith(retryAfter()));

      const result = httpGet("https://api.example.com/limited", { maxRetries: 2 }).catch(
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(MIN_RATE_LIMIT_RETRY_MS - 1);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(MIN_RATE_LIMIT_RETRY_MS);
      expect(fetch).toHaveBeenCalledTimes(3);
      await expect(result).resolves.toMatchObject({ status: 429 });
    });

    it(`skips the host for at least ${MIN_RATE_LIMIT_COOLDOWN_MS}ms in a run for ${form}`, async () => {
      vi.useFakeTimers({ now: new Date("2026-07-15T20:00:00Z") });
      globalThis.fetch = vi.fn().mockResolvedValue(throttledWith(retryAfter()));
      const throttle = new RunThrottle();

      const result = runWithRunThrottle(throttle, () =>
        httpGet("https://api.example.com/limited", { maxRetries: 0 }).catch(
          (error: unknown) => error,
        ),
      );
      await expect(result).resolves.toMatchObject({ status: 429 });

      expect(throttle.cooldownRemainingMs("api.example.com")).toBe(MIN_RATE_LIMIT_COOLDOWN_MS);
    });
  }

  it(`skips the host for ${DEFAULT_RATE_LIMIT_COOLDOWN_MS}ms after a 429 with no Retry-After or provider delay`, async () => {
    vi.useFakeTimers({ now: new Date("2026-07-15T20:00:00Z") });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: { get: () => null },
      text: () => Promise.resolve("Rate limited"),
    });
    const throttle = new RunThrottle();

    const result = runWithRunThrottle(throttle, () =>
      httpGet("https://api.example.com/limited", { maxRetries: 0 }).catch(
        (error: unknown) => error,
      ),
    );
    await expect(result).resolves.toMatchObject({ status: 429 });

    expect(throttle.cooldownRemainingMs("api.example.com")).toBe(DEFAULT_RATE_LIMIT_COOLDOWN_MS);
  });

  it("still caps an absurdly long Retry-After: the retry at its maximum, the cooldown at 60s", async () => {
    vi.useFakeTimers({ now: new Date("2026-07-15T20:00:00Z") });
    globalThis.fetch = vi.fn().mockResolvedValue(throttledWith("999999999999"));
    const throttle = new RunThrottle();

    const result = runWithRunThrottle(throttle, () =>
      httpGet("https://api.example.com/limited", { maxRetries: 1, maxRetryAfterMs: 5_000 }).catch(
        (error: unknown) => error,
      ),
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledTimes(2);

    expect(throttle.cooldownRemainingMs("api.example.com")).toBe(MAX_RATE_LIMIT_COOLDOWN_MS);
  });
});
