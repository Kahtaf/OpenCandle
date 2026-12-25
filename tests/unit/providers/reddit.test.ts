import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import {
  getPostComments,
  getSubredditPosts,
  scoreSentiment,
} from "../../../src/providers/reddit.js";
import {
  resetRdtCommandRunnerForTests,
  setRdtCommandRunnerForTests,
} from "../../../src/providers/reddit-cli.js";
import commentsFixture from "../../fixtures/rdt-cli/read-1u1jsys.json";
import fixture from "../../fixtures/rdt-cli/sub-stocks.json";

describe("reddit provider", () => {
  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    resetRdtCommandRunnerForTests();
    vi.restoreAllMocks();
  });

  it("maps a subreddit listing to posts, ticker mentions and sentiment", async () => {
    setRdtCommandRunnerForTests(
      vi.fn().mockResolvedValue({ code: 0, stdout: JSON.stringify(fixture), stderr: "" }),
    );

    const result = await getSubredditPosts("wallstreetbets", 25);
    expect(result.subreddit).toBe("wallstreetbets");
    expect(result.postCount).toBe(1);
    expect(result.posts[0]).toMatchObject({
      id: "abc123",
      author: "stock_guru",
      title: expect.stringContaining("$AAPL"),
      selftext: expect.stringContaining("Apple just reported"),
      score: 542,
    });
    expect(result.topMentions).toContain("AAPL");
    expect(result.sentimentScore).toBeGreaterThan(0);
    expect(result.bullishCount).toBeGreaterThanOrEqual(1);
  });

  it("caches results", async () => {
    const runner = vi
      .fn()
      .mockResolvedValue({ code: 0, stdout: JSON.stringify(fixture), stderr: "" });
    setRdtCommandRunnerForTests(runner);

    await getSubredditPosts("wallstreetbets", 25);
    await getSubredditPosts("wallstreetbets", 25);
    expect(runner).toHaveBeenCalledTimes(1);
  });
});

describe("getPostComments", () => {
  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    resetRdtCommandRunnerForTests();
    vi.restoreAllMocks();
  });

  it("extracts top N comments by score", async () => {
    setRdtCommandRunnerForTests(
      vi.fn().mockResolvedValue({ code: 0, stdout: JSON.stringify(commentsFixture), stderr: "" }),
    );

    const comments = await getPostComments("stocks", "1u1jsys", 5);
    expect(comments).toHaveLength(2);
    expect(comments[0].author).toBe("launch_bull");
    expect(comments[0].score).toBe(41);
    expect(comments[0].body).toContain("bullish");
  });

  it("caches comments with 30-min TTL", async () => {
    const runner = vi
      .fn()
      .mockResolvedValue({ code: 0, stdout: JSON.stringify(commentsFixture), stderr: "" });
    setRdtCommandRunnerForTests(runner);

    await getPostComments("stocks", "1u1jsys", 5);
    await getPostComments("stocks", "1u1jsys", 5);
    expect(runner).toHaveBeenCalledTimes(1);
  });
});

describe("scoreSentiment", () => {
  it("does not count sentiment terms inside ordinary words", () => {
    const posts = [{ title: "New drug approved" }, { title: "Subscription revenue tripled" }];
    expect(scoreSentiment(posts)).toEqual({ score: 0, bullish: 0, bearish: 0 });
  });

  it("returns positive score for bullish posts", () => {
    const posts = [
      { title: "Time to buy the dip! Moon incoming!" },
      { title: "So bullish on this breakout" },
    ];
    const result = scoreSentiment(posts);
    expect(result.score).toBeGreaterThan(0);
    expect(result.score).toBeLessThanOrEqual(1);
    expect(result.bullish).toBeGreaterThan(0);
  });

  it("returns negative score for bearish posts", () => {
    const posts = [
      { title: "This stock is going to crash hard" },
      { title: "Time to sell, bubble is about to dump" },
    ];
    const result = scoreSentiment(posts);
    expect(result.score).toBeLessThan(0);
    expect(result.score).toBeGreaterThanOrEqual(-1);
    expect(result.bearish).toBeGreaterThan(0);
  });

  it("does not find sentiment terms inside ordinary words", () => {
    expect(
      scoreSentiment([{ title: "FDA approves new drug" }, { title: "New trip description" }]),
    ).toEqual({ score: 0, bullish: 0, bearish: 0 });
  });

  it("counts market words built on a sentiment term", () => {
    expect(
      scoreSentiment([{ title: "Selloff deepens as sellers pile in" }, { title: "Buyers return" }]),
    ).toMatchObject({ bullish: 1, bearish: 2 });
    expect(scoreSentiment([{ title: "Was this a rugpull?" }])).toMatchObject({ bearish: 1 });
  });

  it("returns 0 for neutral posts with no sentiment words", () => {
    const posts = [
      { title: "Fed decision tomorrow - what are your plays?" },
      { title: "Earnings report coming next week" },
    ];
    const result = scoreSentiment(posts);
    expect(result.score).toBe(0);
    expect(result.bullish).toBe(0);
    expect(result.bearish).toBe(0);
  });

  it("returns balanced score for mixed sentiment", () => {
    const posts = [{ title: "I'm bullish but this could crash" }];
    const result = scoreSentiment(posts);
    // 1 bullish + 1 bearish = score of 0
    expect(result.score).toBe(0);
    expect(result.bullish).toBe(1);
    expect(result.bearish).toBe(1);
  });
});
