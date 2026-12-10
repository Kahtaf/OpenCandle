/**
 * Shape and sanity checks for the nightly live provider canary
 * (`tests/e2e/providers.test.ts`), plus its retry/skip policy.
 *
 * The checks assert structure and plausibility of live data (finite positive
 * prices, ordered dated bars, bounded index values, matching identifiers),
 * never specific market values. Each check throws an `AssertionError` with a
 * message naming the field that drifted, so a provider shape change fails the
 * canary instead of passing on any non-null response.
 *
 * Kept free of provider imports so the checks are unit-testable without live
 * APIs (`tests/agent-tools/provider-canary-checks.test.ts`).
 */

import assert from "node:assert/strict";
import { redactSecretText } from "../../src/infra/secret-redaction.js";
import type { RedditComment } from "../../src/providers/reddit.js";
import type {
  CompanyOverview,
  EarningsData,
  FinancialStatement,
} from "../../src/types/fundamentals.js";
import type { FredSeries } from "../../src/types/macro.js";
import type { CryptoPrice, OHLCV, StockQuote } from "../../src/types/market.js";
import type { RiskMetrics } from "../../src/types/portfolio.js";
import type { PredictionMarketQuote } from "../../src/types/prediction-markets.js";
import type { FearGreedData, RedditSentimentResult } from "../../src/types/sentiment.js";
import {
  type CanaryCase,
  messageOf,
  redactReason,
  skip,
  verifyHistoryPayload,
} from "./live-canary-results.js";

// Environment limitations, not provider drift: shared CI runner IPs get
// rate-limited (the provider is reachable, which is what the canary tracks),
// external CLI tools such as rdt need a browser session no runner has, and a
// free Alpha Vantage key has no entitlement to premium endpoints such as
// OVERVIEW (same skip as `provider-contract-market.ts`).
// Genuine outages (network errors, 5xx, shape changes) still fail.
export const ENVIRONMENT_LIMITATIONS =
  /HTTP 429|Too Many Requests|rate limited|is not installed|Alpha Vantage entitlement unavailable/i;

/** Allowed clock skew between a provider timestamp and this machine. */
const FUTURE_SKEW_MS = 5 * 60_000;

function positive(value: unknown, field: string): asserts value is number {
  assert(
    typeof value === "number" && Number.isFinite(value) && value > 0,
    `${field} is not a positive finite number`,
  );
}

function finite(value: unknown, field: string): asserts value is number {
  assert(typeof value === "number" && Number.isFinite(value), `${field} is not a finite number`);
}

function nonEmpty(value: unknown, field: string): asserts value is string {
  assert(typeof value === "string" && value.trim() !== "", `${field} is missing`);
}

/** A parseable date or timestamp string that is not in the future. */
function pastDate(value: unknown, field: string, now: number): void {
  nonEmpty(value, field);
  const epoch = Date.parse(value);
  assert(Number.isFinite(epoch), `${field} is not a valid date`);
  assert(epoch <= now + FUTURE_SKEW_MS, `${field} is in the future`);
}

function sameSymbol(actual: unknown, expected: string, field: string): void {
  nonEmpty(actual, field);
  assert.equal(actual.toUpperCase(), expected.toUpperCase(), `${field} does not match request`);
}

export function assertStockQuote(quote: StockQuote, symbol: string, now = Date.now()): void {
  assert(quote && typeof quote === "object", "quote is not an object");
  sameSymbol(quote.symbol, symbol, "quote symbol");
  positive(quote.price, "quote price");
  positive(quote.previousClose, "quote previousClose");
  positive(quote.open, "quote open");
  positive(quote.high, "quote high");
  positive(quote.low, "quote low");
  assert(
    quote.high >= Math.max(quote.open, quote.price) &&
      quote.low <= Math.min(quote.open, quote.price),
    "quote session OHLC is incoherent",
  );
  finite(quote.change, "quote change");
  finite(quote.changePercent, "quote changePercent");
  assert(
    typeof quote.volume === "number" && Number.isFinite(quote.volume) && quote.volume >= 0,
    "quote volume is not a finite non-negative number",
  );
  assert(
    typeof quote.currency === "string" && /^[A-Z]{3}$/.test(quote.currency),
    "quote currency is not an ISO code",
  );
  pastDate(quote.asOf, "quote asOf", now);
}

