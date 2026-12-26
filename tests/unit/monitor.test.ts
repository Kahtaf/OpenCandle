import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MarketStateService } from "../../src/market-state/service.js";
import { initDatabase } from "../../src/memory/sqlite.js";

const DUE_AT = "2026-03-08T12:00:00.000Z";
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("opencandle monitor", () => {
  it.each([
    { args: [], signal: "SIGINT", exitCode: 0 },
    { args: ["--once"], signal: "SIGTERM", exitCode: 143 },
  ] as const)(
    "stopped with $signal during its first check ($args) frees the runner lease and keeps the report due",
    async ({ args, signal, exitCode }) => {
      const home = mkdtempSync(join(tmpdir(), "opencandle-monitor-stop-"));
      homes.push(home);
      const read = <T>(use: (service: MarketStateService) => T): T => {
        const db = initDatabase(join(home, "state.db"));
        try {
          return use(new MarketStateService(db));
        } finally {
          db.close();
        }
      };
      read((service) => {
        service.addWatchlistItem({
          instrument: { symbol: "AAPL", assetType: "equity", provider: "yahoo" },
        });
        service.createReportTemplate({
          name: "Morning watchlist",
          reportType: "watchlist_daily",
          cadence: "daily",
          timezone: "America/Toronto",
          localTime: "08:00",
          config: { targets: { default_watchlist: true } },
          nextRunAt: DUE_AT,
        });
      });
      // A network that never answers, so the first check is still running.
      const preload = join(home, "hang-fetch.mjs");
      writeFileSync(
        preload,
        `setInterval(() => {}, 1000);
       globalThis.fetch = () => { console.log("FETCHING"); return new Promise(() => {}); };`,
      );

      const child = spawn(
        process.execPath,
        [
          "--import",
          import.meta.resolve("tsx"),
          "--import",
          preload,
          resolve("src/monitor.ts"),
          ...args,
        ],
        // Not the checkout, whose .env the monitor would read.
        {
          cwd: home,
          env: { ...process.env, OPENCANDLE_HOME: home },
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      const closed = once(child, "close");
      try {
        let output = "";
        await new Promise<void>((started, failed) => {
          child.stdout.on("data", (chunk) => {
            output += String(chunk);
            if (output.includes("FETCHING")) started();
          });
          void closed.then(() => failed(new Error(`monitor exited early: ${output}`)));
        });
        expect(read((service) => service.getAutomationRunnerLease())).not.toBeNull();

        child.kill(signal);
        expect((await closed)[0]).toBe(exitCode);
      } finally {
        child.kill("SIGKILL");
      }

      expect(read((service) => service.getAutomationRunnerLease())).toBeNull();
      expect(read((service) => service.listReportTemplates())[0].nextRunAt).toBe(DUE_AT);
    },
    30_000,
  );

  it("names an unusable state database in one plain error", async () => {
    const home = mkdtempSync(join(tmpdir(), "opencandle-monitor-broken-"));
    homes.push(home);
    const path = join(home, "state.db");
    writeFileSync(path, "not a database ".repeat(400));

    const child = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), resolve("src/monitor.ts"), "--once"],
      { cwd: home, env: { ...process.env, OPENCANDLE_HOME: home }, stdio: "pipe" },
    );
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += String(chunk);
    });
    expect((await once(child, "close"))[0]).toBe(1);

    expect(errors).toContain(`State database ${path} is damaged`);
    expect(errors.trim().split("\n")).toHaveLength(1);
  }, 30_000);
});
