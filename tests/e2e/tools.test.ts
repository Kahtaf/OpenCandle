/**
 * Live e2e canary for OpenCandle tool functions with real API calls.
 *
 * Usage: npx tsx tests/e2e/tools.test.ts [--require-all]
 *
 * Outcome policy:
 *  - Every case records exactly one of passed / failed / skipped.
 *  - Known environment limitations (Reddit 403, missing/session-less external
 *    tools, Alpha Vantage rate limits/empty payloads, web-search providers
 *    unavailable) are recorded as an explicit SKIP with a reason — never as a
 *    silent pass.
 *  - Cases that depend on an optional provider key are always registered and
 *    skipped visibly when the key is absent, instead of being omitted.
 *  - Default exit code is 0 only when at least one required core case passed
 *    and nothing failed or core-skipped; `--require-all` (or
 *    OPENCANDLE_CANARY_REQUIRE_ALL=1) fails on any skip.
 *  - The summary never prints "All tests passed!" when anything was skipped.
 *
 * The temporary OPENCANDLE_HOME is installed before `loadConfig()` and the
 * original environment is restored (and the temp dir removed) even on failure.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig, loadConfig } from "../../src/config.js";
import { searchFilings } from "../../src/providers/sec-edgar.js";
import { getAllTools } from "../../src/tools/index.js";
import { type CanaryCaseResult, resolveStrictMode, runCases, skip } from "./live-canary-results.js";

const strict = resolveStrictMode();

// Environment must be sandboxed before loadConfig() memoizes the config.
const originalHome = process.env.OPENCANDLE_HOME;
const openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-tools-test-"));
process.env.OPENCANDLE_HOME = openCandleHome;

let cleanedUp = false;
function cleanup(): void {
  if (cleanedUp) return;
  cleanedUp = true;
  rmSync(openCandleHome, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.OPENCANDLE_HOME;
  else process.env.OPENCANDLE_HOME = originalHome;
}

try {
  loadConfig();
} catch (error) {
  cleanup();
  throw error;
}

const config = getConfig();
const tools = getAllTools();

function getTool(name: string) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Tool not found: ${name}`);
  return tool;
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function toolText(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === "text" && first.text ? first.text : "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const cases: Array<{ name: string; optional: boolean; run: () => Promise<void> }> = [];
function test(name: string, run: () => Promise<void>, options: { optional?: boolean } = {}): void {
  cases.push({ name, optional: options.optional === true, run });
}

// ---------------------------------------------------------------------------
// Core: registered tools and providers that only need Yahoo/SEC/public
// ---------------------------------------------------------------------------

test("indicators: get_technical_indicators includes OBV and VWAP", async () => {
  const tool = getTool("get_technical_indicators");
  const result = await tool.execute("e2e", { symbol: "SPY", range: "6mo" });
  const text = toolText(result);
  assert(text.includes("OBV"), "OBV missing from output text");
  assert(text.includes("VWAP"), "VWAP missing from output text");
  assert(
    result.details.obv.some((value: number) => value !== 0),
    "OBV is empty or all zeros — no volume movement detected",
  );
  assert(result.details.vwap.length > 0, "vwap array empty in details");
});

test("sec: searchFilings returns AAPL filings from EDGAR", async () => {
  const filings = await searchFilings("AAPL", ["10-K", "10-Q"], 5);
  assert(filings.length > 0, "no filings returned");
  assert(filings[0].formType.length > 0, `formType empty: ${filings[0].formType}`);
  assert(filings[0].filedDate.length > 0, "filedDate empty");
  assert(
    filings[0].entityName.toUpperCase().includes("APPLE"),
    `entityName: ${filings[0].entityName}`,
  );
  assert(filings[0].url.includes("sec.gov"), "URL should contain sec.gov");
});

test("watchlist: create → add → check → remove", async () => {
  const tool = getTool("manage_watchlist");
  let result = await tool.execute("e2e", { action: "create", watchlist_name: "MAG7" });
  assert(toolText(result).includes("MAG7"), "create failed");

  result = await tool.execute("e2e", { action: "add", symbol: "AAPL", watchlist_name: "MAG7" });
  assert(toolText(result).includes("AAPL"), "add failed");
  const itemId = (result.details as { id: number }).id;

  result = await tool.execute("e2e", { action: "check", watchlist_name: "MAG7" });
  assert(toolText(result).includes("AAPL"), "check missing AAPL");
  assert(toolText(result).includes("MAG7"), "check missing watchlist name");

  result = await tool.execute("e2e", {
    action: "remove",
    item_id: itemId,
    watchlist_name: "MAG7",
  });
  assert(toolText(result).includes("Removed"), "remove failed");

  result = await tool.execute("e2e", { action: "check", watchlist_name: "MAG7" });
  assert(toolText(result).toLowerCase().includes("empty"), "empty check failed");
});

test("correlation: analyze_correlation on AAPL vs MSFT vs GOOGL", async () => {
  const tool = getTool("analyze_correlation");
  const result = await tool.execute("e2e", { symbols: ["AAPL", "MSFT", "GOOGL"] });
  assert(result.details != null, "details is null");
  const matrix = result.details.matrix;
  assert(matrix.AAPL.AAPL === 1.0, "self-correlation should be 1.0");
  assert(matrix.AAPL.MSFT === matrix.MSFT.AAPL, "matrix should be symmetric");
  const correlation = matrix.AAPL.MSFT;
  assert(correlation >= -1 && correlation <= 1, `correlation ${correlation} out of range`);
});

// ---------------------------------------------------------------------------
// Optional: external tool / optional key / web search availability
// ---------------------------------------------------------------------------

test(
  "sentiment: get_reddit_sentiment returns score in [-1, 1]",
  async () => {
    const tool = getTool("get_reddit_sentiment");
    const result = await tool.execute("e2e", { subreddit: "stocks", limit: 10 });
    const details = result.details;
    if (details == null || typeof details.sentimentScore !== "number") {
      // Only environment limits skip. The tool's generic "unavailable" text also
      // covers provider drift (bad rdt-cli output), which must fail.
      const text = toolText(result);
      if (/\[OPENCANDLE_(EXTERNAL_TOOL_REQUIRED|SKIPPED) |\b(403|429)\b|rate limited/i.test(text)) {
        skip(`Reddit unavailable: ${text}`);
      }
      throw new Error(`Reddit returned no usable details: ${text}`);
    }
    assert(details.sentimentScore >= -1, `score ${details.sentimentScore} < -1`);
    assert(details.sentimentScore <= 1, `score ${details.sentimentScore} > 1`);
  },
  { optional: true },
);

test(
  "fundamentals: get_financials returns non-zero balance sheet + cash flow",
  async () => {
    if (!config.alphaVantageApiKey) skip("ALPHA_VANTAGE_API_KEY not configured");
    const tool = getTool("get_financials");
    let result: Awaited<ReturnType<typeof tool.execute>>;
    try {
      result = await tool.execute("e2e", { symbol: "MSFT" });
    } catch (error) {
      const reason = errorMessage(error);
      if (/rate|Thank you|frequency|No data found|rate limited/i.test(reason)) {
        skip(`Alpha Vantage unavailable: ${reason}`);
      }
      throw error;
    }
    if (!result.details || result.details.length === 0) {
      skip("Alpha Vantage returned empty financials (likely rate limited)");
    }
    const statement = result.details[0];
    if (statement.totalAssets === 0 && statement.revenue > 0) {
      skip("Alpha Vantage balance sheet rate limited; income data only");
    }
    assert(statement.totalAssets > 0, `totalAssets=${statement.totalAssets}`);
    assert(statement.totalLiabilities > 0, `totalLiabilities=${statement.totalLiabilities}`);
    assert(statement.freeCashFlow !== 0, `freeCashFlow=${statement.freeCashFlow}`);
  },
  { optional: true },
);

test(
  "fundamentals: compare_companies tool on AAPL vs MSFT",
  async () => {
    if (!config.alphaVantageApiKey) skip("ALPHA_VANTAGE_API_KEY not configured");
    const tool = getTool("compare_companies");
    let result: Awaited<ReturnType<typeof tool.execute>>;
    try {
      result = await tool.execute("e2e", { symbols: ["AAPL", "MSFT"] });
    } catch (error) {
      const reason = errorMessage(error);
      if (/No data found|rate|frequency|Thank you/i.test(reason)) {
        skip(`Alpha Vantage unavailable: ${reason}`);
      }
      throw error;
    }
    if (result.details == null) {
      skip("Alpha Vantage returned no overview data (likely rate limited)");
    }
    assert(result.details.companies.length === 2, "expected 2 companies");
  },
  { optional: true },
);

test(
  "web-search: search_web returns results for a financial query",
  async () => {
    const tool = getTool("search_web");
    const result = await tool.execute("e2e", { query: "Federal Reserve rate decision" });
    const text = toolText(result);
    if (result.details === null || /unavailable/i.test(text)) {
      skip(`web search unavailable: ${text}`);
    }
    const details = result.details;
    assert(
      details.provider === "ddg" || details.provider === "brave" || details.provider === "exa",
      `unexpected provider: ${details.provider}`,
    );
    if (details.resultCount === 0) skip("web search returned zero results");
    assert(details.results[0].title.length > 0, "first result has empty title");
    assert(details.results[0].url.startsWith("http"), "first result URL invalid");
    assert(details.results[0].snippet.length > 0, "first result has empty snippet");
    assert(details.results[0].source.length > 0, "first result has empty source");
  },
  { optional: true },
);

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

console.log(`\n=== OpenCandle tool canary (${cases.length} cases) ===`);
console.log(
  `Tools: ${tools.length} | AV key: ${config.alphaVantageApiKey ? "yes" : "no"} | strict: ${strict}\n`,
);

function printResult(result: CanaryCaseResult): void {
  const mark = result.outcome === "passed" ? "✓" : result.outcome === "skipped" ? "⊘" : "✗";
  const optional = result.optional ? " [optional]" : "";
  const reason = result.reason ? `: ${result.reason}` : "";
  console.log(`  ${mark} ${result.name}${optional} (${result.durationMs}ms)${reason}`);
}

let exitCode = 1;
try {
  const results = await runCases(cases, { onResult: printResult });
  console.log(`\n${results.formatSummary()}\n`);
  exitCode = results.exitCode({ requireAll: strict });
} finally {
  cleanup();
}
process.exit(exitCode);