/**
 * A non-empty array of bars with positive OHLC, structural bounds, and strictly
 * increasing days (shared with the release smoke verifier).
 */
export function assertHistoryBars(bars: OHLCV[], minBars = 1): void {
  const verdict = verifyHistoryPayload(bars);
  assert.equal(verdict.status, "passed", verdict.reason ?? "history payload invalid");
  assert(bars.length >= minBars, `history has ${bars.length} bars, expected at least ${minBars}`);
}

export function assertCryptoPrice(price: CryptoPrice, id: string, now = Date.now()): void {
  assert(price && typeof price === "object", "crypto price is not an object");
  assert.equal(price.id, id, "crypto id does not match request");
  nonEmpty(price.symbol, "crypto symbol");
  nonEmpty(price.name, "crypto name");
  positive(price.price, "crypto price");
  positive(price.marketCap, "crypto marketCap");
  positive(price.volume24h, "crypto volume24h");
  positive(price.high24h, "crypto high24h");
  positive(price.low24h, "crypto low24h");
  assert(price.high24h >= price.low24h, "crypto 24h high is below 24h low");
  finite(price.changePercent24h, "crypto changePercent24h");
  pastDate(price.asOf, "crypto asOf", now);
}

/**
 * CoinGecko OHLC history: the provider maps its OHLC endpoint without volume,
 * so only positive OHLC, structural bounds and ascending timestamps apply.
 */
export function assertCryptoHistory(bars: OHLCV[], minBars = 1, now = Date.now()): void {
  assert(Array.isArray(bars), "crypto history is not an array");
  assert(bars.length >= minBars, `crypto history has ${bars.length} bars, expected ${minBars}+`);
  let previous = Number.NEGATIVE_INFINITY;
  for (const [index, bar] of bars.entries()) {
    for (const field of ["open", "high", "low", "close"] as const) {
      positive(bar[field], `crypto bar ${index} ${field}`);
    }
    assert(
      bar.high >= Math.max(bar.open, bar.close, bar.low) &&
        bar.low <= Math.min(bar.open, bar.close, bar.high),
      `crypto bar ${index} OHLC is incoherent`,
    );
    const epoch = bar.timestamp !== undefined ? bar.timestamp * 1000 : Date.parse(bar.date);
    assert(Number.isFinite(epoch), `crypto bar ${index} has no valid time`);
    assert(epoch > previous, `crypto bars are not ascending at index ${index}`);
    assert(epoch <= now + FUTURE_SKEW_MS, `crypto bar ${index} is in the future`);
    previous = epoch;
  }
}

export function assertFearGreed(index: FearGreedData, now = Date.now()): void {
  assert(index && typeof index === "object", "fear & greed index is not an object");
  finite(index.value, "fear & greed value");
  assert(index.value >= 0 && index.value <= 100, "fear & greed value is outside 0-100");
  nonEmpty(index.label, "fear & greed label");
  pastDate(index.asOf, "fear & greed asOf", now);
}

export function assertPredictionMarkets(
  quotes: PredictionMarketQuote[],
  limit: number,
  now = Date.now(),
): void {
  assert(Array.isArray(quotes), "prediction markets is not an array");
  assert(quotes.length > 0, "no prediction markets returned");
  assert(quotes.length <= limit, `prediction markets exceeded limit ${limit}`);
  for (const [index, quote] of quotes.entries()) {
    assert.equal(quote.source, "polymarket", `market ${index} source drifted`);
    nonEmpty(quote.marketId, `market ${index} id`);
    nonEmpty(quote.title, `market ${index} title`);
    nonEmpty(quote.outcome, `market ${index} outcome`);
    finite(quote.probability, `market ${index} probability`);
    assert(
      quote.probability >= 0 && quote.probability <= 1,
      `market ${index} probability is outside 0-1`,
    );
    assert(
      quote.url.startsWith("https://polymarket.com/"),
      `market ${index} url is not a Polymarket link`,
    );
    pastDate(quote.asOf, `market ${index} asOf`, now);
  }
}

