import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import type { SubredditPosts } from "../types/sentiment.js";
import { listSubredditPosts, readRedditPost, searchRedditPosts } from "./reddit-cli.js";

export async function getSubredditPosts(
  subreddit: string,
  limit: number = 25,
  query?: string,
): Promise<SubredditPosts> {
  const cacheKey = `reddit:${subreddit}:${query ?? "hot"}:${limit}`;
  const cached = cache.get<SubredditPosts>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("reddit");
    const posts = query
      ? await searchRedditPosts(query, { subreddit, limit })
      : await listSubredditPosts(subreddit, { limit });

    const result: SubredditPosts = {
      subreddit,
      postCount: posts.length,
      posts,
      fetchedAt: new Date().toISOString(),
    };

    cache.set(cacheKey, result, TTL.SENTIMENT);
    return result;
  } catch (error) {
    const stale = cache.getStale<SubredditPosts>(cacheKey, STALE_LIMIT.SENTIMENT);
    if (stale) return stale.value;
    throw error;
  }
}

export interface RedditComment {
  id: string;
  body: string;
  author: string;
  score: number;
  permalink: string;
}

const COMMENT_TTL = 30 * 60 * 1000; // 30 minutes

export async function getPostComments(
  subreddit: string,
  postId: string,
  limit: number = 5,
): Promise<RedditComment[]> {
  const cacheKey = `reddit:comments:${subreddit}:${postId}:${limit}`;
  const cached = cache.get<RedditComment[]>(cacheKey);
  if (cached) return cached;

  await rateLimiter.acquire("reddit_comments");
  const { comments } = await readRedditPost(postId, { limit });

  cache.set(cacheKey, comments, COMMENT_TTL);
  return comments;
}
