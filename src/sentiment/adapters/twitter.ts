import { randomUUID } from "node:crypto";
import type { TwitterSentimentResult } from "../../types/sentiment.js";
import type { SentinelRecord } from "../types.js";

export class TwitterAdapter {
  readonly source = "twitter" as const;

  mapToRecords(result: TwitterSentimentResult, query: string): SentinelRecord[] {
    const fetchedAt = result.fetchedAt;
    return result.tweets.map((tweet) => ({
      id: randomUUID(),
      source: this.source,
      sourceId: tweet.id,
      query,
      title: null,
      text: tweet.text,
      author: tweet.author,
      url: tweet.url,
      publishedAt: tweet.created,
      fetchedAt,
      engagement: {
        score: tweet.likes,
        replies: tweet.replies,
        shares: tweet.retweets,
        views: tweet.views,
      },
      sentiment: { score: 0, confidence: 0, method: "keyword" as const, tickers: [] },
      metadata: {},
    }));
  }
}
