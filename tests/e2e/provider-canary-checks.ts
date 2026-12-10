/**
 * Shape, sanity and freshness checks for the nightly live provider canary
 * (`tests/e2e/providers.test.ts`), plus its retry/skip/exit policy and
 * per-provider summary.
 *
 * The checks assert structure and plausibility of live data (finite positive
 * prices, ordered dated bars, bounded index values, matching identifiers,
 * newest data no older than its cadence allows), never specific market values. Each check throws an `AssertionError` with a
 * message naming the field that drifted, so a provider shape change fails the
 * canary instead of passing on any non-null response.
 *
 * Kept free of provider imports so the checks are unit-testable without live
 * APIs (`tests/agent-tools/provider-canary-checks.test.ts`).
 */

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { HttpError } from "../../src/infra/http-client.js";
import { redactSecretText } from "../../src/infra/secret-redaction.js";
import { SymbolDataError } from "../../src/providers/errors.js";
import { ExternalToolNotInstalled } from "../../src/providers/external-tool-error.js";
import { LseHttpError } from "../../src/providers/lse-transport.js";
import { ProviderCredentialError } from "../../src/providers/provider-credential-error.js";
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
import { messageOf, redactReason, verifyHistoryPayload } from "./live-canary-results.js";

/** Allowed clock skew between a provider timestamp and this machine. */
const FUTURE_SKEW_MS = 5 * 60_000;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How old the newest data point of each kind may be. Each limit is derived
 * from the data's cadence, not from one observed run:
 *   newest point's date -> end of its period -> normal publication lag
 *   -> it stays newest until the next period is published -> slack.
 */
export const MAX_AGE_MS = {
  /**
   * Exchange-traded daily data (quote market time, daily bars, the CNN index):
   * the longest routine closure is a weekend plus a two-day holiday (Christmas
   * and Boxing Day on the TSX), so the last session can be 4 calendar days
   * back (4) + a date-only bar is stamped at the start of its session day (1)
   * + the nightly run lands up to a day later (1) = 6 days.
   */
  tradingDaily: 6 * DAY_MS,
  /** A 24/7 market has a bar every day: yesterday's bar dated at its start (1) + run slack (1). */
  continuousDailyBar: 2 * DAY_MS,
  /**
   * CoinGecko spot prices: refreshed every 1-5 minutes; a full hour is over
   * ten refresh cycles missed.
   */
  cryptoSpot: HOUR_MS,
  /**
   * CoinGecko 30-day OHLC, 4-hour candles stamped at their close: the newest
   * candle closed up to one candle ago (4) + one candle of publication delay
   * (4) + one candle of slack (4) = 12 hours.
   */
  cryptoCandle: 12 * HOUR_MS,
  /**
   * Quarterly earnings dated at the quarter's end: the next quarter must end
   * (92) + the filing window for the following report (up to 90 days for the
   * fourth quarter, in the 10-K) + 30 days slack = 212 days.
   */
  quarterlyReport: 212 * DAY_MS,
  /**
   * Annual statements dated at the fiscal year's end: the next year must end
   * (365) + the longest annual filing window (120 days, a 20-F) + 30 days
   * slack = 515 days.
   */
  annualReport: 515 * DAY_MS,
} as const;

/**
 * FRED observations are dated at the start of their period. The newest one
 * waits for its period to end (1 period) and for publication (lag), then
 * stays newest until the next period is published (1 more period). Slack
 * covers a delayed release: 45 days, about a long federal shutdown (the 2025
 * one left September CPI newest for 107 days). Daily series are Treasury and
 * Fed rates that a shutdown does not stop; their slack is a holiday week.
 *   daily:     4-day closure + own day (1) + 1-day lag + 4 days slack = 10
 *   weekly:    2 x 7 + 7-day lag + 45 = 66
 *   monthly:   2 x 31 + 30-day lag + 45 = 137
 *   quarterly: 2 x 92 + 90-day lag + 45 = 319
 *   annual:    2 x 366 + 180-day lag + 45 = 957
 */
const FRED_MAX_AGE_MS: ReadonlyArray<[RegExp, number]> = [
  [/^daily/i, 10 * DAY_MS],
  [/^weekly/i, 66 * DAY_MS],
  [/^monthly/i, 137 * DAY_MS],
  [/^quarterly/i, 319 * DAY_MS],
  [/^(annual|yearly)/i, 957 * DAY_MS],
];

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

