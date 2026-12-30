import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SentimentPipeline } from "../../../src/sentiment/pipeline.js";
import { SentimentStore } from "../../../src/sentiment/store.js";
import { SENTIMENT_CONFIG } from "../../helpers/sentiment-config.js";
import { sentimentRecord } from "../../support/sentiment-record.js";

describe("SentimentPipeline", () => {
  let store: SentimentStore;
  let pipeline: SentimentPipeline;

  beforeEach(() => {
    store = new SentimentStore(":memory:");
    pipeline = new SentimentPipeline(store, SENTIMENT_CONFIG);
  });

  afterEach(() => {
    store.close();
  });

  it("scores records via keyword scorer", async () => {
    const records = [
      sentimentRecord({ text: "bullish on AAPL, moon incoming" }),
      sentimentRecord({ text: "crash is coming, sell everything", source: "reddit" }),
    ];

    const result = await pipeline.processRecords(records, "AAPL");
    expect(result.fresh).toHaveLength(2);
    expect(result.fresh[0].sentiment.score).toBeGreaterThan(0);
    expect(result.fresh[1].sentiment.score).toBeLessThan(0);
    expect(result.fresh[0].sentiment.method).toBe("keyword");
    expect(result.insight?.positiveDrivers[0]?.label).toBe("bullish");
    expect(result.insight?.negativeDrivers[0]?.label).toBe("crash");
    expect(result.insight?.confidence.level).toBe("medium");
  });

  it("inserts scored records into store", async () => {
    const records = [sentimentRecord({ text: "bullish on $AAPL" })];
    await pipeline.processRecords(records, "AAPL");

    const stored = store.getByTicker("AAPL");
    expect(stored).toHaveLength(1);
  });

  it("returns null trend when store was empty before this fetch", async () => {
    const records = [sentimentRecord({ text: "bullish on AAPL" })];
    const result = await pipeline.processRecords(records, "AAPL");
    expect(result.trend).toBeNull();
  });

  it("returns trend when store has prior history", async () => {
    // Seed store with prior data across 2 time buckets (within the 7-day trend window)
    const day = 24 * 60 * 60 * 1000;
    const oldRecords = [
      sentimentRecord({
        text: "bearish AAPL crash",
        fetchedAt: new Date(Date.now() - 4 * day).toISOString(),
      }),
      sentimentRecord({
        text: "bullish AAPL moon",
        fetchedAt: new Date(Date.now() - 3 * day).toISOString(),
      }),
    ];
    store.insert(
      oldRecords.map((r) => ({
        ...r,
        sentiment: { score: 0.3, confidence: 0.5, method: "keyword" as const, tickers: ["AAPL"] },
      })),
    );

    const freshRecords = [sentimentRecord({ text: "bullish on AAPL" })];
    const result = await pipeline.processRecords(freshRecords, "AAPL");
    expect(result.trend).toHaveLength(1);
  });

  it("handles empty input", async () => {
    const result = await pipeline.processRecords([], "AAPL");
    expect(result.fresh).toEqual([]);
  });

  it("returns divergence when sources diverge", async () => {
    // Create enough records per source for divergence detection
    const twitterRecords = Array.from({ length: 6 }, (_, i) =>
      sentimentRecord({ source: "twitter", sourceId: `tw-${i}`, text: "bullish moon rocket" }),
    );
    const webRecords = Array.from({ length: 6 }, (_, i) =>
      sentimentRecord({ source: "web", sourceId: `web-${i}`, text: "crash sell dump bearish" }),
    );

    const result = await pipeline.processRecords([...twitterRecords, ...webRecords], "AAPL");
    expect(result.divergence?.detected).toBe(true);
  });

  it("caps aggregate representative items while preserving full sample size", async () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      sentimentRecord({ sourceId: `src-${i}`, text: `bullish breakout ${i}` }),
    );

    const result = await pipeline.processRecords(records, "AAPL");

    expect(result.insight?.sampleSize).toBe(12);
    expect(result.insight?.representativeItems).toHaveLength(8);
    expect(result.insight?.method).toBe("deterministic-keyword-v1");
  });
});
