import { describe, expect, it } from "vitest";
import { extractRunSources } from "../../../gui/web/src/features/chat/run-sources.js";
import { RedditAdapter } from "../../../src/sentiment/adapters/reddit.js";

describe("extractRunSources", () => {
  it("keeps the words of an untitled sentiment record so its tile is not a bare URL", () => {
    const [comment] = new RedditAdapter().mapCommentsToRecords(
      [
        {
          id: "c1",
          body: "Margins look stretched here.",
          author: "someone",
          score: 12,
          permalink: "https://reddit.com/r/stocks/comments/p1/c1",
        } as never,
      ],
      "p1",
      "stocks",
      "ABCD",
    );

    const sources = extractRunSources({
      steps: [{ name: "get_reddit_sentiment", result: { details: { records: [comment] } } }],
    });

    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      url: "https://reddit.com/r/stocks/comments/p1/c1",
      title: null,
      snippet: "Margins look stretched here.",
    });
  });
});