export function assertFredSeries(
  series: FredSeries,
  seriesId: string,
  limit: number,
  now = Date.now(),
): void {
  assert(series && typeof series === "object", "FRED series is not an object");
  assert.equal(series.id, seriesId, "FRED series id does not match request");
  nonEmpty(series.title, "FRED title");
  nonEmpty(series.units, "FRED units");
  assert(Array.isArray(series.observations), "FRED observations is not an array");
  assert(series.observations.length > 0, "FRED returned no observations");
  assert(series.observations.length <= limit, `FRED observations exceeded limit ${limit}`);
  let previous = "";
  for (const [index, observation] of series.observations.entries()) {
    assert(
      typeof observation.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(observation.date),
      `FRED observation ${index} date is not YYYY-MM-DD`,
    );
    pastDate(observation.date, `FRED observation ${index} date`, now);
    assert(observation.date > previous, `FRED observations are not ascending at index ${index}`);
    previous = observation.date;
    finite(observation.value, `FRED observation ${index} value`);
  }
}

export function assertSubredditPosts(result: RedditSentimentResult, subreddit: string): void {
  assert(result && typeof result === "object", "subreddit result is not an object");
  assert.equal(result.subreddit, subreddit, "subreddit does not match request");
  assert(Array.isArray(result.posts) && result.posts.length > 0, "subreddit returned no posts");
  assert.equal(result.postCount, result.posts.length, "postCount disagrees with posts");
  for (const [index, post] of result.posts.entries()) {
    nonEmpty(post.id, `post ${index} id`);
    nonEmpty(post.title, `post ${index} title`);
    finite(post.score, `post ${index} score`);
    assert(Number.isInteger(post.comments) && post.comments >= 0, `post ${index} comments`);
  }
  finite(result.sentimentScore, "subreddit sentimentScore");
  assert(
    result.sentimentScore >= -1 && result.sentimentScore <= 1,
    "subreddit sentimentScore is outside -1..1",
  );
}

export function assertPostComments(comments: RedditComment[], limit: number): void {
  assert(Array.isArray(comments), "comments is not an array");
  assert(comments.length > 0, "post with comments returned none");
  assert(comments.length <= limit, `comments exceeded limit ${limit}`);
  for (const [index, comment] of comments.entries()) {
    nonEmpty(comment.id, `comment ${index} id`);
    assert(typeof comment.body === "string", `comment ${index} body is not a string`);
    finite(comment.score, `comment ${index} score`);
  }
}

export function assertCompanyOverview(overview: CompanyOverview, symbol: string): void {
  assert(overview && typeof overview === "object", "overview is not an object");
  sameSymbol(overview.symbol, symbol, "overview symbol");
  nonEmpty(overview.name, "overview name");
  nonEmpty(overview.sector, "overview sector");
  positive(overview.marketCap, "overview marketCap");
}

export function assertEarnings(earnings: EarningsData, symbol: string, now = Date.now()): void {
  assert(earnings && typeof earnings === "object", "earnings is not an object");
  sameSymbol(earnings.symbol, symbol, "earnings symbol");
  assert(
    Array.isArray(earnings.quarterly) && earnings.quarterly.length > 0,
    "earnings has no quarters",
  );
  for (const [index, quarter] of earnings.quarterly.entries()) {
    pastDate(quarter.date, `earnings quarter ${index} date`, now);
    finite(quarter.reportedEPS, `earnings quarter ${index} reportedEPS`);
  }
}

/** Annual statements: dated, finite headline lines, positive revenue. */
export function assertFinancialStatements(rows: FinancialStatement[], now = Date.now()): void {
  assert(Array.isArray(rows) && rows.length > 0, "no financial statements returned");
  for (const [index, row] of rows.entries()) {
    pastDate(row.fiscalDate, `statement ${index} fiscalDate`, now);
    positive(row.revenue, `statement ${index} revenue`);
    for (const field of ["netIncome", "operatingCashFlow", "freeCashFlow"] as const) {
      finite(row[field], `statement ${index} ${field}`);
    }
  }
}

