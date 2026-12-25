import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { optionChainTool } from "../../../src/tools/options/option-chain.js";
import { validateProtectivePutOutput } from "../../../src/workflows/protective-put-output-validation.js";
import optionsFixture from "../../fixtures/yahoo/options-AAPL.json";
import afterHoursFixture from "../../fixtures/yahoo/options-AAPL-after-hours.json";
import holidayClosedFixture from "../../fixtures/yahoo/options-AAPL-holiday-closed.json";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";

function mockCrumbAndOptions(fixture: typeof optionsFixture = optionsFixture) {
  globalThis.fetch = vi.fn().mockImplementation((url: string) => {
    if (typeof url === "string" && url.includes("fc.yahoo.com")) {
      return Promise.resolve({
        ok: true,
        headers: new Headers({ "set-cookie": "A3=d=testcookie; Path=/" }),
        text: () => Promise.resolve(""),
      });
    }
    if (typeof url === "string" && url.includes("getcrumb")) {
      return Promise.resolve({
        ok: true,
        text: () => Promise.resolve("testCrumb"),
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(fixture),
    });
  });
}

// Stable Wednesday 11:00 AM ET — a weekday inside the NY regular options
// session. Freezing "now" here keeps quote-status branches independent of the
// wall clock. Tests that need a different session override the time explicitly.
const REGULAR_SESSION = new Date("2026-05-20T15:00:00.000Z");

describe("get_option_chain tool", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    clearCrumbCache();
    // Fake only the clock; keep timers real so the rate limiter and fetch
    // scheduling behave like production.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(REGULAR_SESSION);
    // Re-anchor the shared bucket to the frozen clock; otherwise its
    // module-load "last refill" stays on the real wall clock and a negative
    // elapsed time makes acquire() wait for an absurd duration.
    rateLimiter.configure("yahoo", 5, 5);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("has correct tool metadata", () => {
    expect(optionChainTool.name).toBe("get_option_chain");
    expect(optionChainTool.label).toBe("Options Chain");
    expect(optionChainTool.description).toBeTruthy();
  });

  it("returns formatted text with strikes, Greeks, and summary", async () => {
    rateLimiter.configure("yahoo", 1000, 1000);
    mockCrumbAndOptions();
    const result = await optionChainTool.execute("call-1", { symbol: "AAPL" });
    const text = (result.content[0] as any).text;
    expect(text).toContain("AAPL");
    expect(text).toContain("Delta");
    expect(text).toContain("Gamma");
    expect(text).toContain("Vega");
    expect(text).toContain("Rho");
    expect(text).toContain("IV");
    expect(text).toContain("Put/Call");
    expect(text.split("\n").at(-1)).toMatch(
      /^Last available price as of 2024-03-22(?: \(market closed — .+\))?\. This is not a live quote\.$/,
    );
  });

  it.each([undefined, 0, 0.00001])(
    "shows n/a for IV and Greeks when Yahoo's implied volatility is %s",
    async (iv) => {
      const fixture = structuredClone(optionsFixture);
      const contract = fixture.optionChain.result[0].options[0].calls[0] as {
        impliedVolatility?: number;
      };
      contract.impliedVolatility = iv;
      mockCrumbAndOptions(fixture);

      const result = await optionChainTool.execute("no-iv", { symbol: "AAPL", type: "call" });
      const text = (result.content[0] as any).text as string;

      expect(result.details.calls[0]).toMatchObject({ impliedVolatility: null, greeks: null });
      expect(text).toMatch(/\| n\/a \| n\/a \| n\/a \| n\/a \| n\/a \| n\/a$/m);
      expect(text).not.toContain("NaN");
      expect(text).not.toContain("| 0.0% |");
    },
  );

  it("labels option premiums as per-share quotes with standard-contract total math", async () => {
    mockCrumbAndOptions();
    const result = await optionChainTool.execute("call-premium-units", { symbol: "AAPL" });
    const text = (result.content[0] as any).text;

    expect(text).toContain("Option bid/ask and last prices are quoted per share");
    expect(text).toContain("multiply by 100 for one standard contract");
    expect(text).toContain("Bid/Ask (per share)");
  });

  it("returns typed OptionsChain in details", async () => {
    mockCrumbAndOptions();
    const result = await optionChainTool.execute("call-2", { symbol: "AAPL" });
    expect(result.details.symbol).toBe("AAPL");
    expect(result.details.calls.length).toBeGreaterThan(0);
    expect(result.details.puts.length).toBeGreaterThan(0);
    expect(result.details.underlyingPrice).toBe(248.8);
    expect(result.details.freshness.providerDataAt).toBe("2024-03-22T20:00:00.000Z");
    expect(result.details.quoteStatus.marketSession).toBe("regular");
    expect(result.details.quoteStatus.warning).toBeUndefined();
  });

  it("uppercases the symbol", async () => {
    mockCrumbAndOptions();
    await optionChainTool.execute("call-3", { symbol: "aapl" });
    const optionsCalls = (fetch as any).mock.calls.filter(
      (c: any[]) => typeof c[0] === "string" && c[0].includes("/v7/finance/options/"),
    );
    expect(optionsCalls[0][0]).toContain("AAPL");
  });

  it("accepts uppercase CALL filter values", async () => {
    mockCrumbAndOptions();
    const result = await optionChainTool.execute("call-4", { symbol: "AAPL", type: "CALL" });
    const text = (result.content[0] as any).text;
    expect(text).toContain("**CALLS**");
    expect(text).not.toContain("**PUTS**");
  });

  it("rejects semantically invalid expiration dates before fetching Yahoo", async () => {
    globalThis.fetch = vi.fn();

    await expect(
      optionChainTool.execute("call-invalid-expiration", {
        symbol: "AAPL",
        expiration: "2026-99-99",
      }),
    ).rejects.toThrow("expiration must be a valid YYYY-MM-DD date");

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("shows long-dated available expirations instead of hiding them behind a count", async () => {
    const fixture = structuredClone(optionsFixture);
    fixture.optionChain.result[0].expirationDates = [
      1778803200, // 2026-05-15
      1779408000, // 2026-05-22
      1780012800, // 2026-05-29
      1780617600, // 2026-06-05
      1781222400, // 2026-06-12
      1781740800, // 2026-06-18
      1782432000, // 2026-06-26
      1797552000, // 2026-12-18
      1800057600, // 2027-01-15
      1813190400, // 2027-06-17
      1832025600, // 2028-01-21
    ];
    mockCrumbAndOptions(fixture);

    const result = await optionChainTool.execute("call-5", { symbol: "AAPL" });
    const text = (result.content[0] as any).text;

    expect(text).toContain("2027-06-17");
    expect(text).toContain("2028-01-21");
    expect(text).not.toContain("+5 more");
  });

  it("warns that all-zero bid/ask quotes are stale before options market open", async () => {
    // Intentional pre-market case: pin the pre-market clock explicitly so the
    // warning path is exercised regardless of when the suite runs.
    vi.setSystemTime(new Date("2026-05-20T12:26:00Z")); // 8:26 AM EDT
    rateLimiter.configure("yahoo", 5, 5);
    const fixture = structuredClone(optionsFixture);
    for (const contract of fixture.optionChain.result[0].options[0].calls) {
      contract.bid = 0;
      contract.ask = 0;
    }
    for (const contract of fixture.optionChain.result[0].options[0].puts) {
      contract.bid = 0;
      contract.ask = 0;
    }
    mockCrumbAndOptions(fixture);

    const result = await optionChainTool.execute("call-6", { symbol: "AAPL" });
    const text = (result.content[0] as any).text;

    expect(text).toContain("Quote status: pre_market");
    expect(text).toContain("closed_market_or_stale_quotes");
    expect(text).toContain("not evidence of live illiquidity");
    expect(text).toContain("Bid/Ask (per share, not executable)");
    expect(text).toContain("Last available price as of 2024-03-22");
  });

  it("states quote facts without answer-writing instructions", async () => {
    vi.setSystemTime(new Date("2026-05-21T02:05:00.000Z")); // 10:05 PM EDT
    rateLimiter.configure("yahoo", 5, 5);
    mockCrumbAndOptions(structuredClone(afterHoursFixture) as typeof optionsFixture);

    const result = await optionChainTool.execute("call-no-imperatives", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).not.toMatch(/do not stop at/i);
    expect(text).not.toMatch(/finish the strategy explanation/i);
    expect(text).not.toMatch(/labeled hypothetical/i);
    expect(text).not.toMatch(/assignment outcomes/i);
    expect(text).not.toMatch(/avoid naming/i);
  });

  it("labels after-hours nonzero bid/ask as last-session and not executable", async () => {
    vi.setSystemTime(new Date("2026-05-21T02:05:00.000Z")); // 10:05 PM EDT
    rateLimiter.configure("yahoo", 5, 5);
    mockCrumbAndOptions(structuredClone(afterHoursFixture) as typeof optionsFixture);

    const result = await optionChainTool.execute("call-after-hours", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: after_hours / last_session_quotes");
    expect(text).not.toContain("live_quotes");
    expect(text).toContain("Last-session bid/ask (per share, not executable)");
    expect(text).not.toContain("| Bid/Ask (per share) |");
    expect(text).toContain("No bid/ask midpoint is a live premium");
    expect(text).toContain("Session source: Yahoo marketState POST");
    expect(text).toContain("Latest contract trade: 2026-05-20 15:59 ET");
    expect(result.details?.quoteStatus.bidAskState).toBe("last_session_quotes");
    expect(result.details?.quoteStatus.latestContractTradeAt).toBe("2026-05-20T19:59:00.000Z");
  });

  it("shows each contract's last trade time in ET", async () => {
    vi.setSystemTime(new Date("2026-05-21T02:05:00.000Z"));
    rateLimiter.configure("yahoo", 5, 5);
    mockCrumbAndOptions(structuredClone(afterHoursFixture) as typeof optionsFixture);

    const result = await optionChainTool.execute("call-last-trade", {
      symbol: "AAPL",
      type: "call",
    });
    const text = (result.content[0] as any).text as string;
    const header = text.split("\n").find((line) => line.startsWith("Strike |"));
    const rows = text.split("\n").filter((line) => /^[* ]\$\d/.test(line));

    expect(header).toContain("| Last trade (ET) |");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.includes("| 2026-05-20 15:59 |"))).toBe(true);
    expect(rows.some((row) => row.includes("| 2026-05-20 15:52 |"))).toBe(true);
  });

  it("keeps the live bid/ask header during a REGULAR session", async () => {
    mockCrumbAndOptions(structuredClone(regularFixture) as typeof optionsFixture);

    const result = await optionChainTool.execute("call-regular", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: regular / live_quotes");
    expect(text).toContain("| Bid/Ask (per share) |");
    expect(text).not.toContain("not executable");
    expect(text).not.toContain("⚠");
  });

  it("names the calendar fallback and an unrecognized Yahoo marketState", async () => {
    const fixture = structuredClone(regularFixture);
    fixture.optionChain.result[0].quote.marketState = "SOMETHING_NEW";
    mockCrumbAndOptions(fixture as unknown as typeof optionsFixture);

    const result = await optionChainTool.execute("call-unknown-state", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain(
      "Session source: local US market calendar (unrecognized Yahoo marketState SOMETHING_NEW)",
    );
  });

  it("relabels a cached regular-session chain as not executable after the close", async () => {
    vi.setSystemTime(new Date("2026-05-20T19:59:00.000Z"));
    mockCrumbAndOptions(structuredClone(regularFixture) as typeof optionsFixture);
    await optionChainTool.execute("call-before-close", { symbol: "AAPL" });

    vi.setSystemTime(new Date("2026-05-20T20:01:00.000Z"));
    const result = await optionChainTool.execute("call-after-close", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: after_hours / last_session_quotes");
    expect(text).toContain(
      "Session source: local US market calendar (cached Yahoo marketState REGULAR was reported before the regular session ended)",
    );
    expect(text).toContain("Last-session bid/ask (per share, not executable)");
  });

  it("notes when Yahoo reports no marketState", async () => {
    mockCrumbAndOptions();

    const result = await optionChainTool.execute("call-no-state", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain(
      "Session source: local US market calendar (Yahoo did not report marketState)",
    );
  });

  it("shows n/a for contracts without a last trade time and omits the latest-trade line", async () => {
    const fixture = structuredClone(regularFixture) as Record<string, any>;
    const option = fixture.optionChain.result[0].options[0];
    for (const contract of [...option.calls, ...option.puts]) delete contract.lastTradeDate;
    mockCrumbAndOptions(fixture as typeof optionsFixture);

    const result = await optionChainTool.execute("call-no-trade-date", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;
    const rows = text.split("\n").filter((line) => /^[* ]\$\d/.test(line));

    expect(text).not.toContain("Latest contract trade:");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.includes("| n/a |"))).toBe(true);
  });

  it("keeps the live bid/ask header for all-zero quotes during the regular session", async () => {
    const fixture = structuredClone(regularFixture);
    const option = fixture.optionChain.result[0].options[0];
    for (const contract of [...option.calls, ...option.puts]) {
      contract.bid = 0;
      contract.ask = 0;
    }
    mockCrumbAndOptions(fixture as unknown as typeof optionsFixture);

    const result = await optionChainTool.execute("call-live-zero", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: regular / live_zero_bid_ask");
    expect(text).toContain("| Bid/Ask (per share) |");
    expect(text).toContain("unconfirmed without a broker quote");
  });

  it("reports a closed session on a weekday exchange holiday", async () => {
    vi.setSystemTime(new Date("2026-05-25T14:00:00.000Z")); // Monday 10:00 AM EDT
    rateLimiter.configure("yahoo", 5, 5);
    mockCrumbAndOptions(structuredClone(holidayClosedFixture) as typeof optionsFixture);

    const result = await optionChainTool.execute("call-holiday", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: closed / last_session_quotes");
    expect(text).toContain("Last-session bid/ask (per share, not executable)");
    expect(text).toContain("Latest contract trade: 2026-05-22 15:59 ET");
  });
});

describe("get_option_chain protective-put position cost", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    clearCrumbCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(REGULAR_SESSION);
    rateLimiter.configure("yahoo", 5, 5);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** A chain whose stock mark and put quotes make hand-rounded percentages easy to get wrong. */
  function hedgeFixture() {
    const fixture = structuredClone(optionsFixture) as any;
    const result = fixture.optionChain.result[0];
    result.quote.regularMarketPrice = 187.43;
    const [template] = result.options[0].puts;
    result.options[0].puts = [
      {
        ...template,
        contractSymbol: "AAPL260330P00180000",
        strike: 180,
        bid: 5.95,
        ask: 6.1,
        lastPrice: 6.0,
        volume: 900,
      },
      {
        ...template,
        contractSymbol: "AAPL260330P00175000",
        strike: 175,
        bid: 0,
        ask: 0,
        lastPrice: 3.37,
        volume: 400,
      },
    ];
    return fixture as typeof optionsFixture;
  }

  async function chainText(args: Record<string, unknown>) {
    mockCrumbAndOptions(hedgeFixture());
    const result = await optionChainTool.execute("hedge", { symbol: "AAPL", ...args } as any);
    return (result.content[0] as any).text as string;
  }

  it("states total premium and premium % of the owned position for each whole-contract choice", async () => {
    const text = await chainText({ position_shares: 250 });

    expect(text).toContain("Protective-put cost for 250 owned shares");
    expect(text).toContain(
      "| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position | Premium source |",
    );
    // 2 × 100 × 6.10 = 1220.00; 1220 / (250 × 187.43) = 2.6036%
    expect(text).toContain("| 180 put 2027-03-30 | 2 | 6.10 | 1220.00 | 187.43 | 2.60% | ask |");
    // 3 × 100 × 6.10 = 1830.00; 1830 / 46857.50 = 3.9055%
    expect(text).toContain("| 180 put 2027-03-30 | 3 | 6.10 | 1830.00 | 187.43 | 3.91% | ask |");
    // No ask: the last trade price is the premium, and the row says so.
    expect(text).toContain(
      "| 175 put 2027-03-30 | 2 | 3.37 | 674.00 | 187.43 | 1.44% | last price (no ask) |",
    );
    expect(text).toContain(
      "| 175 put 2027-03-30 | 3 | 3.37 | 1011.00 | 187.43 | 2.16% | last price (no ask) |",
    );
  });

  it("states figures the protective-put premium check accepts when copied into an answer", async () => {
    const text = await chainText({ position_shares: 250 });
    const costRows = text.split("\n").filter((line) => /^\| (?:Option|---|\d)/.test(line));
    const answer = [
      "Standard-contract illustration: assuming 100 shares per put contract.",
      "| Put contracts | Covered shares | Uncovered shares | Excess shares |",
      "| --- | --- | --- | --- |",
      "| 2 puts | 200 shares | 50 shares | 0 shares |",
      "| 3 puts | 300 shares | 0 shares | 50 shares |",
      "",
      ...costRows,
    ].join("\n");

    expect(costRows).toHaveLength(6);
    expect(validateProtectivePutOutput(answer, 250)).toEqual([]);
  });

  it("sizes a fractional share position to whole contracts", async () => {
    const text = await chainText({ position_shares: 25.5 });

    // 1 × 100 × 6.10 = 610.00; 610 / (25.5 × 187.43) = 12.7626%
    expect(text).toContain("| 180 put 2027-03-30 | 1 | 6.10 | 610.00 | 187.43 | 12.76% | ask |");
  });

  it("omits the position cost table when no owned share count is given or only calls are shown", async () => {
    expect(await chainText({})).not.toContain("Protective-put cost");
    expect(await chainText({ position_shares: 250, type: "call" })).not.toContain(
      "Protective-put cost",
    );
  });

  it("names the chain's currency in the cost heading, and none when Yahoo states none", async () => {
    expect(await chainText({ position_shares: 250 })).toContain(
      "**Protective-put cost for 250 owned shares** (USD) —",
    );
    const fixture = hedgeFixture() as any;
    const [chain] = fixture.optionChain.result[0].options;
    for (const contract of [...chain.calls, ...chain.puts]) contract.currency = null;
    cache.clear();
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("no-unit", {
      symbol: "AAPL",
      position_shares: 250,
    } as any);
    expect((result.content[0] as any).text).toContain(
      "**Protective-put cost for 250 owned shares** — standard 100-share contracts",
    );
  });

  it("never states a free hedge row for a put with no ask and no last price", async () => {
    const fixture = hedgeFixture() as any;
    const [chain] = fixture.optionChain.result[0].options;
    chain.puts.push({ ...chain.puts[0], strike: 170, bid: 0, ask: 0, lastPrice: 0, volume: 300 });
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("free", {
      symbol: "AAPL",
      position_shares: 250,
    } as any);
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("| 180 put 2027-03-30 | 2 |");
    expect(text).not.toContain("| 170 put");
  });

  it("prints no cost table when no shown put has a premium", async () => {
    const fixture = hedgeFixture() as any;
    for (const put of fixture.optionChain.result[0].options[0].puts) {
      put.ask = 0;
      put.lastPrice = 0;
    }
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("no-premium", {
      symbol: "AAPL",
      position_shares: 250,
    } as any);

    expect((result.content[0] as any).text).not.toContain("Protective-put cost");
  });

  it("labels an after-hours ask in the cost table as last-session and not executable", async () => {
    vi.setSystemTime(new Date("2026-05-21T02:05:00.000Z")); // 10:05 PM EDT
    rateLimiter.configure("yahoo", 5, 5);
    const fixture = hedgeFixture() as any;
    fixture.optionChain.result[0].quote.marketState = "POST";
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("after-hours", {
      symbol: "AAPL",
      position_shares: 250,
    } as any);
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Quote status: after_hours / last_session_quotes");
    expect(text).toContain(
      "| 180 put 2027-03-30 | 2 | 6.10 | 1220.00 | 187.43 | 2.60% | last-session ask, not executable |",
    );
  });

  it("states no position cost when the chain has no stock mark", async () => {
    const fixture = hedgeFixture() as any;
    fixture.optionChain.result[0].quote.regularMarketPrice = 0;
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("no-mark", {
      symbol: "AAPL",
      position_shares: 250,
    } as any);

    expect((result.content[0] as any).text).not.toContain("Protective-put cost");
  });

  it("skips the zero-contract choice for a position under one contract", async () => {
    const text = await chainText({ position_shares: 60 });

    expect(text).toContain("| 180 put 2027-03-30 | 1 | 6.10 | 610.00 | 187.43 |");
    expect(text).not.toMatch(/\| 0 \| 6\.10 \|/);
  });
});

describe("get_option_chain currency labels", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    clearCrumbCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(REGULAR_SESSION);
    rateLimiter.configure("yahoo", 5, 5);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function withUnit(quoteCurrency: string | null, contractCurrency: string | null) {
    const fixture = structuredClone(optionsFixture) as any;
    const result = fixture.optionChain.result[0];
    result.quote.currency = quoteCurrency;
    for (const contract of [...result.options[0].calls, ...result.options[0].puts]) {
      contract.currency = contractCurrency;
    }
    return fixture as typeof optionsFixture;
  }

  it("keeps a US chain in dollars", async () => {
    mockCrumbAndOptions();
    const result = await optionChainTool.execute("usd", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Underlying: $248.80");
    expect(text).toMatch(/^\*\$200\.00 \| \$46\.75\/\$50\.65 \| \$53\.42 \|/m);
    expect(result.details.currency).toBe("USD");
  });

  it("prints a pence-quoted chain in pounds, scaling price, strike and premium together", async () => {
    mockCrumbAndOptions(withUnit("GBp", "GBp"));
    const result = await optionChainTool.execute("gbp", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Underlying: GBP 2.49");
    expect(text).toMatch(/^\*GBP 2\.00 \| GBP 0\.47\/GBP 0\.51 \| GBP 0\.53 \|/m);
    expect(text).not.toContain("$");
    expect(result.details.currency).toBe("GBP");
    expect(result.details.underlyingPrice).toBeCloseTo(2.488);
  });

  it("prints bare prices when Yahoo states no currency", async () => {
    mockCrumbAndOptions(withUnit(null, null));
    const result = await optionChainTool.execute("none", { symbol: "AAPL" });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain("Underlying: 248.80");
    expect(text).toContain("Currency: not stated by Yahoo, so prices carry no currency label.");
    expect(text).not.toContain("$");
    expect(result.details.currency).toBeNull();
  });

  /** Per-side contract units, with the quote price restated in the quote's unit. */
  function withUnits(opts: {
    quote: string | null;
    quotePrice?: number;
    calls: string | null;
    puts: string | null;
  }) {
    const fixture = withUnit(opts.quote, null) as any;
    const result = fixture.optionChain.result[0];
    if (opts.quotePrice !== undefined) result.quote.regularMarketPrice = opts.quotePrice;
    for (const contract of result.options[0].calls) contract.currency = opts.calls;
    for (const contract of result.options[0].puts) contract.currency = opts.puts;
    return fixture as typeof optionsFixture;
  }

  async function chainText(fixture: typeof optionsFixture) {
    mockCrumbAndOptions(fixture);
    const result = await optionChainTool.execute("units", { symbol: "AAPL" });
    return { result, text: (result.content[0] as any).text as string };
  }

  it("scales pence contracts to a pound quote so strikes, premiums and Greeks agree", async () => {
    const usd = await chainText(withUnit("USD", "USD"));
    clearCrumbCache();
    cache.clear();
    const { result, text } = await chainText(
      withUnits({ quote: "GBP", quotePrice: 2.488, calls: "GBp", puts: "GBp" }),
    );

    expect(text).toContain("Underlying: GBP 2.49");
    expect(text).toMatch(/^\*GBP 2\.00 \| GBP 0\.47\/GBP 0\.51 \| GBP 0\.53 \|/m);
    expect(text).not.toMatch(/currency/i);
    expect(result.details.currency).toBe("GBP");
    expect(result.details.calls[0].strike).toBeCloseTo(usd.result.details.calls[0].strike / 100);
    expect(result.details.calls[0].greeks.delta).toBeCloseTo(
      usd.result.details.calls[0].greeks.delta,
    );
  });

  it("labels with neither currency when the quote and contracts state different ones", async () => {
    const { result, text } = await chainText(
      withUnits({ quote: "USD", calls: "EUR", puts: "EUR" }),
    );

    expect(text).toContain("Underlying: 248.80");
    expect(text).toMatch(/^\*200\.00 \| 46\.75\/50\.65 \| 53\.42 \|/m);
    expect(text).toContain(
      "Currency: Yahoo states mixed currencies (USD, EUR), so prices carry no currency label.",
    );
    expect(text).not.toContain("$");
    expect(text).not.toContain("EUR 2");
    expect(result.details.currency).toBeNull();
  });

  it("labels with no currency when the contracts disagree with each other", async () => {
    const { result, text } = await chainText(withUnits({ quote: null, calls: "GBp", puts: "EUR" }));

    expect(text).toContain(
      "Currency: Yahoo states mixed currencies (GBp, EUR), so prices carry no currency label.",
    );
    expect(text).not.toMatch(/GBP |EUR \d|\$/);
    expect(result.details.currency).toBeNull();
  });

  it("falls back to the contracts' one unit when the quote states none", async () => {
    const { result, text } = await chainText(withUnits({ quote: null, calls: "GBp", puts: "GBp" }));

    expect(text).toContain("Underlying: GBP 2.49");
    expect(text).toMatch(/^\*GBP 2\.00 \| GBP 0\.47\/GBP 0\.51 \| GBP 0\.53 \|/m);
    expect(result.details.currency).toBe("GBP");
  });

  it("prints a yen chain in whole yen", async () => {
    const { text } = await chainText(withUnit("JPY", "JPY"));

    expect(text).toContain("Underlying: JPY 249");
    expect(text).toMatch(/^\*JPY 200 \| JPY 47\/JPY 51 \| JPY 53 \|/m);
  });

  it("prints an unknown currency code as its label instead of failing", async () => {
    const { result, text } = await chainText(withUnit("XAU", "XAU"));

    expect(text).toContain("Underlying: XAU 248.80");
    expect(text).toMatch(/^\*XAU 200\.00 \| XAU 46\.75\/XAU 50\.65 \| XAU 53\.42 \|/m);
    expect(result.details.currency).toBe("XAU");
  });

  it("prints bare prices for a unit that is not a currency code", async () => {
    const { result, text } = await chainText(withUnit("gold", "gold"));

    expect(text).toContain("Underlying: 248.80");
    expect(text).toContain(
      "Currency: Yahoo states an unrecognised unit (gold), so prices carry no currency label.",
    );
    expect(result.details.currency).toBeNull();
  });
});
