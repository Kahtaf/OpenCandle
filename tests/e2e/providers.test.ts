/**
 * Nightly live provider canary: runs each provider against a spread of stock
 * and crypto tickers and checks the shape and sanity of the live data
 * (`provider-canary-checks.ts`), never specific market values.
 *
 * Outcomes:
 *  - PASS: the provider returned fresh data that passed every shape check;
 *  - PASS after retry: passed only on its one retry, listed separately;
 *  - SKIP: an HTTP 429 or an Alpha Vantage quota/entitlement answer
 *    (`classifyLimitation`), never a pass;
 *  - NOT RUN: no key configured, or the external CLI (rdt) is missing;
 *  - FAIL: anything else, including a shape change, stale data, an auth
 *    failure and a sentiment-store error.
 * Exits 1 when any check failed, when a tool family of a provider that needs
 * no key (Yahoo quotes, CoinGecko prices, ...) had every check skipped, or when
 * no network check passed (the local sentiment-store check does not count).
 * The per-provider summary also goes to `GITHUB_STEP_SUMMARY` when set.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "../../src/config.js";
import { getEarnings, getFinancials, getOverview } from "../../src/providers/alpha-vantage.js";
import { getCryptoHistory, getCryptoPrice } from "../../src/providers/coingecko.js";
import { getFearGreedIndex } from "../../src/providers/fear-greed.js";
import { getSeries } from "../../src/providers/fred.js";
import { getLseCandles, getLseFinancials } from "../../src/providers/lse.js";
import { searchPredictionMarkets } from "../../src/providers/polymarket.js";
import { getPostComments, getSubredditPosts } from "../../src/providers/reddit.js";
import { getHistory, getQuote } from "../../src/providers/yahoo-finance.js";
import { SentimentStore } from "../../src/sentiment/store.js";
import type { SentinelRecord } from "../../src/sentiment/types.js";
import { computeRiskMetrics, periodsPerYear } from "../../src/tools/portfolio/risk-analysis.js";
import {
  computeBollingerBands,
  computeMACD,
  computeRSI,
  computeSMA,
} from "../../src/tools/technical/indicators.js";
import {
  assertCompanyOverview,
  assertCryptoHistory,
  assertCryptoPrice,
  assertEarnings,
  assertFearGreed,
  assertFinancialStatements,
  assertFredSeries,
  assertHistoryBars,
  assertIndicatorSeries,
  assertLseCandles,
  assertPostComments,
  assertPredictionMarkets,
  assertRiskMetrics,
  assertStockQuote,
  assertSubredditPosts,
  formatProviderSummary,
  MAX_AGE_MS,
  type ProviderAccess,
  type ProviderCheck,
  providerCanaryExitCode,
  runProviderChecks,
  writeStepSummary,
} from "./provider-canary-checks.js";

loadEnv();

const STOCKS = [
  // US exchange
  "AAPL",
  "MSFT",
  "GOOGL",
  "AMZN",
  "TSLA",
  "NVDA",
  "META",
  "JPM",
  "V",
  "SPY",
  // Canadian exchange
  "RY.TO",
  "TD.TO",
  "SHOP.TO",
  "ENB.TO",
  "BNS.TO",
];

const CRYPTO = [
  "bitcoin",
  "ethereum",
  "solana",
  "dogecoin",
  "cardano",
  "ripple",
  "polkadot",
  "chainlink",
  "avalanche-2",
  "litecoin",
];

// Yahoo Finance tickers for crypto (for history/technicals/risk)
const CRYPTO_YAHOO = [
  "BTC-USD",
  "ETH-USD",
  "SOL-USD",
  "DOGE-USD",
  "ADA-USD",
  "XRP-USD",
  "DOT-USD",
  "LINK-USD",
  "AVAX-USD",
  "LTC-USD",
];

const avKey = process.env.ALPHA_VANTAGE_API_KEY;
const fredKey = process.env.FRED_API_KEY;
const lseKey = process.env.LSE_API_KEY;
const secrets = [avKey, fredKey, lseKey];

const checks: ProviderCheck[] = [];

function provider(name: string, access: ProviderAccess, notRun?: string) {
  return (tool: string, ticker: string, run: () => Promise<void>, pauseAfterMs = 0) => {
    checks.push({
      provider: name,
      access,
      name: `${tool} [${ticker}]`,
      ...(notRun ? { notRun } : { run, pauseAfterMs }),
    });
  };
}

const yahoo = provider("Yahoo", "keyless");
const coingecko = provider("CoinGecko", "keyless");
const cnn = provider("CNN Fear & Greed", "keyless");
const polymarket = provider("Polymarket", "keyless");
const reddit = provider("Reddit (rdt)", "tool");
const local = provider("Sentiment store", "local");
const alphaVantage = provider(
  "Alpha Vantage",
  "keyed",
  avKey ? undefined : "no key: ALPHA_VANTAGE_API_KEY",
);
const lse = provider("London Strategic Edge", "keyed", lseKey ? undefined : "no key: LSE_API_KEY");
const fred = provider("FRED", "keyed", fredKey ? undefined : "no key: FRED_API_KEY");

// --- STOCKS: Quote + History ---
for (const s of STOCKS) {
  yahoo("get_stock_quote", s, async () => assertStockQuote(await getQuote(s), s));
}
for (const s of STOCKS) {
  // ~21 trading days in a month; allow for holidays.
  yahoo("get_stock_history", s, async () =>
    assertHistoryBars(await getHistory(s, "1mo", "1d"), 15),
  );
}

// --- CRYPTO: CoinGecko Price + History (keyless tier: ~10 req/min) ---
for (const c of CRYPTO) {
  coingecko("get_crypto_price", c, async () => assertCryptoPrice(await getCryptoPrice(c), c), 6500);
}
for (const c of CRYPTO) {
  coingecko(
    "get_crypto_history",
    c,
    async () => assertCryptoHistory(await getCryptoHistory(c, 30), 30),
    6500,
  );
}

// A 24/7 market has a bar every day; an exchange only on trading days.
const barAge = (ticker: string) =>
  CRYPTO_YAHOO.includes(ticker) ? MAX_AGE_MS.continuousDailyBar : MAX_AGE_MS.tradingDaily;

// --- TECHNICALS: Compute from Yahoo data (stocks + crypto) ---
for (const t of [...STOCKS.slice(0, 5), ...CRYPTO_YAHOO.slice(0, 5)]) {
  yahoo("technicals", t, async () => {
    const bars = await getHistory(t, "6mo", "1d");
    assertHistoryBars(bars, 100, Date.now(), barAge(t));
    const closes = bars.map((b) => b.close);
    assertIndicatorSeries({
      sma20: computeSMA(closes, 20),
      rsi14: computeRSI(closes, 14),
      macd: computeMACD(closes),
      bollinger: computeBollingerBands(closes, 20, 2),
    });
  });
}

// --- RISK: Compute from Yahoo data ---
for (const t of [...STOCKS.slice(0, 5), ...CRYPTO_YAHOO.slice(0, 5)]) {
  yahoo("risk_analysis", t, async () => {
    const bars = await getHistory(t, "1y", "1d");
    assertHistoryBars(bars, 200, Date.now(), barAge(t));
    const metrics = computeRiskMetrics(
      t,
      bars.map((b) => b.close),
      periodsPerYear(bars.map((b) => b.date)),
    );
    assertRiskMetrics(metrics, t);
  });
}

// --- FUNDAMENTALS: Alpha Vantage (US stocks only, free tier 5 req/min) ---
// Registered without a key too, so the summary shows them as not run.
const avStocks = STOCKS.slice(0, 5);
for (const s of avStocks) {
  alphaVantage(
    "company_overview",
    s,
    async () => assertCompanyOverview(await getOverview(s, avKey ?? ""), s),
    13000,
  );
}
// Only test earnings/financials for 2 stocks to conserve rate limit
for (const s of avStocks.slice(0, 2)) {
  alphaVantage(
    "earnings",
    s,
    async () => assertEarnings(await getEarnings(s, avKey ?? ""), s),
    13000,
  );
  alphaVantage(
    "financials",
    s,
    async () => assertFinancialStatements(await getFinancials(s, avKey ?? "")),
    13000,
  );
}

// --- LONDON STRATEGIC EDGE ---
lse("lse_financials", "AAPL", async () =>
  assertFinancialStatements(await getLseFinancials("AAPL")),
);
lse("lse_candles", "AAPL", async () =>
  assertLseCandles(
    await getLseCandles("AAPL", "1d", {
      start: new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10),
      order: "desc",
      limit: 5,
    }),
  ),
);

// --- MACRO + SENTIMENT ---
cnn("fear_greed", "index", async () => assertFearGreed(await getFearGreedIndex()));
polymarket("polymarket", "fed rate cut", async () =>
  assertPredictionMarkets(await searchPredictionMarkets("fed rate cut", 3), 3),
);
for (const series of ["FEDFUNDS", "DGS10", "CPIAUCSL"]) {
  fred("fred", series, async () =>
    assertFredSeries(await getSeries(series, fredKey ?? "", 10), series, 10),
  );
}
for (const subreddit of ["wallstreetbets", "stocks", "cryptocurrency"]) {
  reddit("reddit", subreddit, async () =>
    assertSubredditPosts(await getSubredditPosts(subreddit, 10), subreddit),
  );
}
reddit("reddit_comments", "stocks", async () => {
  const listing = await getSubredditPosts("stocks", 5);
  assertSubredditPosts(listing, "stocks");
  // `num_comments` also counts removed comments, so a thread with a small
  // count can legitimately read back empty; use the most-discussed post.
  const post = listing.posts.reduce((best, candidate) =>
    candidate.comments > best.comments ? candidate : best,
  );
  assert(post.comments > 0, "no listed r/stocks post has comments");
  assertPostComments(await getPostComments("stocks", post.id, 5), 5);
});

// --- SENTIMENT STORE (local SQLite; any error fails) ---
local("sentiment_store", "round-trip", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "oc-store-e2e-"));
  try {
    const store = new SentimentStore(join(tmpDir, "sentinel.db"));
    try {
      const now = new Date().toISOString();
      const record: SentinelRecord = {
        id: "e2e-1",
        source: "twitter",
        sourceId: "tw-1",
        query: "AAPL",
        title: null,
        text: "bullish AAPL",
        author: "@test",
        url: "https://x.com/test",
        publishedAt: now,
        fetchedAt: now,
        engagement: { score: 10, replies: null, shares: null, views: null },
        sentiment: { score: 0.5, confidence: 0.7, method: "keyword", tickers: ["AAPL"] },
        metadata: {},
      };
      store.insert([record]);
      assert.deepEqual(store.search("AAPL"), [record], "store search did not return the record");
    } finally {
      store.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- RUN ---
console.log(`=== OpenCandle live provider canary (${checks.length} checks) ===\n`);
const marks = {
  passed: ".",
  "passed-after-retry": "r",
  skipped: "s",
  "not-run": "-",
  failed: "X",
} as const;
const results = await runProviderChecks(checks, {
  onResult: (result) => process.stdout.write(marks[result.status]),
});

// --- RESULTS ---
const summary = formatProviderSummary(results, secrets);
console.log(`\n\n${summary}`);
writeStepSummary(summary);
process.exit(providerCanaryExitCode(results));
