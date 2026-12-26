import { runLocalAutomationHeartbeat } from "../../src/market-state/local-automation-service.js";
import { MarketStateService } from "../../src/market-state/service.js";
import { initDefaultDatabase } from "../../src/memory/sqlite.js";

export function createAutomationHeartbeatRunner(run: () => Promise<void>): () => Promise<boolean> {
  let inFlight = false;
  return async () => {
    if (inFlight) return false;
    inFlight = true;
    try {
      await run();
      return true;
    } finally {
      inFlight = false;
    }
  };
}

type IntervalHandle = ReturnType<typeof setInterval>;
type SetIntervalFn = (callback: () => void, ms: number) => IntervalHandle;
type ClearIntervalFn = (handle: IntervalHandle) => void;

export interface LocalAutomationHeartbeat {
  start(): void;
  stop(): void;
}

export interface LocalAutomationHeartbeatOptions {
  role: string;
  getSessionId: () => string;
  intervalMs: number;
  initDatabase?: typeof initDefaultDatabase;
  runHeartbeat?: typeof runLocalAutomationHeartbeat;
  setIntervalFn?: SetIntervalFn;
  clearIntervalFn?: ClearIntervalFn;
  warn?: (message: string) => void;
}

export function createLocalAutomationHeartbeat({
  role,
  getSessionId,
  intervalMs,
  initDatabase = initDefaultDatabase,
  runHeartbeat = runLocalAutomationHeartbeat,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  warn = (message) => console.warn(message),
}: LocalAutomationHeartbeatOptions): LocalAutomationHeartbeat {
  let automationHeartbeat: IntervalHandle | null = null;
  // Fixed at the first run: the open chat changes, the process owning the lease does not.
  let ownerId: string | null = null;

  async function executeGuiAutomationHeartbeat(): Promise<void> {
    let db: ReturnType<typeof initDefaultDatabase> | undefined;
    try {
      ownerId ??= `gui:${getSessionId()}`;
      db = initDatabase();
      await runHeartbeat(db, {
        ownerId,
        ownerKind: "writer",
        ttlSeconds: Math.max(90, Math.ceil((intervalMs * 2) / 1000)),
      });
    } catch (error) {
      warn(
        `Local automation heartbeat failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      db?.close();
    }
  }

  const runGuiAutomationHeartbeat = createAutomationHeartbeatRunner(executeGuiAutomationHeartbeat);

  function start(): void {
    if (role !== "writer") return;
    void runGuiAutomationHeartbeat();
    automationHeartbeat = setIntervalFn(() => void runGuiAutomationHeartbeat(), intervalMs);
  }

  function stop(): void {
    if (automationHeartbeat) {
      clearIntervalFn(automationHeartbeat);
      automationHeartbeat = null;
    }
    if (ownerId == null) return;
    let db: ReturnType<typeof initDefaultDatabase> | undefined;
    try {
      db = initDatabase();
      new MarketStateService(db).releaseAutomationRunnerLease(ownerId);
    } catch (error) {
      warn(
        `Could not release the local automation lease: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      db?.close();
    }
  }

  return { start, stop };
}
