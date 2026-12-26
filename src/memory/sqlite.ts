import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname } from "node:path";
import type Database from "better-sqlite3";
import { ensureOpenCandleHomeDir, getStateDbPath } from "../infra/opencandle-paths.js";
import type { StateDatabase } from "../runtime/state-database.js";
import { CURRENT_SCHEMA_VERSION } from "../runtime/state-schema-version.js";

export { CURRENT_SCHEMA_VERSION } from "../runtime/state-schema-version.js";

const require = createRequire(import.meta.url);

type NativeDatabaseConstructor = new (
  path: string,
  options?: Database.Options,
) => Database.Database;

const CURRENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    namespace TEXT NOT NULL DEFAULT 'global',
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    confidence TEXT DEFAULT 'medium',
    source TEXT DEFAULT 'explicit',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(namespace, key)
  );

  CREATE TABLE IF NOT EXISTS workflow_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    workflow_type TEXT NOT NULL,
    input_slots_json TEXT,
    resolved_slots_json TEXT,
    defaults_used_json TEXT,
    output_summary TEXT,
    created_at TEXT NOT NULL,
    turn_type TEXT NOT NULL DEFAULT 'workflow'
  );

  CREATE TABLE IF NOT EXISTS recommendations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow_run_id INTEGER NOT NULL,
    recommendation_type TEXT NOT NULL,
    symbol TEXT,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (workflow_run_id) REFERENCES workflow_runs(id)
  );

  CREATE TABLE IF NOT EXISTS workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT,
    timestamp TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_workflow_events_run_id ON workflow_events(run_id);

  CREATE TABLE IF NOT EXISTS tool_defaults (
    tool_name TEXT NOT NULL,
    param_path TEXT NOT NULL,
    value_json TEXT NOT NULL,
    set_at TEXT NOT NULL,
    PRIMARY KEY (tool_name, param_path)
  );

  CREATE TABLE IF NOT EXISTS instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    asset_type TEXT NOT NULL,
    name TEXT,
    exchange TEXT,
    currency TEXT,
    provider TEXT NOT NULL,
    provider_metadata_json TEXT,
    last_resolved_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_instruments_symbol ON instruments(symbol);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_instruments_provider_identity
    ON instruments(provider, symbol, asset_type, IFNULL(exchange, ''));

  CREATE TABLE IF NOT EXISTS instrument_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    source_symbol TEXT NOT NULL,
    source_exchange TEXT,
    source_asset_type TEXT,
    source_id TEXT,
    raw_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_instrument_aliases_source_id
    ON instrument_aliases(source, source_id)
    WHERE source_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_instrument_aliases_source_symbol
    ON instrument_aliases(source, source_symbol, IFNULL(source_exchange, ''), IFNULL(source_asset_type, ''))
    WHERE source_id IS NULL;

  CREATE TABLE IF NOT EXISTS watchlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(name)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlists_one_default
    ON watchlists(is_default)
    WHERE is_default = 1;

  CREATE TABLE IF NOT EXISTS watchlist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watchlist_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    source TEXT,
    source_row_id TEXT,
    source_metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(watchlist_id, instrument_id),
    FOREIGN KEY (watchlist_id) REFERENCES watchlists(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_watchlist_items_source_row
    ON watchlist_items(source, source_row_id)
    WHERE source IS NOT NULL AND source_row_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS portfolios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    base_currency TEXT NOT NULL DEFAULT 'USD',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_portfolios_one_default
    ON portfolios(is_default)
    WHERE is_default = 1;

  CREATE TABLE IF NOT EXISTS portfolio_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    portfolio_id INTEGER NOT NULL,
    instrument_id INTEGER NOT NULL,
    quantity REAL NOT NULL,
    avg_cost REAL NOT NULL,
    currency TEXT NOT NULL,
    opened_at TEXT,
    notes TEXT,
    source TEXT,
    source_account_ref TEXT,
    source_lot_id TEXT,
    source_row_id TEXT,
    source_metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (portfolio_id) REFERENCES portfolios(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS idx_portfolio_lots_source_row
    ON portfolio_lots(source, source_row_id)
    WHERE source IS NOT NULL AND source_row_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_portfolio_lots_source_lot
    ON portfolio_lots(source, source_lot_id)
    WHERE source IS NOT NULL AND source_lot_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_type TEXT NOT NULL,
    scope_id INTEGER,
    instrument_id INTEGER,
    condition_type TEXT NOT NULL,
    condition_version INTEGER NOT NULL,
    condition_json TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    check_interval_seconds INTEGER,
    next_check_at TEXT,
    last_checked_at TEXT,
    last_observed_json TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    retrigger_mode TEXT NOT NULL DEFAULT 'recurring',
    last_condition_state TEXT NOT NULL DEFAULT 'unknown',
    rule_revision INTEGER NOT NULL DEFAULT 1,
    arm_cycle_id INTEGER NOT NULL DEFAULT 1,
    cooldown_seconds INTEGER,
    last_triggered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );

  CREATE TABLE IF NOT EXISTS alert_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_rule_id INTEGER NOT NULL,
    instrument_id INTEGER,
    observed_value_json TEXT,
    triggered_at TEXT NOT NULL,
    observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    provider_data_at TEXT,
    source_provider TEXT,
    cache_status TEXT NOT NULL DEFAULT 'live',
    data_delay_ms INTEGER,
    trigger_source TEXT NOT NULL DEFAULT 'manual',
    dedupe_key TEXT,
    status TEXT NOT NULL,
    message TEXT,
    FOREIGN KEY (alert_rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE,
    FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_events_dedupe
    ON alert_events(dedupe_key)
    WHERE dedupe_key IS NOT NULL;

  CREATE TABLE IF NOT EXISTS alert_check_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    status TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    checked_count INTEGER NOT NULL DEFAULT 0,
    triggered_count INTEGER NOT NULL DEFAULT 0,
    unavailable_count INTEGER NOT NULL DEFAULT 0,
    owner_id TEXT,
    error_json TEXT,
    provider_status_json TEXT
  );

  CREATE TABLE IF NOT EXISTS report_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    report_type TEXT NOT NULL,
    cadence TEXT NOT NULL,
    timezone TEXT NOT NULL,
    local_time TEXT NOT NULL,
    config_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    next_run_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS report_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_id INTEGER,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    status TEXT NOT NULL,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    scheduled_for TEXT,
    owner_id TEXT,
    artifact_path TEXT,
    summary_json TEXT,
    errors_json TEXT,
    FOREIGN KEY (template_id) REFERENCES report_templates(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS automation_runner_leases (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner_id TEXT NOT NULL,
    owner_kind TEXT NOT NULL,
    acquired_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_type TEXT NOT NULL,
    source_id INTEGER,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    payload_json TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    acknowledged_at TEXT
  );

  CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notification_event_id INTEGER NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    completed_at TEXT,
    response_json TEXT,
    error TEXT,
    FOREIGN KEY (notification_event_id) REFERENCES notification_events(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    source_label TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL,
    raw_metadata_json TEXT
  );

  CREATE TABLE IF NOT EXISTS import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    row_type TEXT NOT NULL,
    source_symbol TEXT,
    source_row_id TEXT,
    source_account_ref TEXT,
    normalized_instrument_id INTEGER,
    status TEXT NOT NULL,
    error TEXT,
    source_metadata_json TEXT,
    raw_json TEXT,
    FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE CASCADE,
    FOREIGN KEY (normalized_instrument_id) REFERENCES instruments(id) ON DELETE SET NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_import_rows_batch_source_row
    ON import_rows(batch_id, source_row_id)
    WHERE source_row_id IS NOT NULL;
`;

/** A state database OpenCandle cannot use. Its message names the file and what to do. */
export class StateDatabaseError extends Error {
  constructor(
    /** Starts with the file's path. */
    readonly problem: string,
    readonly remedy: string,
    options?: ErrorOptions,
  ) {
    super(`State database ${problem}. ${remedy}`, options);
    this.name = "StateDatabaseError";
  }
}

export function initDatabase(path: string): Database.Database {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const NativeDatabase = loadNativeDatabaseConstructor();
  let db: Database.Database | undefined;
  try {
    db = new NativeDatabase(path);
    db.pragma("busy_timeout = 5000");
    assertUsableSchema(db);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    initializeStateDatabase(db);
    return db;
  } catch (error) {
    db?.close();
    throw toStateDatabaseError(path, error);
  }
}

/** Why the state database at `path` cannot be used, or null. Never changes the file. */
export function findStateDatabaseProblem(path: string): StateDatabaseError | null {
  const NativeDatabase = loadNativeDatabaseConstructor();
  let db: Database.Database | undefined;
  try {
    db = new NativeDatabase(path, { readonly: true, fileMustExist: true });
    const integrity = db.pragma("quick_check(1)", { simple: true });
    if (integrity !== "ok") return damagedDatabaseError(path, String(integrity));
    assertUsableSchema(db);
    return null;
  } catch (error) {
    const problem = toStateDatabaseError(path, error);
    if (problem instanceof StateDatabaseError) return problem;
    throw error;
  } finally {
    db?.close();
  }
}

/** Ends a program that is starting with one plain line when its state database cannot be used. */
export function exitIfStateDatabaseIsUnusable(): void {
  try {
    initDefaultDatabase().close();
  } catch (error) {
    if (!(error instanceof StateDatabaseError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

function toStateDatabaseError(path: string, error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !code.startsWith("SQLITE_")) return error;
  const reason = (error as Error).message;
  if (code === "SQLITE_NOTADB" || code.startsWith("SQLITE_CORRUPT")) {
    return damagedDatabaseError(path, reason, error);
  }
  return new StateDatabaseError(
    `${path} could not be opened (${reason})`,
    "Check that OpenCandle can read and write this file and its folder, and that no other program has locked it.",
    { cause: error },
  );
}

function damagedDatabaseError(path: string, reason: string, cause?: unknown): StateDatabaseError {
  return new StateDatabaseError(
    `${path} is damaged (${reason})`,
    `OpenCandle left it untouched. Restore a backup of it, or move it and any ${basename(path)}-wal and ${basename(path)}-shm files elsewhere to start with empty state.`,
    { cause },
  );
}

function loadNativeDatabaseConstructor(): NativeDatabaseConstructor {
  const moduleName = ["better", "sqlite3"].join("-");
  const loaded = require(moduleName) as
    | NativeDatabaseConstructor
    | { default?: NativeDatabaseConstructor };
  const NativeDatabase = typeof loaded === "function" ? loaded : loaded.default;
  if (!NativeDatabase) throw new Error("Native SQLite driver is unavailable");
  return NativeDatabase;
}

export function initDefaultDatabase(): Database.Database {
  ensureOpenCandleHomeDir();
  return initDatabase(getStateDbPath());
}

/**
 * Tables OpenCandle owns. `schema_version` is deliberately excluded: its
 * presence says nothing about whether user data is at stake.
 */
const KNOWN_STATE_TABLES = [
  "user_preferences",
  "workflow_runs",
  "recommendations",
  "workflow_events",
  "tool_defaults",
  "instruments",
  "instrument_aliases",
  "watchlists",
  "watchlist_items",
  "portfolios",
  "portfolio_lots",
  "alert_rules",
  "alert_events",
  "alert_check_runs",
  "report_templates",
  "report_runs",
  "automation_runner_leases",
  "notification_events",
  "notification_delivery_attempts",
  "import_batches",
  "import_rows",
  // Dropped by the v7 → v8 migration, but still proof of an OpenCandle database.
  "prediction_records",
] as const;

interface SchemaMigration {
  readonly from: number;
  readonly to: number;
  readonly apply: (db: StateDatabase) => void;
}

/**
 * The ordered upgrade ladder. Each step is applied — together with the
 * schema_version write that records it — inside one transaction, so a crash or
 * failure part-way through leaves the database exactly as it was.
 *
 * v8 drops prediction_records and v9 drops watchlist item annotation columns;
 * those are explicit feature removals, every other step preserves all rows.
 */
const MIGRATIONS: readonly SchemaMigration[] = [
  { from: 2, to: 3, apply: migrateV2ToV3 },
  { from: 3, to: 4, apply: migrateV3ToV4 },
  { from: 4, to: 5, apply: migrateV4ToV5 },
  { from: 5, to: 6, apply: migrateV5ToV6 },
  { from: 6, to: 7, apply: migrateV6ToV7 },
  { from: 7, to: 8, apply: migrateV7ToV8 },
  { from: 8, to: 9, apply: migrateV8ToV9 },
];

const OLDEST_MIGRATABLE_VERSION = MIGRATIONS[0].from;

export function initializeStateDatabase(db: StateDatabase): void {
  assertUsableSchema(db);
  const currentVersion = readSchemaVersion(db);

  if (currentVersion === CURRENT_SCHEMA_VERSION) {
    // Up to date — still run CREATE TABLE IF NOT EXISTS for any missing auxiliary
    // tables (e.g. workflow_events added out-of-band).
    db.exec(CURRENT_SCHEMA);
    return;
  }

  if (currentVersion === null || currentVersion < OLDEST_MIGRATABLE_VERSION) {
    resetSchema(db);
    return;
  }

  runMigrations(db, currentVersion);
}

/** Throws, before anything is written, for a schema this build can neither read nor upgrade. */
function assertUsableSchema(db: StateDatabase): void {
  const version = readSchemaVersion(db);
  if (version !== null && version > CURRENT_SCHEMA_VERSION) {
    throw new StateDatabaseError(
      `${describeDatabaseLocation(db)} uses newer OpenCandle schema version ${version}; this build supports version ${CURRENT_SCHEMA_VERSION}`,
      "Update OpenCandle before opening this data.",
    );
  }
  if (version !== null && version >= OLDEST_MIGRATABLE_VERSION) return;

  // No ladder can reach this database. Recreating the schema is only safe on a
  // genuinely fresh (or foreign) file — never over tables that may hold saved
  // watchlists, portfolios or alerts.
  const ownTables = findKnownStateTables(db);
  if (ownTables.length === 0) return;
  throw new StateDatabaseError(
    `${describeDatabaseLocation(db)} holds ${ownTables.length} OpenCandle table(s) but ` +
      (version === null
        ? "no readable schema version"
        : `an unsupported schema version (${version})`),
    "Refusing to recreate the schema — your data was left untouched. Restore a backup, or move the file aside to start with empty state.",
  );
}

function runMigrations(db: StateDatabase, fromVersion: number): void {
  let version = fromVersion;

  for (const migration of MIGRATIONS) {
    if (migration.from !== version) continue;
    db.transaction(() => {
      migration.apply(db);
      writeSchemaVersion(db, migration.to);
    })();
    version = migration.to;
  }

  if (version !== CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `No OpenCandle migration path from schema version ${fromVersion} to ${CURRENT_SCHEMA_VERSION}; the database was left untouched.`,
    );
  }
}

function writeSchemaVersion(db: StateDatabase, version: number): void {
  const updated = db.prepare("UPDATE schema_version SET version = ?").run(version);
  if (updated.changes === 0) {
    db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(version);
  }
}

function findKnownStateTables(db: StateDatabase): string[] {
  return KNOWN_STATE_TABLES.filter((tableName) => tableExists(db, tableName));
}

function describeDatabaseLocation(db: StateDatabase): string {
  try {
    const rows = db.pragma("database_list") as Array<{ name?: string; file?: string }>;
    const main = rows.find((row) => row.name === "main");
    return main?.file ? main.file : "(in-memory)";
  } catch {
    return "(unknown location)";
  }
}

function migrateV2ToV3(db: StateDatabase): void {
  const cols = (db.pragma("table_info(workflow_runs)") as Array<{ name: string }>).map(
    (c) => c.name,
  );

  if (!cols.includes("turn_type")) {
    db.exec(`ALTER TABLE workflow_runs ADD COLUMN turn_type TEXT NOT NULL DEFAULT 'workflow'`);
  }

  // Ensure any tables or indexes added between versions are present.
  db.exec(CURRENT_SCHEMA);
}

function migrateV3ToV4(db: StateDatabase): void {
  // CURRENT_SCHEMA indexes alert_events(dedupe_key); pre-v7 tables lack the column.
  addColumnIfMissing(db, "alert_events", "dedupe_key", "TEXT");
  db.exec(CURRENT_SCHEMA);
}

function migrateV4ToV5(db: StateDatabase): void {
  addColumnIfMissing(db, "alert_events", "dedupe_key", "TEXT");
  db.exec(CURRENT_SCHEMA);
}

function migrateV5ToV6(db: StateDatabase): void {
  addColumnIfMissing(db, "import_rows", "source_row_id", "TEXT");
  addColumnIfMissing(db, "import_rows", "source_account_ref", "TEXT");
  addColumnIfMissing(db, "import_rows", "source_metadata_json", "TEXT");
}

function migrateV6ToV7(db: StateDatabase): void {
  addColumnIfMissing(db, "alert_rules", "status", "TEXT NOT NULL DEFAULT 'active'");
  addColumnIfMissing(db, "alert_rules", "retrigger_mode", "TEXT NOT NULL DEFAULT 'recurring'");
  addColumnIfMissing(db, "alert_rules", "last_condition_state", "TEXT NOT NULL DEFAULT 'unknown'");
  addColumnIfMissing(db, "alert_rules", "rule_revision", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing(db, "alert_rules", "arm_cycle_id", "INTEGER NOT NULL DEFAULT 1");

  addColumnIfMissing(db, "alert_events", "observed_at", "TEXT");
  addColumnIfMissing(db, "alert_events", "provider_data_at", "TEXT");
  addColumnIfMissing(db, "alert_events", "source_provider", "TEXT");
  addColumnIfMissing(db, "alert_events", "cache_status", "TEXT NOT NULL DEFAULT 'live'");
  addColumnIfMissing(db, "alert_events", "data_delay_ms", "INTEGER");
  addColumnIfMissing(db, "alert_events", "trigger_source", "TEXT NOT NULL DEFAULT 'manual'");
  addColumnIfMissing(db, "alert_events", "dedupe_key", "TEXT");

  addColumnIfMissing(db, "report_runs", "trigger_type", "TEXT NOT NULL DEFAULT 'manual'");
  addColumnIfMissing(db, "report_runs", "scheduled_for", "TEXT");
  addColumnIfMissing(db, "report_runs", "owner_id", "TEXT");

  if (tableExists(db, "alert_events")) {
    db.exec("UPDATE alert_events SET observed_at = triggered_at WHERE observed_at IS NULL");
  }

  db.exec(CURRENT_SCHEMA);
}

function migrateV7ToV8(db: StateDatabase): void {
  // Predictions feature removal: dropping prediction_records is the explicit,
  // documented destructive step for this table; all other rows are preserved.
  db.exec("DROP TABLE IF EXISTS prediction_records");
  db.exec(CURRENT_SCHEMA);
}

function migrateV8ToV9(db: StateDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlists_v9 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(name)
    );

    INSERT OR IGNORE INTO watchlists_v9 (id, name, is_default, created_at, updated_at)
      SELECT id, name, is_default, created_at, updated_at FROM watchlists;

    DROP TABLE IF EXISTS watchlist_items_v9;
    CREATE TABLE watchlist_items_v9 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      watchlist_id INTEGER NOT NULL,
      instrument_id INTEGER NOT NULL,
      source TEXT,
      source_row_id TEXT,
      source_metadata_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(watchlist_id, instrument_id),
      FOREIGN KEY (watchlist_id) REFERENCES watchlists_v9(id) ON DELETE CASCADE,
      FOREIGN KEY (instrument_id) REFERENCES instruments(id) ON DELETE RESTRICT
    );

    INSERT OR IGNORE INTO watchlist_items_v9 (
      id, watchlist_id, instrument_id, source, source_row_id, source_metadata_json, created_at, updated_at
    )
      SELECT id, watchlist_id, instrument_id, source, source_row_id, source_metadata_json, created_at, updated_at
      FROM watchlist_items;

    DROP TABLE watchlist_items;
    DROP TABLE watchlists;
    ALTER TABLE watchlists_v9 RENAME TO watchlists;
    ALTER TABLE watchlist_items_v9 RENAME TO watchlist_items;
  `);
  db.exec(CURRENT_SCHEMA);
}

function addColumnIfMissing(
  db: StateDatabase,
  tableName: string,
  columnName: string,
  definition: string,
): void {
  const cols = (db.pragma(`table_info(${tableName})`) as Array<{ name: string }>).map(
    (c) => c.name,
  );
  if (cols.length === 0) {
    if (!tableExists(db, tableName)) return;
  }
  if (!cols.includes(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function tableExists(db: StateDatabase, tableName: string): boolean {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name: string } | undefined;
  return table != null;
}

function readSchemaVersion(db: StateDatabase): number | null {
  if (!tableExists(db, "schema_version")) {
    return null;
  }

  const row = db.prepare("SELECT version FROM schema_version LIMIT 1").get() as
    | { version: number }
    | undefined;
  return row?.version ?? null;
}

function resetSchema(db: StateDatabase): void {
  // Only reached when no OpenCandle table exists; an unreadable schema_version may.
  db.exec("DROP TABLE IF EXISTS schema_version");
  db.exec(CURRENT_SCHEMA);
  db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(CURRENT_SCHEMA_VERSION);
}
