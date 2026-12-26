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
import type { RedditComment } from "./reddit.js";

const RDT: JsonCli = {
  binary: "rdt",
  tool: "rdt",
  label: "rdt-cli",
  installCmd: "uv tool install rdt-cli",
};

export interface RdtPost {
  readonly id: string;
  readonly title: string;
  readonly selftext: string;
  readonly author: string;
  readonly score: number;
  readonly comments: number;
  readonly subreddit?: string;
  readonly url: string;
  readonly permalink?: string;
  readonly created: string;
}

interface RawRdtPost {
  readonly id?: unknown;
  readonly title?: unknown;
  readonly selftext?: unknown;
  readonly author?: unknown;
  readonly score?: unknown;
  readonly num_comments?: unknown;
  readonly subreddit?: unknown;
  readonly url?: unknown;
  readonly permalink?: unknown;
  readonly created_utc?: unknown;
}

interface RawRdtComment {
  readonly id?: unknown;
  readonly body?: unknown;
  readonly author?: unknown;
  readonly score?: unknown;
  readonly permalink?: unknown;
}

/** What `rdt read --json` returns from 0.4.2 on; 0.4.1 returns Reddit's own pair of listings. */
interface RdtReadObject {
  readonly post?: RawRdtPost;
  readonly comments?: RawRdtComment[];
}

interface RdtListingChild<T> {
  readonly kind?: string;
  readonly data?: T;
}

interface RdtListing<T> {
  readonly data?: {
    readonly children?: Array<RdtListingChild<T>>;
  };
}

let commandRunner: CliCommandRunner = runCliCommand;

export function setRdtCommandRunnerForTests(runner: CliCommandRunner): void {
  commandRunner = runner;
}

export function resetRdtCommandRunnerForTests(): void {
  commandRunner = runCliCommand;
}

export async function searchRedditPosts(
  query: string,
  opts: { subreddit?: string; limit: number },
): Promise<RdtPost[]> {
  const args = ["search", query];
  if (opts.subreddit) {
    args.push("--subreddit", opts.subreddit);
  }
  args.push("--json", "--compact", "-n", String(opts.limit));
  const data = await runRdt<RawRdtPost[]>(args);
  if (!Array.isArray(data)) {
    throw new ExternalToolError(RDT.tool, "rdt-cli returned invalid search data");
  }
  return data.map(adaptPost).filter((post) => post.id.length > 0);
}

export async function listSubredditPosts(
  subreddit: string,
  opts: { limit: number },
): Promise<RdtPost[]> {
  const data = await runRdt<RawRdtPost[]>([
    "sub",
    subreddit,
    "--json",
    "--compact",
    "-n",
    String(opts.limit),
  ]);
  if (!Array.isArray(data)) {
    throw new ExternalToolError(RDT.tool, "rdt-cli returned invalid subreddit data");
  }
  return data.map((raw) => adaptPost({ ...raw, subreddit })).filter((post) => post.id.length > 0);
}

export async function readRedditPost(
  postId: string,
  opts: { limit: number },
): Promise<{ post: RdtPost; comments: RedditComment[] }> {
  const data = await runRdt<Array<RdtListing<RawRdtPost | RawRdtComment>> | RdtReadObject>([
    "read",
    postId,
    "--json",
    "-n",
    String(opts.limit),
  ]);
  let rawPost: RawRdtPost | undefined;
  let rawComments: Array<RawRdtComment | undefined>;
  if (Array.isArray(data)) {
    rawPost = data[0]?.data?.children?.find((child) => child.kind === "t3")?.data;
    rawComments = (data[1]?.data?.children ?? [])
      .filter((child) => child.kind === "t1")
      .map((child) => child.data);
  } else if (data !== null && typeof data === "object" && Array.isArray(data.comments)) {
    rawPost = data.post;
    rawComments = data.comments;
  } else {
    throw new ExternalToolError(RDT.tool, "rdt-cli returned invalid read data");
  }
  if (!rawPost) {
    throw new ExternalToolError(RDT.tool, "rdt-cli read output did not include a post");
  }

  const post = adaptPost(rawPost);
  const comments = rawComments
    .map((comment) => adaptComment(comment, post.permalink))
    .filter((comment): comment is RedditComment => comment !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit);

  return { post, comments };
}

async function runRdt<T>(args: readonly string[]): Promise<T> {
  const data = await runJsonCli<T>(RDT, commandRunner, args);
  if (data === undefined) throw new ExternalToolError(RDT.tool, "rdt-cli returned no data");
  return data;
}

function adaptPost(raw: RawRdtPost): RdtPost {
  const permalink = stringValue(raw.permalink);
  const url = stringValue(raw.url) || (permalink ? `https://reddit.com${permalink}` : "");
  return {
    id: stringValue(raw.id),
    title: stringValue(raw.title),
    selftext: stringValue(raw.selftext),
    author: stringValue(raw.author) || "unknown",
    score: numberValue(raw.score),
    comments: numberValue(raw.num_comments),
    subreddit: stringValue(raw.subreddit) || undefined,
    url,
    permalink: permalink || undefined,
    created: normalizeExternalTimestamp(raw.created_utc),
  };
}

function adaptComment(
  raw: RawRdtComment | undefined,
  postPermalink?: string,
): RedditComment | null {
  if (!raw || typeof raw.body !== "string" || raw.body.length === 0) return null;
  const permalink = stringValue(raw.permalink) || postPermalink || "";
  return {
    id: stringValue(raw.id),
    body: raw.body,
    author: stringValue(raw.author) || "unknown",
    score: numberValue(raw.score),
    permalink: permalink ? `https://reddit.com${permalink}` : "",
  };
}
