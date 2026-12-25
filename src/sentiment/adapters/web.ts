import { randomUUID } from "node:crypto";
import type { WebSearchEnvelope } from "../../types/sentiment.js";
import type { SentinelRecord } from "../types.js";

export class WebAdapter {
  readonly source = "web" as const;

  mapToRecords(envelope: WebSearchEnvelope, query: string): SentinelRecord[] {
    const fetchedAt = envelope.fetchedAt;
    return envelope.results.map((result) => ({
      id: randomUUID(),
      source: this.source,
      sourceId: canonicalizeUrl(result.url),
      query,
      title: result.title,
      text: result.snippet,
      author: result.source,
      url: result.url,
      publishedAt: result.published,
      fetchedAt,
      engagement: {
        score: 0,
        replies: null,
        shares: null,
        views: null,
      },
      sentiment: { score: 0, confidence: 0, method: "keyword" as const, tickers: [] },
      metadata: { category: result.category, provider: envelope.provider },
    }));
  }
}

/** The page's URL without its fragment. The query stays: it can be what names the page. */
function canonicalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.origin + parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}
