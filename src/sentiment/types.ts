import type { SentimentInsight } from "../types/sentiment.js";

export const SENTIMENT_SOURCES = ["twitter", "reddit", "web", "finnhub"] as const;
export type SentimentSource = (typeof SENTIMENT_SOURCES)[number];

export interface SentinelEngagement {
  score: number;
  replies: number | null;
  shares: number | null;
  views: number | null;
}

export interface SentinelSentiment {
  score: number; // -1.0 to +1.0
  confidence: number; // 0.0 to 1.0
  method: "keyword"; // v1 is keyword-only; future: "llm"
  tickers: string[];
}

export interface SentinelRecord {
  id: string;
  source: SentimentSource;
  sourceId: string;
  query: string;
  title: string | null;
  text: string;
  author: string | null;
  url: string;
  publishedAt: string | null;
  fetchedAt: string;
  engagement: SentinelEngagement;
  sentiment: SentinelSentiment;
  metadata: Record<string, unknown>;
}

export interface TrendBucket {
  timestamp: string;
  avgScore: number;
  count: number;
}

export interface TrendResult {
  source: SentimentSource | "aggregate";
  sparkline: string;
  avgScore: number;
  count: number;
  direction: "rising" | "falling" | "stable";
  delta: number;
}

export interface DivergenceResult {
  detected: boolean;
  retailAvg: number | null;
  newsAvg: number | null;
  gap: number | null;
  message: string;
}

export interface SentimentSummary {
  fresh: SentinelRecord[];
  trend: TrendResult[] | null;
  divergence: DivergenceResult | null;
  warnings: string[];
  insight?: SentimentInsight;
}
