#!/usr/bin/env node
import { constants } from "node:os";
import { parseArgs } from "node:util";
import { loadEnv } from "./config.js";
import { assertSupportedNodeVersion } from "./infra/node-version.js";
import { runLocalAutomationHeartbeat } from "./market-state/local-automation-service.js";
import { MarketStateService } from "./market-state/service.js";
import { exitIfStateDatabaseIsUnusable, initDefaultDatabase } from "./memory/sqlite.js";
import { normalizeMonitorIntervalMs } from "./monitor-interval.js";

assertSupportedNodeVersion();

const MONITOR_OWNER_ID = `monitor:${process.pid}`;

interface MonitorOptions {
  once: boolean;
  intervalMs: number;
}

function parseMonitorOptions(argv = process.argv.slice(2)): MonitorOptions {
  const parsed = parseArgs({
    args: argv,
    options: {
      once: { type: "boolean", default: false },
      "interval-ms": { type: "string" },
    },
    strict: false,
  });
  return {
    once: parsed.values.once === true,
    intervalMs: normalizeMonitorIntervalMs(parsed.values["interval-ms"]),
  };
}

async function runMonitorHeartbeat(
  intervalMs: number,
  releaseLeaseOnComplete = false,
): Promise<void> {
  const db = initDefaultDatabase();
  const now = new Date().toISOString();
  try {
    const result = await runLocalAutomationHeartbeat(db, {
      ownerId: MONITOR_OWNER_ID,
      ownerKind: "monitor",
      now,
      ttlSeconds: Math.max(90, Math.ceil((intervalMs * 2) / 1000)),
      checkAlerts: true,
      releaseLeaseOnComplete,
    });
    if (!result.lease.acquired) {
      console.log(
        `OpenCandle monitor standby: runner owned by ${result.lease.ownerId} until ${result.lease.expiresAt}`,
      );
      return;
    }
    const alertSummary = result.alertCheck
      ? `${result.alertCheck.checked} alert(s), ${result.alertCheck.triggered} triggered, ${result.alertCheck.unavailable} unavailable`
      : "no due alerts";
    const reportSummary = result.reportRuns.length
      ? `${result.reportRuns.length} report run(s)`
      : "no due reports";
    console.log(`OpenCandle monitor heartbeat ${now}: ${alertSummary}; ${reportSummary}.`);
  } finally {
    db.close();
  }
}

function stopOnSignal(once: boolean): void {
  const stop = (signal: NodeJS.Signals) => {
    try {
      const db = initDefaultDatabase();
      try {
        new MarketStateService(db).releaseAutomationRunnerLease(MONITOR_OWNER_ID);
      } finally {
        db.close();
      }
    } catch (error) {
      console.error(
        `OpenCandle monitor could not release its lease: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    console.log("OpenCandle monitor stopped.");
    // An interrupted single check did not finish; stopping the loop is how it ends.
    process.exit(once ? 128 + constants.signals[signal] : 0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, stop);
}

async function main(): Promise<void> {
  loadEnv();
  exitIfStateDatabaseIsUnusable();
  const options = parseMonitorOptions();
  let inFlight = false;
  const runOnce = async (): Promise<void> => {
    if (inFlight) {
      console.log("OpenCandle monitor heartbeat skipped: previous run is still active.");
      return;
    }
    inFlight = true;
    try {
      await runMonitorHeartbeat(options.intervalMs, options.once);
    } finally {
      inFlight = false;
    }
  };

  // Before the first check, which holds the lease for as long as the network takes.
  stopOnSignal(options.once);
  await runOnce();
  if (options.once) return;

  console.log(
    `OpenCandle monitor running locally every ${options.intervalMs}ms. Keep this process open for local alerts and reports.`,
  );
  setInterval(() => {
    void runOnce().catch((error) => {
      console.error(
        `OpenCandle monitor heartbeat failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }, options.intervalMs);
}

await main();
