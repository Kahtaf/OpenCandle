import { RunThrottle } from "../infra/throttle.js";

/**
 * Tracks provider failures within a workflow run and short-circuits
 * calls to providers that have exceeded the failure threshold.
 */
export class ProviderTracker {
  private readonly failures = new Map<string, number>();
  /** The run's rate-limit wait budget and cooldowns, shared by every step of the workflow. */
  throttle = new RunThrottle();

  constructor(private readonly maxFailures: number = 2) {}

  /** Record a failure for a provider. */
  recordFailure(provider: string): void {
    this.failures.set(provider, (this.failures.get(provider) ?? 0) + 1);
  }

  /** Check whether a provider's circuit is open (too many failures). */
  isCircuitOpen(provider: string): boolean {
    return (this.failures.get(provider) ?? 0) >= this.maxFailures;
  }

  /** Reset all tracked failures. */
  resetAll(): void {
    this.failures.clear();
    this.throttle = new RunThrottle();
  }
}
