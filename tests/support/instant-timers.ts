import { vi } from "vitest";

/**
 * Runs `operation` with timer waits (HTTP retry backoff, rate-limit delays)
 * collapsed, so a test of a failing provider does not sleep through them.
 *
 * Fake time only moves between turns of the real event loop, so real I/O keeps
 * making progress and cannot race a clock that already ran ahead.
 */
export async function withInstantTimers<T>(operation: () => Promise<T>): Promise<T> {
  const realSetImmediate = setImmediate;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let settled = false;
    const result = operation().finally(() => {
      settled = true;
    });
    // The awaited `result` below still rejects; this only keeps Node from
    // reporting it as unhandled while the loop runs.
    result.catch(() => {});
    while (!settled) {
      await new Promise<void>((resolve) => realSetImmediate(resolve));
      if (!settled) await vi.advanceTimersByTimeAsync(250);
    }
    return await result;
  } finally {
    vi.useRealTimers();
  }
}
