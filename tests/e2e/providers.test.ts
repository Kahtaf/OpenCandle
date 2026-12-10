/**
 * Nightly live provider canary: runs each provider against a spread of stock
 * and crypto tickers and checks the shape and sanity of the live data
 * (`provider-canary-checks.ts`), never specific market values.
 *
 * Outcomes:
 *  - PASS: the provider returned data that passed every shape check;
 *  - PASS after retry: passed only on its one retry, listed separately;
 *  - SKIP: an environment limitation (`ENVIRONMENT_LIMITATIONS`: rate limits,
 *    missing external CLI), never a pass;
 *  - FAIL: anything else, including a shape change and a sentiment-store error.
 * Exits 1 when any case failed or when nothing passed.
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
import { type CanaryCase, type CanaryCaseResult, runCases } from "./live-canary-results.js";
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
  canaryReason,
  providerCanaryExitCode,
  providerCase,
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

const retried = new Set<string>();
const cases: CanaryCase[] = [];

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function check(tool: string, ticker: string, run: () => Promise<void>, pauseAfterMs = 0) {
  const live = providerCase(`${tool} [${ticker}]`, run, { retried });
  cases.push(
    pauseAfterMs > 0
      ? {
          ...live,
          run: async () => {
            try {
              await live.run();
            } finally {
              await sleep(pauseAfterMs);
            }
          },
        }
      : live,
  );
}

// --- STOCKS: Quote + History ---
for (const s of STOCKS) {
  check("get_stock_quote", s, async () => assertStockQuote(await getQuote(s), s));
}
for (const s of STOCKS) {
  // ~21 trading days in a month; allow for holidays.
  check("get_stock_history", s, async () =>
    assertHistoryBars(await getHistory(s, "1mo", "1d"), 15),
  );
}

// --- CRYPTO: CoinGecko Price + History (keyless tier: ~10 req/min) ---
for (const c of CRYPTO) {
  check("get_crypto_price", c, async () => assertCryptoPrice(await getCryptoPrice(c), c), 6500);
}
for (const c of CRYPTO) {
  check(
    "get_crypto_history",
    c,
    async () => assertCryptoHistory(await getCryptoHistory(c, 30), 30),
    6500,
  );
}

// --- TECHNICALS: Compute from Yahoo data (stocks + crypto) ---
for (const t of [...STOCKS.slice(0, 5), ...CRYPTO_YAHOO.slice(0, 5)]) {
  check("technicals", t, async () => {
    const bars = await getHistory(t, "6mo", "1d");
    assertHistoryBars(bars, 100);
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
  check("risk_analysis", t, async () => {
    const bars = await getHistory(t, "1y", "1d");
    assertHistoryBars(bars, 200);
    const metrics = computeRiskMetrics(
      t,
      bars.map((b) => b.close),
      periodsPerYear(bars.map((b) => b.date)),
    );
    assertRiskMetrics(metrics, t);
  });
}

// --- FUNDAMENTALS: Alpha Vantage (US stocks only, free tier 5 req/min) ---
if (avKey) {
  const avStocks = STOCKS.slice(0, 5);
  for (const s of avStocks) {
    check(
      "company_overview",
      s,
      async () => assertCompanyOverview(await getOverview(s, avKey), s),
      13000,
    );
  }
  // Only test earnings/financials for 2 stocks to conserve rate limit
  for (const s of avStocks.slice(0, 2)) {
    check("earnings", s, async () => assertEarnings(await getEarnings(s, avKey), s), 13000);
    check(
      "financials",
      s,
      async () => assertFinancialStatements(await getFinancials(s, avKey)),
      13000,
    );
  }
} else {
  console.log("Fundamentals (Alpha Vantage) — SKIPPED (no ALPHA_VANTAGE_API_KEY)");
}

// --- LONDON STRATEGIC EDGE ---
if (lseKey) {
  check("lse_financials", "AAPL", async () =>
    assertFinancialStatements(await getLseFinancials("AAPL")),
  );
  check("lse_candles", "AAPL", async () =>
    assertLseCandles(
      await getLseCandles("AAPL", "1d", {
        start: new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10),
        order: "desc",
        limit: 5,
      }),
    ),
  );
} else {
  console.log("London Strategic Edge — SKIPPED (no LSE_API_KEY)");
}

// --- MACRO + SENTIMENT ---
check("fear_greed", "index", async () => assertFearGreed(await getFearGreedIndex()));
check("polymarket", "fed rate cut", async () =>
  assertPredictionMarkets(await searchPredictionMarkets("fed rate cut", 3), 3),
);
if (fredKey) {
  for (const series of ["FEDFUNDS", "DGS10", "CPIAUCSL"]) {
    check("fred", series, async () =>
      assertFredSeries(await getSeries(series, fredKey, 10), series, 10),
    );
  }
} else {
  console.log("FRED — SKIPPED (no FRED_API_KEY)");
}
for (const subreddit of ["wallstreetbets", "stocks", "cryptocurrency"]) {
  check("reddit", subreddit, async () =>
    assertSubredditPosts(await getSubredditPosts(subreddit, 10), subreddit),
  );
}
check("reddit_comments", "stocks", async () => {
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
cases.push({
  name: "sentiment_store [round-trip]",
  run: async () => {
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
  },
});

// --- RUN ---
console.log(`=== OpenCandle live provider canary (${cases.length} checks) ===\n`);
const results = await runCases(cases, {
  onResult: (result) => {
    const mark =
      result.outcome === "passed"
        ? retried.has(result.name)
          ? "r"
          : "."
        : result.outcome === "skipped"
          ? "s"
          : "X";
    process.stdout.write(mark);
  },
});

// --- RESULTS ---
const all = results.all();
const counts = results.counts();
const byOutcome = (outcome: CanaryCaseResult["outcome"]) =>
  all.filter((result) => result.outcome === outcome);
const passedAfterRetry = byOutcome("passed").filter((result) => retried.has(result.name));

console.log("\n\n=== RESULTS ===\n");
console.log(
  `Total: ${counts.total} | PASS: ${counts.passed} (after retry: ${passedAfterRetry.length}) | FAIL: ${counts.failed} | SKIP: ${counts.skipped}\n`,
);

if (counts.failed > 0) {
  console.log("FAILURES:");
  for (const f of byOutcome("failed"))
    console.log(`  ❌ ${f.name}: ${canaryReason(f.reason ?? "unknown error", secrets)}`);
}
if (passedAfterRetry.length > 0) {
  console.log("PASSED ONLY AFTER RETRY (flaky first attempt):");
  for (const r of passedAfterRetry) console.log(`  🔁 ${r.name}`);
}
if (counts.skipped > 0) {
  console.log("SKIPPED (environment limitation, not provider drift):");
  for (const s of byOutcome("skipped"))
    console.log(`  ⏭️ ${s.name}: ${canaryReason(s.reason ?? "skipped", secrets, 120)}`);
}

const byTool = new Map<string, CanaryCaseResult[]>();
for (const result of all) {
  const tool = result.name.slice(0, result.name.indexOf(" ["));
  byTool.set(tool, [...(byTool.get(tool) ?? []), result]);
}
console.log("\nBy Tool:");
for (const [tool, toolResults] of byTool) {
  const p = toolResults.filter((r) => r.outcome === "passed").length;
  const f = toolResults.filter((r) => r.outcome === "failed").length;
  const marks = toolResults
    .map((r) => {
      const ticker = r.name.slice(tool.length + 2, -1);
      if (r.outcome === "failed") return `❌${ticker}`;
      if (r.outcome === "skipped") return `⏭️${ticker}`;
      return `${retried.has(r.name) ? "🔁" : "✅"}${ticker}`;
    })
    .join(" ");
  console.log(`  ${p}/${p + f} ${tool}: ${marks}`);
}

if (counts.passed === 0) console.log("\nNo check passed; the run proves nothing about drift.");
process.exit(providerCanaryExitCode(counts));
