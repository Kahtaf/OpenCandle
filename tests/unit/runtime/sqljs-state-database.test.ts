import { describe, expect, it } from "vitest";
import { MarketStateService } from "../../../src/market-state/service.js";
import { MemoryStorage } from "../../../src/memory/storage.js";
import { createSqlJsStateDatabase } from "../../../src/runtime/sqljs-state-database-node.js";

describe("SqlJsStateDatabase", () => {
  it("runs the production schema and representative state services", async () => {
    const database = await createSqlJsStateDatabase();
    try {
      const version = database.prepare("SELECT version FROM schema_version LIMIT 1").get() as {
        version: number;
      };
      expect(version.version).toBeGreaterThan(0);

      const storage = new MemoryStorage(database);
      storage.upsertPreference({
        key: "risk_tolerance",
        valueJson: JSON.stringify("moderate"),
        confidence: "high",
        source: "explicit",
      });
      expect(storage.getPreference("global", "risk_tolerance")?.value_json).toBe('"moderate"');

      const marketState = new MarketStateService(database);
      marketState.addWatchlistItem({
        instrument: {
          symbol: "ASTS",
          assetType: "equity",
          name: "AST SpaceMobile, Inc.",
          exchange: "NMS",
          currency: "USD",
          provider: "test",
        },
      });
      marketState.addPortfolioLot({
        instrument: {
          symbol: "RKLB",
          assetType: "equity",
          name: "Rocket Lab USA, Inc.",
          exchange: "NMS",
          currency: "USD",
          provider: "test",
        },
        quantity: 20,
        avgCost: 18.5,
        currency: "USD",
      });

      expect(marketState.listWatchlistItems()).toHaveLength(1);
      expect(marketState.listPortfolioLots()).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it("exports bytes that reopen with state and transaction semantics intact", async () => {
    const first = await createSqlJsStateDatabase();
    first.exec("CREATE TABLE conformance (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    first.prepare("INSERT INTO conformance (value) VALUES (?)").run("persisted");
    const bytes = first.exportBytes();
    first.close();

    const restored = await createSqlJsStateDatabase(bytes);
    try {
      expect(restored.prepare("SELECT value FROM conformance LIMIT 1").get()).toEqual({
        value: "persisted",
      });

      const fail = restored.transaction(() => {
        restored.prepare("INSERT INTO conformance (value) VALUES (?)").run("rolled-back");
        throw new Error("rollback");
      });
      expect(fail).toThrow("rollback");
      expect(restored.prepare("SELECT COUNT(*) AS count FROM conformance").get()).toEqual({
        count: 1,
      });
    } finally {
      restored.close();
    }
  });

  it("keeps foreign-key enforcement enabled after exporting a live database", async () => {
    const database = await createSqlJsStateDatabase();
    try {
      database.exec("CREATE TABLE export_parent (id INTEGER PRIMARY KEY)");
      database.exec(
        "CREATE TABLE export_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES export_parent(id))",
      );

      database.exportBytes();

      expect(() =>
        database.prepare("INSERT INTO export_child (id, parent_id) VALUES (?, ?)").run(1, 999),
      ).toThrow();
      expect(database.pragma("foreign_keys", { simple: true })).toBe(1);
    } finally {
      database.close();
    }
  });

  it("binds statement parameters and reports writes the way better-sqlite3 callers expect", async () => {
    const database = await createSqlJsStateDatabase();
    try {
      database.exec(
        "CREATE TABLE binding (id INTEGER PRIMARY KEY, label TEXT, flag INTEGER, note TEXT)",
      );
      const insert = database.prepare("INSERT INTO binding (label, flag, note) VALUES (?, ?, ?)");

      expect(insert.run("first", true, undefined)).toEqual({ changes: 1, lastInsertRowid: 1 });
      expect(insert.run("second", false, "kept")).toEqual({ changes: 1, lastInsertRowid: 2 });
      // Read before the UPDATE below overwrites row 1's note.
      expect(
        database.prepare("SELECT note, typeof(note) AS kind FROM binding WHERE id = ?").get(1),
      ).toEqual({ note: null, kind: "null" });

      const named = database.prepare(
        "INSERT INTO binding (label, flag, note) VALUES ($label, $flag, $note)",
      );
      expect(named.run({ label: "third", flag: true, note: null })).toEqual({
        changes: 1,
        lastInsertRowid: 3,
      });

      expect(database.prepare("UPDATE binding SET note = ? WHERE flag = ?").run("seen", 1)).toEqual(
        { changes: 2, lastInsertRowid: 3 },
      );

      expect(database.prepare("SELECT label, flag, note FROM binding ORDER BY id").all()).toEqual([
        { label: "first", flag: 1, note: "seen" },
        { label: "second", flag: 0, note: "kept" },
        { label: "third", flag: 1, note: "seen" },
      ]);
      expect(database.prepare("SELECT label FROM binding WHERE id = ?").get(99)).toBeUndefined();
      expect(() => database.prepare("SELECT ?").get({ nested: { value: 1 } })).toThrow(
        "Unsupported SQLite bind parameter: object",
      );
    } finally {
      database.close();
    }
  });
});
