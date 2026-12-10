import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Most time one run may spend waiting out provider 429s, summed over its
 * calls. A CoinGecko call alone can wait 60s, so without this a run with N
 * throttled calls could wait N x 60s.
 */
export const RUN_THROTTLE_WAIT_BUDGET_MS = 120_000;
/** How long a run skips a host after a call to it ends rate limited, without Retry-After. */
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;
/** Longest cooldown a Retry-After can ask for within a run. */
export const MAX_RATE_LIMIT_COOLDOWN_MS = 60_000;
/**
 * Shortest wait before retrying a 429, up to the caller's Retry-After cap. A
 * Retry-After of 0, below 0 or in the past would otherwise retry at once.
 */
export const MIN_RATE_LIMIT_RETRY_MS = 2_000;
/** Shortest time a run skips a host after a call to it ends rate limited. */
export const MIN_RATE_LIMIT_COOLDOWN_MS = 5_000;

/**
 * Throttle state shared by every provider call of one run: the 429 wait
 * budget, and per-host cooldowns after a call ends rate limited. A cooldown
 * expires on its own, so a short 429 never counts as an outage.
 */
export class RunThrottle {
  private spentMs = 0;
  private readonly cooldownUntil = new Map<string, number>();

  /**
   * `now` is a monotonic clock in ms, so a wall clock set backwards never
   * stretches a cooldown.
   */
  constructor(
    readonly budgetMs: number = RUN_THROTTLE_WAIT_BUDGET_MS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Claims `waitMs` of the run's budget; false, claiming nothing, when it cannot cover it. */
  claimWait(waitMs: number): boolean {
    if (this.spentMs + waitMs > this.budgetMs) return false;
    this.spentMs += waitMs;
    return true;
  }

  startCooldown(host: string, cooldownMs: number): void {
    const clamped = Math.min(
      Math.max(MIN_RATE_LIMIT_COOLDOWN_MS, cooldownMs),
      MAX_RATE_LIMIT_COOLDOWN_MS,
    );
    const until = this.now() + clamped;
    if (until > (this.cooldownUntil.get(host) ?? 0)) this.cooldownUntil.set(host, until);
  }

  cooldownRemainingMs(host: string): number {
    const until = this.cooldownUntil.get(host);
    return until === undefined ? 0 : Math.max(0, until - this.now());
  }
}

const runThrottleStorage = new AsyncLocalStorage<RunThrottle>();

/** Run `fn` with `throttle` as the current run's throttle state. */
export function runWithRunThrottle<T>(throttle: RunThrottle | undefined, fn: () => T): T {
  if (!throttle) return runThrottleStorage.exit(fn);
  return runThrottleStorage.run(throttle, fn);
}

/** The current run's throttle state, or undefined outside a run. */
export function currentRunThrottle(): RunThrottle | undefined {
  return runThrottleStorage.getStore();
}

export type ToolStatusReporter = (text: string) => void;

const toolStatusStorage = new AsyncLocalStorage<ToolStatusReporter>();

/** Run `fn` so provider code inside it can post a status line to the calling tool. */
export function runWithToolStatus<T>(report: ToolStatusReporter | undefined, fn: () => T): T {
  if (!report) return toolStatusStorage.exit(fn);
  return toolStatusStorage.run(report, fn);
}

/** Posts a status line, such as a rate-limit wait, to the tool call this code runs in. */
export function reportToolStatus(text: string): void {
  try {
    toolStatusStorage.getStore()?.(text);
  } catch {
    // A status line is best effort; it never fails the provider call.
  }
}

export function formatWaitSeconds(ms: number): string {
  return `${Math.max(1, Math.ceil(ms / 1000))}s`;
}