/** A parseable date or timestamp string that is not in the future; returns its epoch. */
function pastDate(value: unknown, field: string, now: number): number {
  nonEmpty(value, field);
  const epoch = Date.parse(value);
  assert(Number.isFinite(epoch), `${field} is not a valid date`);
  assert(epoch <= now + FUTURE_SKEW_MS, `${field} is in the future`);
  return epoch;
}

function describeAge(ageMs: number): string {
  return ageMs >= DAY_MS
    ? `${Math.floor(ageMs / DAY_MS)} days`
    : `${Math.floor(ageMs / HOUR_MS)} hours`;
}

/** The newest data point is no older than its cadence allows. */
function fresh(epoch: number, field: string, now: number, maxAgeMs: number): void {
  const ageMs = now - epoch;
  assert(
    ageMs <= maxAgeMs,
    `${field} is ${describeAge(ageMs)} old (limit ${describeAge(maxAgeMs)})`,
  );
}

function freshDate(value: unknown, field: string, now: number, maxAgeMs: number): void {
  fresh(pastDate(value, field, now), field, now, maxAgeMs);
}

/** A date-only value names a day; read it as that UTC day's start. */
function dayEpoch(value: string): number {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T00:00:00.000Z`)
    : Date.parse(value);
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
  freshDate(quote.asOf, "quote asOf", now, MAX_AGE_MS.tradingDaily);
}

/**
 * A non-empty array of bars with positive OHLC, structural bounds, and strictly
 * increasing days (shared with the release smoke verifier), whose latest bar
 * is no older than the bar cadence allows (`MAX_AGE_MS.tradingDaily` for an
 * exchange, `continuousDailyBar` for a 24/7 market).
 */
export function assertHistoryBars(
  bars: OHLCV[],
  minBars: number,
  now = Date.now(),
  maxAgeMs: number = MAX_AGE_MS.tradingDaily,
): void {
  const verdict = verifyHistoryPayload(bars);
  assert.equal(verdict.status, "passed", verdict.reason ?? "history payload invalid");
  assert(bars.length >= minBars, `history has ${bars.length} bars, expected at least ${minBars}`);
  const latest = bars[bars.length - 1];
  const epoch = latest.timestamp !== undefined ? latest.timestamp * 1000 : dayEpoch(latest.date);
  fresh(epoch, "latest history bar", now, maxAgeMs);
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
  freshDate(price.asOf, "crypto asOf", now, MAX_AGE_MS.cryptoSpot);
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
  fresh(previous, "latest crypto bar", now, MAX_AGE_MS.cryptoCandle);
}

export function assertFearGreed(index: FearGreedData, now = Date.now()): void {
  assert(index && typeof index === "object", "fear & greed index is not an object");
  finite(index.value, "fear & greed value");
  assert(index.value >= 0 && index.value <= 100, "fear & greed value is outside 0-100");
  nonEmpty(index.label, "fear & greed label");
  freshDate(index.asOf, "fear & greed asOf", now, MAX_AGE_MS.tradingDaily);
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
  const frequency = typeof series.frequency === "string" ? series.frequency.trim() : "";
  const maxAgeMs = FRED_MAX_AGE_MS.find(([pattern]) => pattern.test(frequency))?.[1];
  assert(
    maxAgeMs !== undefined,
    `FRED frequency ${frequency || "(missing)"} has no freshness bound`,
  );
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
  fresh(dayEpoch(previous), "latest FRED observation", now, maxAgeMs);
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
  let latest = Number.NEGATIVE_INFINITY;
  for (const [index, quarter] of earnings.quarterly.entries()) {
    latest = Math.max(latest, pastDate(quarter.date, `earnings quarter ${index} date`, now));
    finite(quarter.reportedEPS, `earnings quarter ${index} reportedEPS`);
  }
  fresh(latest, "latest earnings quarter", now, MAX_AGE_MS.quarterlyReport);
}

/** Annual statements: dated, finite headline lines, positive revenue. */
export function assertFinancialStatements(rows: FinancialStatement[], now = Date.now()): void {
  assert(Array.isArray(rows) && rows.length > 0, "no financial statements returned");
  let latest = Number.NEGATIVE_INFINITY;
  for (const [index, row] of rows.entries()) {
    latest = Math.max(latest, pastDate(row.fiscalDate, `statement ${index} fiscalDate`, now));
    positive(row.revenue, `statement ${index} revenue`);
    for (const field of ["netIncome", "operatingCashFlow", "freeCashFlow"] as const) {
      finite(row[field], `statement ${index} ${field}`);
    }
  }
  fresh(latest, "latest statement", now, MAX_AGE_MS.annualReport);
}

/** LSE candle rows come back untyped from the v3 API. */
export function assertLseCandles(rows: unknown, now = Date.now()): void {
  assert(Array.isArray(rows) && rows.length > 0, "LSE candles is not a non-empty array");
  let latest = Number.NEGATIVE_INFINITY;
  for (const [index, row] of rows.entries()) {
    assert(typeof row === "object" && row !== null, `LSE candle ${index} is not an object`);
    const candle = row as Record<string, unknown>;
    nonEmpty(candle.ts, `LSE candle ${index} ts`);
    const epoch = dayEpoch(candle.ts);
    assert(Number.isFinite(epoch), `LSE candle ${index} ts is not a valid date`);
    latest = Math.max(latest, epoch);
    nonEmpty(candle.symbol, `LSE candle ${index} symbol`);
    for (const field of ["open", "high", "low", "close"] as const) {
      positive(candle[field], `LSE candle ${index} ${field}`);
    }
    assert(
      typeof candle.volume === "number" && Number.isFinite(candle.volume) && candle.volume >= 0,
      `LSE candle ${index} volume is not a finite non-negative number`,
    );
  }
  fresh(latest, "latest LSE candle", now, MAX_AGE_MS.tradingDaily);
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

/**
 * What a provider needs before the canary can call it. `local` checks (the
 * SQLite sentiment store) make no network call, so they never count as
 * evidence that the network providers work.
 */
export type ProviderAccess = "keyless" | "keyed" | "tool" | "local";

export interface ProviderCheck {
  provider: string;
  access: ProviderAccess;
  name: string;
  /** Absent when the check cannot run here; `notRun` then says why. */
  run?: () => Promise<void>;
  notRun?: string;
  pauseAfterMs?: number;
}

export type ProviderCheckStatus =
  | "passed"
  | "passed-after-retry"
  | "failed"
  | "skipped"
  | "not-run";

export interface ProviderCheckResult {
  provider: string;
  access: ProviderAccess;
  name: string;
  status: ProviderCheckStatus;
  reason?: string;
}

export interface Limitation {
  status: "skipped" | "not-run";
  reason: string;
}

// Alpha Vantage reports quota and entitlement in a JSON body; its provider
// turns them into these exact messages (`throwIfApiMessage`), and an invalid
// key into a `ProviderCredentialError`.
const ALPHA_VANTAGE_QUOTA = /^Alpha Vantage rate limited: /;
const ALPHA_VANTAGE_ENTITLEMENT =
  /^Alpha Vantage entitlement unavailable: premium access required$/;

/**
 * An environment limitation, not provider drift, read from structured error
 * data: an HTTP 429 (shared runner IPs get throttled; the provider answered)
 * or a missing external CLI. Alpha Vantage's quota and entitlement exist only
 * as text, so only its provider's own message prefixes count. Anything else,
 * including any auth failure, is a failure.
 */
export function classifyLimitation(error: unknown): Limitation | undefined {
  if (error instanceof ProviderCredentialError) return undefined;
  if ((error instanceof HttpError || error instanceof LseHttpError) && error.status === 429) {
    return { status: "skipped", reason: "rate limited (HTTP 429)" };
  }
  if (error instanceof ExternalToolNotInstalled) {
    return { status: "not-run", reason: `tool missing: ${error.toolName}` };
  }
  if (error instanceof Error && error.constructor === Error) {
    if (ALPHA_VANTAGE_QUOTA.test(error.message) || ALPHA_VANTAGE_ENTITLEMENT.test(error.message)) {
      return { status: "skipped", reason: error.message };
    }
  }
  return undefined;
}

/** A failure reason that says what happened when the provider's own text does not. */
function describeFailure(error: unknown): string {
  const message = messageOf(error);
  if (error instanceof SymbolDataError && message.endsWith(": inconsistent session OHLC")) {
    return `${error.provider} returned no coherent session candle for ${error.symbol} (open/high/low missing or outside the price range, as for a halted or untraded symbol): ${message}`;
  }
  return message;
}

export interface RunProviderChecksOptions {
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onResult?: (result: ProviderCheckResult) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run each check once, in order:
 * - a check with no `run` is recorded as not run, with its reason;
 * - a limitation (`classifyLimitation`) is a skip or not-run, never retried;
 * - any other error gets one retry after a pause; a pass on it is recorded as
 *   `passed-after-retry`, and an error on it fails the check.
 */
export async function runProviderChecks(
  checks: readonly ProviderCheck[],
  { retryDelayMs = 2000, sleep = defaultSleep, onResult }: RunProviderChecksOptions = {},
): Promise<ProviderCheckResult[]> {
  const results: ProviderCheckResult[] = [];
  for (const check of checks) {
    const base = { provider: check.provider, access: check.access, name: check.name };
    let result: ProviderCheckResult;
    if (!check.run) {
      result = { ...base, status: "not-run", reason: check.notRun ?? "not run" };
    } else {
      try {
        result = await attempt(check.run, base, retryDelayMs, sleep);
      } finally {
        if (check.pauseAfterMs) await sleep(check.pauseAfterMs);
      }
    }
    results.push(result);
    onResult?.(result);
  }
  return results;
}

async function attempt(
  run: () => Promise<void>,
  base: Omit<ProviderCheckResult, "status" | "reason">,
  retryDelayMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<ProviderCheckResult> {
  try {
    await run();
    return { ...base, status: "passed" };
  } catch (error) {
    const limitation = classifyLimitation(error);
    if (limitation) return { ...base, ...limitation };
  }
  await sleep(retryDelayMs);
  try {
    await run();
    return { ...base, status: "passed-after-retry" };
  } catch (error) {
    const limitation = classifyLimitation(error);
    if (limitation) return { ...base, ...limitation };
    return { ...base, status: "failed", reason: describeFailure(error) };
  }
}

export interface ProviderTally {
  provider: string;
  access: ProviderAccess;
  passed: number;
  passedAfterRetry: number;
  failed: number;
  skipped: number;
  notRun: number;
  notRunReasons: string[];
}

export function tallyProviders(results: readonly ProviderCheckResult[]): ProviderTally[] {
  const tallies = new Map<string, ProviderTally>();
  for (const result of results) {
    const tally = tallies.get(result.provider) ?? {
      provider: result.provider,
      access: result.access,
      passed: 0,
      passedAfterRetry: 0,
      failed: 0,
      skipped: 0,
      notRun: 0,
      notRunReasons: [],
    };
    if (result.status === "passed") tally.passed++;
    else if (result.status === "passed-after-retry") tally.passedAfterRetry++;
    else if (result.status === "failed") tally.failed++;
    else if (result.status === "skipped") tally.skipped++;
    else {
      tally.notRun++;
      const reason = result.reason ?? "not run";
      if (!tally.notRunReasons.includes(reason)) tally.notRunReasons.push(reason);
    }
    tallies.set(result.provider, tally);
  }
  return [...tallies.values()];
}

const isPass = (result: ProviderCheckResult) =>
  result.status === "passed" || result.status === "passed-after-retry";

/** The tool family of a check: its name before the ` [ticker]` part. */
function family(result: ProviderCheckResult): string {
  const bracket = result.name.indexOf(" [");
  return bracket === -1 ? result.name : result.name.slice(0, bracket);
}

/**
 * Keyless provider tool families (for example Yahoo `get_stock_quote`) whose
 * every check was skipped: a family the runner can always reach that proved
 * nothing, even when another family of the same provider passed.
 */
export function blindKeylessFamilies(results: readonly ProviderCheckResult[]): string[] {
  const families = new Map<string, ProviderCheckResult[]>();
  for (const result of results) {
    if (result.access !== "keyless") continue;
    const key = `${result.provider} ${family(result)}`;
    families.set(key, [...(families.get(key) ?? []), result]);
  }
  return [...families]
    .filter(([, members]) => members.every((result) => result.status === "skipped"))
    .map(([key]) => key);
}

function keyedBlind(tally: ProviderTally): boolean {
  return (
    (tally.access === "keyed" || tally.access === "tool") &&
    tally.passed + tally.passedAfterRetry + tally.failed === 0 &&
    tally.skipped > 0
  );
}

function networkPassed(results: readonly ProviderCheckResult[]): boolean {
  return results.some((result) => result.access !== "local" && isPass(result));
}

/**
 * Canary exit policy: 1 when any check failed, when a keyless provider's tool
 * family had every check skipped (a blind family the runner can always
 * reach), or when no network check passed (a local check proves nothing
 * about providers). A keyed provider skipped on quota does not fail the run;
 * the summary flags it.
 */
export function providerCanaryExitCode(results: readonly ProviderCheckResult[]): number {
  if (results.some((result) => result.status === "failed")) return 1;
  if (blindKeylessFamilies(results).length > 0) return 1;
  return networkPassed(results) ? 0 : 1;
}

/**
 * Markdown run summary: totals (not-run checks included), one row per
 * provider, then the warnings that explain a blind spot or a failing exit.
 */
export function formatProviderSummary(
  results: readonly ProviderCheckResult[],
  secrets: ReadonlyArray<string | undefined> = [],
): string {
  const count = (status: ProviderCheckStatus) =>
    results.filter((result) => result.status === status).length;
  const retryPasses = count("passed-after-retry");
  const tallies = tallyProviders(results);
  const lines = [
    "## OpenCandle live provider canary",
    "",
    `Total: ${results.length} | PASS: ${count("passed") + retryPasses} (after retry: ${retryPasses}) | FAIL: ${count("failed")} | SKIP: ${count("skipped")} | NOT RUN: ${count("not-run")}`,
    "",
    "| Provider | Access | Pass | Retry pass | Fail | Skip | Not run |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ...tallies.map(
      (tally) =>
        `| ${tally.provider} | ${tally.access} | ${tally.passed} | ${tally.passedAfterRetry} | ${tally.failed} | ${tally.skipped} | ${tally.notRun}${tally.notRun > 0 ? ` (${tally.notRunReasons.join("; ")})` : ""} |`,
    ),
  ];

  const warnings = [
    ...blindKeylessFamilies(results).map(
      (name) =>
        `- ❌ ${name} needs no key and every check was skipped; the run fails because it proved nothing about ${name}.`,
    ),
    ...tallies
      .filter(keyedBlind)
      .map(
        (tally) =>
          `- ⚠️ ${tally.provider}: every check skipped (quota or rate limit); no drift coverage this run.`,
      ),
  ];
  if (!networkPassed(results)) {
    warnings.push("- ❌ No network check passed; the run proves nothing about drift.");
  }
  if (warnings.length > 0) lines.push("", ...warnings);

  const section = (title: string, status: ProviderCheckStatus, maxLength: number) => {
    const matching = results.filter((result) => result.status === status);
    if (matching.length === 0) return;
    lines.push("", `### ${title}`, "");
    for (const result of matching) {
      const reason = result.reason ? `: ${canaryReason(result.reason, secrets, maxLength)}` : "";
      lines.push(`- ${result.name}${reason}`);
    }
  };
  section("Failures", "failed", 300);
  section("Passed only after retry (flaky first attempt)", "passed-after-retry", 0);
  section("Skipped (rate limit or quota, not drift)", "skipped", 120);
  return lines.join("\n");
}

/** Append the summary to the GitHub Actions job summary when running there. */
export function writeStepSummary(
  markdown: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const path = env.GITHUB_STEP_SUMMARY;
  if (!path) return false;
  appendFileSync(path, `${markdown}\n`, "utf-8");
  return true;
}

/**
 * A printable failure/skip reason. The canary calls providers directly, so it
 * bypasses the `wrapProvider`/tool-adapter redaction; some providers quote the
 * caller's key in their error text (Alpha Vantage's rate-limit message does),
 * and a failed request can quote its URL, where the key is percent-encoded.
 */
export function canaryReason(
  reason: string,
  secrets: ReadonlyArray<string | undefined>,
  maxLength = 200,
): string {
  const keys = secrets.flatMap((secret) =>
    typeof secret === "string"
      ? [secret, encodeURIComponent(secret), new URLSearchParams({ k: secret }).toString().slice(2)]
      : [],
  );
  return redactReason(redactSecretText(reason, [...new Set(keys)]), maxLength);
}