/** LSE candle rows come back untyped from the v3 API. */
export function assertLseCandles(rows: unknown): void {
  assert(Array.isArray(rows) && rows.length > 0, "LSE candles is not a non-empty array");
  for (const [index, row] of rows.entries()) {
    assert(typeof row === "object" && row !== null, `LSE candle ${index} is not an object`);
    const candle = row as Record<string, unknown>;
    nonEmpty(candle.ts, `LSE candle ${index} ts`);
    nonEmpty(candle.symbol, `LSE candle ${index} symbol`);
    for (const field of ["open", "high", "low", "close"] as const) {
      positive(candle[field], `LSE candle ${index} ${field}`);
    }
    assert(
      typeof candle.volume === "number" && Number.isFinite(candle.volume) && candle.volume >= 0,
      `LSE candle ${index} volume is not a finite non-negative number`,
    );
  }
}

/** Every indicator series is non-empty and its latest point is finite. */
export function assertIndicatorSeries(series: Record<string, unknown[]>): void {
  for (const [name, values] of Object.entries(series)) {
    assert(values.length > 0, `${name} series is empty`);
    const latest = values[values.length - 1];
    const numbers =
      typeof latest === "number" ? [latest] : Object.values(latest as Record<string, unknown>);
    assert(
      numbers.length > 0 &&
        numbers.every((value) => typeof value === "number" && Number.isFinite(value)),
      `${name} latest value is not finite`,
    );
  }
}

export function assertRiskMetrics(metrics: RiskMetrics, symbol: string): void {
  assert.equal(metrics.symbol, symbol, "risk symbol does not match request");
  for (const field of ["annualizedReturn", "sharpeRatio", "var95"] as const) {
    finite(metrics[field], `risk ${field}`);
  }
  positive(metrics.annualizedVolatility, "risk annualizedVolatility");
  assert(
    Number.isFinite(metrics.maxDrawdown) && metrics.maxDrawdown >= 0 && metrics.maxDrawdown <= 1,
    "risk maxDrawdown is outside 0-1",
  );
}

export interface ProviderCaseOptions {
  /** Names of cases that passed only on their retry, reported separately. */
  retried: Set<string>;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Wrap one live provider check as a canary case:
 * - an `ENVIRONMENT_LIMITATIONS` error is an explicit skip, never a pass;
 * - any other error (including a failed shape check) gets one retry after a
 *   pause, and a pass on that retry is recorded in `retried`;
 * - an error on the retry fails the case.
 */
export function providerCase(
  name: string,
  run: () => Promise<void>,
  { retried, retryDelayMs = 2000, sleep = defaultSleep }: ProviderCaseOptions,
): CanaryCase {
  return {
    name,
    run: async () => {
      try {
        await run();
        return;
      } catch (error) {
        const message = messageOf(error);
        if (ENVIRONMENT_LIMITATIONS.test(message)) skip(message);
      }
      await sleep(retryDelayMs);
      try {
        await run();
      } catch (error) {
        const message = messageOf(error);
        if (ENVIRONMENT_LIMITATIONS.test(message)) skip(message);
        throw error;
      }
      retried.add(name);
    },
  };
}

/**
 * Canary exit policy: any failed case fails the run, and so does a run where
 * nothing passed (for example every provider rate-limited), because that run
 * proved nothing about drift. Environment-limitation skips alongside passes
 * are allowed and listed.
 */
export function providerCanaryExitCode(counts: { passed: number; failed: number }): number {
  if (counts.failed > 0) return 1;
  if (counts.passed === 0) return 1;
  return 0;
}

/**
 * A printable failure/skip reason. The canary calls providers directly, so it
 * bypasses the `wrapProvider`/tool-adapter redaction; some providers quote the
 * caller's key in their error text (Alpha Vantage's rate-limit message does).
 */
export function canaryReason(
  reason: string,
  secrets: ReadonlyArray<string | undefined>,
  maxLength = 200,
): string {
  const keys = secrets.filter((secret): secret is string => typeof secret === "string");
  return redactReason(redactSecretText(reason, keys), maxLength);
}
