import { refreshWriterLock } from "../../src/pi/session-writer-lock.js";

export * from "../../src/pi/session-writer-lock.js";

const WRITER_LOCK_HEARTBEAT_MS = 5000;

/** Keep a run's writer lock fresh. A failed refresh is retried on the next beat. */
export function startWriterLockHeartbeat(lockScope: string): ReturnType<typeof setInterval> {
  return setInterval(() => {
    try {
      refreshWriterLock(lockScope);
    } catch (error) {
      console.warn(
        `Writer lock refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }, WRITER_LOCK_HEARTBEAT_MS);
}
