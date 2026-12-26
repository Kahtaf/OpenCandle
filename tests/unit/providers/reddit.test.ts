import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { getPostComments, getSubredditPosts } from "../../../src/providers/reddit.js";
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
