import { currentAbortSignal } from "./abort-context.js";
import {
  currentRunThrottle,
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  formatWaitSeconds,
  MIN_RATE_LIMIT_RETRY_MS,
  reportToolStatus,
} from "./throttle.js";

export interface HttpClientOptions {
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxRetryAfterMs?: number;
  /** Wait before retrying a 429 that has no Retry-After. Defaults to the linear `retryDelayMs` backoff. */
  rateLimitDelayMs?: number;
  headers?: Record<string, string>;
  /** The provider's name in rate-limit status lines and errors. Defaults to the URL's host. */
  providerName?: string;
}

const DEFAULT_OPTIONS: Required<Omit<HttpClientOptions, "rateLimitDelayMs" | "providerName">> = {
  timeoutMs: 10_000,
  maxRetries: 2,
  retryDelayMs: 1_000,
  maxRetryAfterMs: 5_000,
  headers: {},
};

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly statusText: string,
    public readonly body: string,
    public readonly retryAfterMs?: number,
  ) {
    super(`HTTP ${status} ${statusText}`);
    this.name = "HttpError";
  }
}

/** A 429 this run gave up on without waiting: its throttle budget is spent, or the host is cooling down. */
export class RateLimitedError extends HttpError {
  constructor(providerName: string, detail: string, cause?: HttpError) {
    super(429, "Too Many Requests", cause?.body ?? "", cause?.retryAfterMs);
    this.message = `HTTP 429 Too Many Requests: ${providerName} ${detail}`;
    this.name = "RateLimitedError";
  }
}

/**
 * Fails at once with `RateLimitedError` while the current run skips `url`'s
 * host after a 429. Callers that queue for a rate-limit slot check this first,
 * so a call to a cooling-down host neither waits for a slot nor reaches it.
 */
export function throwIfHostCoolingDown(url: string, providerName?: string): void {
  const host = hostOf(url);
  const coolingMs = currentRunThrottle()?.cooldownRemainingMs(host) ?? 0;
  if (coolingMs > 0) {
    throw new RateLimitedError(
      providerName ?? host,
      `rate limit: skipped while it cools down for ${formatWaitSeconds(coolingMs)} after a 429`,
    );
  }
}

export async function httpGet<T>(url: string, options: HttpClientOptions = {}): Promise<T> {
  return httpRequest<T>(url, { ...options, method: "GET" });
}

export async function httpPost<T>(
  url: string,
  body: unknown,
  options: HttpClientOptions = {},
): Promise<T> {
  return httpRequest<T>(url, {
    ...options,
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });
}

interface HttpRequestOptions extends HttpClientOptions {
  method: "GET" | "POST";
  body?: string;
}

async function httpRequest<T>(url: string, options: HttpRequestOptions): Promise<T> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  // A stopped run aborts its in-flight request and is never retried.
  const runSignal = currentAbortSignal();
  // Within one run, 429 waits share a budget and a host that ended a call
  // rate limited is skipped until its cooldown ends.
  const throttle = currentRunThrottle();
  const host = hostOf(url);
  const providerName = opts.providerName ?? host;
  throwIfHostCoolingDown(url, providerName);
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    runSignal?.throwIfAborted();
    let retryDelayMs: number | undefined;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts.timeoutMs);
    const signal = runSignal ? AbortSignal.any([controller.signal, runSignal]) : controller.signal;

    try {
      const response = await fetch(url, {
        method: opts.method,
        signal,
        headers: opts.headers,
        ...(opts.body !== undefined && { body: opts.body }),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new HttpError(
          response.status,
          response.statusText,
          body,
          parseRetryAfterMs(response.headers?.get?.("retry-after") ?? null),
        );
      }

      return (await response.json()) as T;
    } catch (error) {
      lastError = error as Error;
      if (runSignal?.aborted || !isRetryableError(error)) {
        throw error; // Don't retry client errors
      }
      if (attempt < opts.maxRetries) {
        const throttled = error instanceof HttpError && error.status === 429;
        retryDelayMs =
          throttled && error.retryAfterMs !== undefined
            ? capRetryAfterMs(
                Math.max(error.retryAfterMs, MIN_RATE_LIMIT_RETRY_MS),
                opts.maxRetryAfterMs,
              )
            : throttled && opts.rateLimitDelayMs !== undefined
              ? opts.rateLimitDelayMs
              : opts.retryDelayMs * (attempt + 1);
        if (throttled) {
          if (throttle && !throttle.claimWait(retryDelayMs)) {
            throttle.startCooldown(host, rateLimitCooldownMs(error, opts));
            throw new RateLimitedError(
              providerName,
              "rate limit: this run's wait budget for rate limits is spent",
              error,
            );
          }
          reportToolStatus(
            `${providerName} rate limit: retrying in ${formatWaitSeconds(retryDelayMs)}`,
          );
        }
      }
    } finally {
      clearTimeout(timeout);
    }

    if (retryDelayMs !== undefined) {
      await sleep(retryDelayMs, runSignal);
    }
  }

  if (lastError instanceof HttpError && lastError.status === 429) {
    throttle?.startCooldown(host, rateLimitCooldownMs(lastError, opts));
  }
  throw lastError ?? new Error("HTTP request failed without an error");
}

/** How long a run skips a host after a call to it ends rate limited: Retry-After when sent. */
function rateLimitCooldownMs(error: HttpError, opts: HttpClientOptions): number {
  return error.retryAfterMs ?? opts.rateLimitDelayMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url;
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof HttpError)) return true;
  if (error.status === 429) return true;
  return error.status < 400 || error.status >= 500;
}

function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;

  // 0, a negative number and a past date all mean "no wait": 0 here, which
  // the retry and cooldown floors then raise.
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds * 1000);
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - Date.now());
}

function capRetryAfterMs(retryAfterMs: number, maxRetryAfterMs: number | undefined): number {
  if (maxRetryAfterMs === undefined) return retryAfterMs;
  return Math.min(retryAfterMs, Math.max(0, maxRetryAfterMs));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  // Never called with an already-aborted signal: the retry loop checks the
  // run signal synchronously right before choosing a delay.
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
