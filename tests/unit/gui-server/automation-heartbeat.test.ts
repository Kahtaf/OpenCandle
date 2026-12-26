import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createAutomationHeartbeatRunner,
  createLocalAutomationHeartbeat,
} from "../../../gui/server/automation-heartbeat.js";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase as initStateDatabase } from "../../../src/memory/sqlite.js";

describe("GUI automation heartbeat policy", () => {
  it("skips overlapping heartbeat runs and allows the next run after completion", async () => {
    let releaseRun: (() => void) | null = null;
    const run = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
    });
    const runner = createAutomationHeartbeatRunner(run);

    const first = runner();
    const second = await runner();

    expect(second).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);

    releaseRun?.();
    await expect(first).resolves.toBe(true);
    const third = runner();
    releaseRun?.();

    await expect(third).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("starts writer heartbeats immediately, repeats on the configured interval, and stops", async () => {
    const intervalHandle = {} as ReturnType<typeof setInterval>;
    let intervalCallback: (() => void) | null = null;
    const setIntervalFn = vi.fn((callback: () => void) => {
      intervalCallback = callback;
      return intervalHandle;
    });
    const clearIntervalFn = vi.fn();
    const db = { close: vi.fn() };
    const initDatabase = vi.fn(() => db);
    const runHeartbeat = vi.fn(async () => {});
    const warn = vi.fn();
    const heartbeat = createLocalAutomationHeartbeat({
      role: "writer",
      getSessionId: () => "session-1",
      intervalMs: 60_000,
      initDatabase,
      runHeartbeat,
      setIntervalFn,
      clearIntervalFn,
      warn,
    });

    heartbeat.start();
    await vi.waitFor(() => expect(runHeartbeat).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(db.close).toHaveBeenCalledTimes(1));
    intervalCallback?.();
    await vi.waitFor(() => expect(runHeartbeat).toHaveBeenCalledTimes(2));

    expect(runHeartbeat).toHaveBeenCalledWith(db, {
      ownerId: "gui:session-1",
      ownerKind: "writer",
      ttlSeconds: 120,
    });
    expect(setIntervalFn).toHaveBeenCalledWith(expect.any(Function), 60_000);
    await vi.waitFor(() => expect(db.close).toHaveBeenCalledTimes(2));

    heartbeat.stop();

    expect(clearIntervalFn).toHaveBeenCalledWith(intervalHandle);
  });

  it("releases the runner lease on stop, also after the user switched chats", async () => {
    const home = mkdtempSync(join(tmpdir(), "opencandle-gui-heartbeat-"));
    const initDatabase = () => initStateDatabase(join(home, "state.db"));
    const leaseOwner = () => {
      const db = initDatabase();
      try {
        return new MarketStateService(db).getAutomationRunnerLease()?.ownerId ?? null;
      } finally {
        db.close();
      }
    };
    try {
      let sessionId = "session-1";
      const heartbeat = createLocalAutomationHeartbeat({
        role: "writer",
        getSessionId: () => sessionId,
        intervalMs: 60_000,
        initDatabase,
      });
      heartbeat.start();
      await vi.waitFor(() => expect(leaseOwner()).toBe("gui:session-1"));

      sessionId = "session-2";
      heartbeat.stop();
      expect(leaseOwner()).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("warns on heartbeat errors and closes the database handle", async () => {
    const db = { close: vi.fn() };
    const warn = vi.fn();
    const heartbeat = createLocalAutomationHeartbeat({
      role: "writer",
      getSessionId: () => "session-1",
      intervalMs: 5_000,
      initDatabase: () => db,
      runHeartbeat: async () => {
        throw new Error("db locked");
      },
      setIntervalFn: vi.fn(() => ({}) as ReturnType<typeof setInterval>),
      warn,
    });

    heartbeat.start();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith("Local automation heartbeat failed: db locked"),
    );

    expect(db.close).toHaveBeenCalledOnce();
  });

  it("warns and keeps the schedule when the state database cannot be opened", async () => {
    const warn = vi.fn();
    const runHeartbeat = vi.fn(async () => {});
    const db = { close: vi.fn() };
    let intervalCallback: (() => void) | null = null;
    const initDatabase = vi
      .fn(() => db)
      .mockImplementationOnce(() => {
        throw new Error("State database uses newer OpenCandle schema version 999");
      });
    const heartbeat = createLocalAutomationHeartbeat({
      role: "writer",
      getSessionId: () => "session-1",
      intervalMs: 5_000,
      initDatabase: initDatabase as never,
      runHeartbeat: runHeartbeat as never,
      setIntervalFn: (callback) => {
        intervalCallback = callback;
        return {} as ReturnType<typeof setInterval>;
      },
      warn,
    });

    // An escaped error here is an unhandled rejection, which exits the server.
    heartbeat.start();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "Local automation heartbeat failed: State database uses newer OpenCandle schema version 999",
      ),
    );

    intervalCallback?.();
    await vi.waitFor(() => expect(runHeartbeat).toHaveBeenCalledOnce());
  });
});
