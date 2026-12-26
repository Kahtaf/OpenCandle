const DEFAULT_MONITOR_INTERVAL_MS = 60_000;
const MIN_MONITOR_INTERVAL_MS = 5_000;
/** Node timers overflow above this and fire every millisecond instead. */
const MAX_MONITOR_INTERVAL_MS = 2 ** 31 - 1;

/** The interval of the monitor's and the GUI's automation heartbeat. */
export function normalizeMonitorIntervalMs(raw: string | boolean | undefined): number {
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_MONITOR_INTERVAL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_MONITOR_INTERVAL_MS)
    return DEFAULT_MONITOR_INTERVAL_MS;
  return Math.min(Math.floor(parsed), MAX_MONITOR_INTERVAL_MS);
}
