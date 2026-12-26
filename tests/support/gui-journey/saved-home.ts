import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

const FIXTURE = join(process.cwd(), "tests", "fixtures", "home-0.15.1");
const FIXTURE_CWD = "/opencandle-fixture/work";

/** Lays the home that opencandle 0.15.1 saved out for a server started in `cwd`. */
export function installSavedHome(options: {
  agentDir: string;
  openCandleHome: string;
  cwd: string;
}): void {
  const cwd = realpathSync(options.cwd);
  const sessions = join(
    options.agentDir,
    "sessions",
    `--${cwd.replace(/^\//, "").replaceAll("/", "-")}--`,
  );
  mkdirSync(sessions, { recursive: true });
  for (const file of readdirSync(join(FIXTURE, "sessions"))) {
    const saved = readFileSync(join(FIXTURE, "sessions", file), "utf8");
    writeFileSync(join(sessions, file), saved.replace(FIXTURE_CWD, cwd));
  }
  copyFileSync(join(FIXTURE, "settings.json"), join(options.agentDir, "settings.json"));
  copyFileSync(join(FIXTURE, "onboarding.json"), join(options.openCandleHome, "onboarding.json"));
  const db = new Database(join(options.openCandleHome, "state.db"));
  db.exec(savedStateSql());
  db.close();
}

/** What the app itself keeps up to date as it checks alerts, prices and reports. */
const UPKEEP_COLUMN = /^(?:last_|next_)|^(?:updated_at|provider_metadata_json)$/;

/** Every row 0.15.1 saved that `stateDb` no longer holds, apart from the app's own upkeep. */
export function missingSavedRows(stateDb: string): string[] {
  const saved = new Database(":memory:");
  const current = new Database(stateDb, { readonly: true });
  try {
    saved.exec(savedStateSql());
    const tables = saved
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all() as string[];
    const missing: string[] = [];
    for (const table of tables.filter((name) => name !== "schema_version")) {
      const columns = (saved.pragma(`table_info(${table})`) as { name: string }[])
        .map(({ name }) => name)
        .filter((name) => !UPKEEP_COLUMN.test(name));
      const rows = (db: Database.Database) =>
        db
          .prepare(`SELECT ${columns.join(", ")} FROM ${table}`)
          .all()
          .map((row) => `${table}: ${JSON.stringify(row)}`);
      const kept = new Set(rows(current));
      missing.push(...rows(saved).filter((row) => !kept.has(row)));
    }
    return missing;
  } finally {
    saved.close();
    current.close();
  }
}

function savedStateSql(): string {
  return readFileSync(join(FIXTURE, "state.sql"), "utf8");
}
