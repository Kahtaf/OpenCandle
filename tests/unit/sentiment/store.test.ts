import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SentimentStore } from "../../../src/sentiment/store.js";
import { sentimentRecord } from "../../support/sentiment-record.js";
import { tempDir } from "../../support/temp-dir.js";

const aaplRecord = (overrides: Parameters<typeof sentimentRecord>[0]) =>
  sentimentRecord({
    sentiment: { score: 0.3, confidence: 0.7, method: "keyword", tickers: ["AAPL"] },
    ...overrides,
  });

describe("SentimentStore", () => {
  let store: SentimentStore;

  beforeEach(() => {
    store = new SentimentStore(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  describe("insert", () => {
    it("returns an inserted record unchanged", () => {
      const rec = aaplRecord({ text: "AAPL earnings beat expectations" });
      store.insert([rec]);
      expect(store.getByTicker("AAPL")).toEqual([rec]);
    });

    it("observation model: same sourceId different fetchedAt creates two rows", () => {
      const rec1 = aaplRecord({ sourceId: "tweet-same", fetchedAt: "2026-04-10T12:00:00Z" });
      const rec2 = aaplRecord({ sourceId: "tweet-same", fetchedAt: "2026-04-11T12:00:00Z" });
      store.insert([rec1]);
      store.insert([rec2]);
      const results = store.getByTicker("AAPL");
      const matching = results.filter((r) => r.sourceId === "tweet-same");
      expect(matching.length).toBe(2);
    });

    it("idempotent: same source, sourceId, fetchedAt inserts only once", () => {
      const rec = aaplRecord({ sourceId: "tweet-dup", fetchedAt: "2026-04-11T12:00:00Z" });
      store.insert([rec]);
      store.insert([rec]);
      const results = store.getByTicker("AAPL");
      const matching = results.filter((r) => r.sourceId === "tweet-dup");
      expect(matching.length).toBe(1);
    });
  });

  describe("getByTicker", () => {
    it("returns records containing the ticker", () => {
      store.insert([
        sentimentRecord({
          sentiment: { score: 0.3, confidence: 0.7, method: "keyword", tickers: ["AAPL"] },
        }),
        sentimentRecord({
          sentiment: { score: -0.2, confidence: 0.6, method: "keyword", tickers: ["TSLA"] },
        }),
      ]);
      const results = store.getByTicker("AAPL");
      expect(results.length).toBe(1);
      expect(results[0].sentiment.tickers).toContain("AAPL");
    });

    it("handles dotted tickers like RY.TO", () => {
      store.insert([
        sentimentRecord({
          sentiment: { score: 0.1, confidence: 0.5, method: "keyword", tickers: ["RY.TO"] },
        }),
      ]);
      const results = store.getByTicker("RY.TO");
      expect(results.length).toBe(1);
    });
  });

  describe("getTimeSeries", () => {
    it("counts only the requested source's records when a source is given", () => {
      const fetchedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      store.insert([
        sentimentRecord({ source: "twitter", fetchedAt }),
        sentimentRecord({ source: "twitter", fetchedAt }),
        sentimentRecord({ source: "reddit", fetchedAt }),
      ]);

      const total = (source?: "twitter" | "reddit" | "web") =>
        store
          .getTimeSeries("AAPL", { days: 7, bucketHours: 24, source })
          .reduce((sum, b) => sum + b.count, 0);

      expect(total("twitter")).toBe(2);
      expect(total("reddit")).toBe(1);
      expect(total("web")).toBe(0);
      expect(total()).toBe(3);
    });

    const hourMs = 60 * 60 * 1000;
    const dayMs = 24 * hourMs;
    // Noon UTC two days ago: inside a 7-day window, away from any bucket edge.
    const noonTwoDaysAgo = (() => {
      const d = new Date(Date.now() - 2 * dayMs);
      d.setUTCHours(12, 0, 0, 0);
      return d.getTime();
    })();
    const at = (ms: number, score: number) =>
      sentimentRecord({
        fetchedAt: new Date(ms).toISOString(),
        sentiment: { score, confidence: 0.8, method: "keyword", tickers: ["AAPL"] },
      });

    it("puts two records a few seconds apart on the same day in one daily bucket", () => {
      store.insert([at(noonTwoDaysAgo, 0.2), at(noonTwoDaysAgo + 5_000, 0.6)]);

      const series = store.getTimeSeries("AAPL", { days: 7, bucketHours: 24 });

      expect(series).toHaveLength(1);
      expect(series[0].count).toBe(2);
      expect(series[0].avgScore).toBeCloseTo(0.4);
      expect(series[0].timestamp).toBe(new Date(noonTwoDaysAgo - 12 * hourMs).toISOString());
    });

    it("puts records on two different days in two daily buckets", () => {
      store.insert([at(noonTwoDaysAgo, 0.2), at(noonTwoDaysAgo + dayMs, 0.6)]);

      const series = store.getTimeSeries("AAPL", { days: 7, bucketHours: 24 });

      expect(series.map((b) => b.count)).toEqual([1, 1]);
      expect(series.map((b) => b.avgScore)).toEqual([0.2, 0.6]);
    });

    it("buckets by the hour when bucketHours is 1", () => {
      store.insert([
        at(noonTwoDaysAgo + 10_000, 0.1),
        at(noonTwoDaysAgo + 30 * 60_000, 0.3),
        at(noonTwoDaysAgo + hourMs + 5_000, 0.9),
      ]);

      const series = store.getTimeSeries("AAPL", { days: 7, bucketHours: 1 });

      expect(series.map((b) => b.timestamp)).toEqual([
        new Date(noonTwoDaysAgo).toISOString(),
        new Date(noonTwoDaysAgo + hourMs).toISOString(),
      ]);
      expect(series.map((b) => b.count)).toEqual([2, 1]);
    });
  });

  describe("prune", () => {
    it("deletes records older than N days, retains newer ones", () => {
      const dayMs = 24 * 60 * 60 * 1000;
      const old = aaplRecord({
        fetchedAt: new Date(Date.now() - 45 * dayMs).toISOString(),
        text: "old record about AAPL",
      });
      const recent = aaplRecord({
        fetchedAt: new Date(Date.now() - 10 * dayMs).toISOString(),
        text: "recent record about AAPL",
      });
      store.insert([old, recent]);
      store.prune(30);
      const results = store.getByTicker("AAPL");
      expect(results.length).toBe(1);
      expect(results[0].text).toBe("recent record about AAPL");
    });
  });

  it("drops the old search index, keeps every stored row, and reopens harmlessly", () => {
    const path = join(tempDir("sentinel-upgrade-"), "sentinel.db");
    const old = new Database(path);
    old.exec(readFileSync("tests/fixtures/sentinel/with-search-index.sql", "utf8"));
    old.close();
    const read = (sql: string) => {
      const db = new Database(path, { readonly: true });
      try {
        return db.prepare(sql).all();
      } finally {
        db.close();
      }
    };
    const rows = () => read("SELECT rowid, * FROM sentinel_records ORDER BY rowid");
    const searchObjects = () =>
      read(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' OR name LIKE 'sentinel_fts%' ORDER BY name",
      );
    const stored = rows();
    expect(stored).toHaveLength(3);
    expect(searchObjects()).not.toEqual([]);

    const upgraded = new SentimentStore(path);
    expect(upgraded.getByTicker("AAPL").map((r) => r.id)).toEqual(["row-2", "row-1"]);
    upgraded.insert([aaplRecord({ id: "new" })]);
    upgraded.close();
    expect(searchObjects()).toEqual([]);
    expect(rows().slice(0, 3)).toEqual(stored);

    const reopened = new SentimentStore(path);
    expect(rows()).toHaveLength(4);
    expect(reopened.prune(30)).toBe(3);
    expect(reopened.getByTicker("AAPL").map((r) => r.id)).toEqual(["new"]);
    reopened.close();
    expect(searchObjects()).toEqual([]);
  });
});
