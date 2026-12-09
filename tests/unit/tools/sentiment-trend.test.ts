import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SentimentStore } from "../../../src/sentiment/store.js";
import { sentimentTrendTool } from "../../../src/tools/sentiment/sentiment-trend.js";

describe("get_sentiment_trend tool", () => {
  let store: SentimentStore;

  beforeEach(() => {
    store = new SentimentStore(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  it("has correct tool name", () => {
    expect(sentimentTrendTool.name).toBe("get_sentiment_trend");
  });

  it("returns no data message for empty store", async () => {
    const result = await sentimentTrendTool.executeWithStore("call-1", { query: "AAPL" }, store);
    expect(result.content[0].text).toContain("No historical sentiment data");
  });

  it("returns sparklines for populated store", async () => {
    // Seed store with data across the past 6 days (within the 7-day query window)
    const dayMs = 24 * 60 * 60 * 1000;
    for (let daysAgo = 6; daysAgo >= 0; daysAgo--) {
      const ts = new Date(Date.now() - daysAgo * dayMs).toISOString();
      store.insert([
        {
          id: `test-${daysAgo}`,
          source: "twitter",
          sourceId: `tw-${daysAgo}`,
          query: "AAPL",
          title: null,
          text: "bullish on AAPL",
          author: "@trader",
          url: "https://example.com",
          publishedAt: ts,
          fetchedAt: ts,
          engagement: { score: 10, replies: null, shares: null, views: null },
          sentiment: {
            score: 0.3 + (6 - daysAgo) * 0.05,
            confidence: 0.7,
            method: "keyword",
            tickers: ["AAPL"],
          },
          metadata: {},
        },
      ]);
    }

    const result = await sentimentTrendTool.executeWithStore(
      "call-2",
      { query: "AAPL", days: 7 },
      store,
    );
    expect(result.content[0].text).toContain("Sentiment trend");
  });

  describe("with records from two sources", () => {
    beforeEach(() => {
      const fetchedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const record = (id: string, source: "twitter" | "reddit", score: number) => ({
        id,
        source,
        sourceId: id,
        query: "AAPL",
        title: null,
        text: "AAPL chatter",
        author: null,
        url: `https://example.com/${id}`,
        publishedAt: fetchedAt,
        fetchedAt,
        engagement: { score: 1, replies: null, shares: null, views: null },
        sentiment: { score, confidence: 0.7, method: "keyword" as const, tickers: ["AAPL"] },
        metadata: {},
      });
      store.insert([
        record("tw-1", "twitter", 0.8),
        record("tw-2", "twitter", 0.6),
        record("rd-1", "reddit", -0.5),
      ]);
    });

    it("counts only the requested source's records", async () => {
      const result = await sentimentTrendTool.executeWithStore(
        "call-3",
        { query: "AAPL", source: "twitter" },
        store,
      );
      expect(result.details?.trend.source).toBe("twitter");
      expect(result.details?.trend.count).toBe(2);
      expect(result.details?.trend.avgScore).toBeCloseTo(0.7);
      expect(result.content[0].text).toContain("twitter");
      expect(result.content[0].text).toContain("Records: 2");
    });

    it("counts every source's records when no source is given", async () => {
      const result = await sentimentTrendTool.executeWithStore("call-4", { query: "AAPL" }, store);
      expect(result.details?.trend.source).toBe("aggregate");
      expect(result.details?.trend.count).toBe(3);
      expect(result.content[0].text).toContain("Records: 3");
    });

    it("says there is no data for a source with no records instead of mixing sources", async () => {
      const result = await sentimentTrendTool.executeWithStore(
        "call-5",
        { query: "AAPL", source: "web" },
        store,
      );
      expect(result.details).toBeNull();
      expect(result.content[0].text).toContain('No historical web sentiment data for "AAPL"');
    });

    it("rejects a source it does not know instead of mixing sources", async () => {
      const result = await sentimentTrendTool.executeWithStore(
        "call-6",
        { query: "AAPL", source: "bloomberg" },
        store,
      );
      expect(result.details).toBeNull();
      expect(result.content[0].text).toContain('Unknown sentiment source "bloomberg"');
    });
  });
});
