import type { SentinelRecord } from "../../src/sentiment/types.js";

const randomId = () => Math.random().toString(36).slice(2, 8);

export function sentimentRecord(overrides: Partial<SentinelRecord> = {}): SentinelRecord {
  return {
    id: `test-${randomId()}`,
    source: "twitter",
    sourceId: `src-${randomId()}`,
    query: "AAPL",
    title: null,
    text: "bullish on AAPL",
    author: "@trader",
    url: "https://example.com",
    publishedAt: "2026-04-11T12:00:00Z",
    fetchedAt: new Date().toISOString(),
    engagement: { score: 10, replies: null, shares: null, views: null },
    sentiment: { score: 0, confidence: 0, method: "keyword", tickers: [] },
    metadata: {},
    ...overrides,
  };
}
