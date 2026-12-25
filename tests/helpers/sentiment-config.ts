import type { SentimentConfig } from "../../src/config.js";

/** The sentiment settings `getConfig()` resolves when config.json sets none. */
export const SENTIMENT_CONFIG: SentimentConfig = {
  retentionDays: 30,
  defaultSubreddits: ["wallstreetbets", "stocks", "investing", "options"],
  commentsPerPost: 5,
  divergenceThreshold: 0.4,
  minUsefulSampleSize: 10,
  maxInsightDriversPerPolarity: 3,
  maxRepresentativeItemsPerSource: 5,
  maxAggregateRepresentativeItems: 8,
  maxNotableClaims: 5,
};
