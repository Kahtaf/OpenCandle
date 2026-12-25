import type { TwitterTweet } from "../types/sentiment.js";
import {
  type CliCommandRunner,
  type JsonCli,
  normalizeExternalTimestamp,
  numberValue,
  runCliCommand,
  runJsonCli,
  stringValue,
} from "./external-cli-utils.js";
import { ExternalToolError } from "./external-tool-error.js";

const TWITTER_CLI: JsonCli = {
  binary: "twitter",
  tool: "twitter-cli",
  label: "twitter-cli",
  installCmd: "uv tool install twitter-cli",
};

export interface RawTweet {
  readonly id?: string;
  readonly text?: string;
  readonly author?: {
    readonly username?: string;
    readonly screenName?: string;
    readonly name?: string;
  };
  readonly username?: string;
  readonly url?: string;
  readonly permanentUrl?: string;
  readonly createdAt?: string | number;
  readonly created_at?: string | number;
  readonly likeCount?: number;
  readonly likes?: number;
  readonly retweetCount?: number;
  readonly retweets?: number;
  readonly replyCount?: number;
  readonly replies?: number;
  readonly viewCount?: number | null;
  readonly views?: number | null;
  readonly metrics?: {
    readonly likes?: number;
    readonly retweets?: number;
    readonly replies?: number;
    readonly views?: number | null;
  };
}

let commandRunner: CliCommandRunner = runCliCommand;

export function setTwitterCliCommandRunnerForTests(runner: CliCommandRunner): void {
  commandRunner = runner;
}

export function resetTwitterCliCommandRunnerForTests(): void {
  commandRunner = runCliCommand;
}

export async function searchTweets(query: string, max = 20): Promise<TwitterTweet[]> {
  const data = await runJsonCli<RawTweet[]>(TWITTER_CLI, commandRunner, [
    "search",
    query,
    "--max",
    String(max),
    "-t",
    "Latest",
    "--json",
  ]);

  if (!Array.isArray(data)) {
    throw new ExternalToolError(TWITTER_CLI.tool, "twitter-cli returned invalid tweet data");
  }
  return data.map(adaptRawTweet);
}

function adaptRawTweet(raw: RawTweet): TwitterTweet {
  const id = stringValue(raw.id);
  const canonicalUrl = /^[1-9]\d*$/.test(id) ? `https://x.com/i/status/${id}` : "";
  return {
    id,
    text: stringValue(raw.text).slice(0, 280),
    author:
      stringValue(raw.author?.username) ||
      stringValue(raw.author?.screenName) ||
      stringValue(raw.username) ||
      "unknown",
    likes: numberValue(raw.metrics?.likes ?? raw.likeCount ?? raw.likes),
    retweets: numberValue(raw.metrics?.retweets ?? raw.retweetCount ?? raw.retweets),
    replies: numberValue(raw.metrics?.replies ?? raw.replyCount ?? raw.replies),
    views: nullableNumberValue(raw.metrics?.views ?? raw.viewCount ?? raw.views),
    url: canonicalUrl || stringValue(raw.url ?? raw.permanentUrl),
    created: normalizeExternalTimestamp(raw.createdAt ?? raw.created_at),
  };
}

function nullableNumberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
