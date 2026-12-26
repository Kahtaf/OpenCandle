import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { captureToolEvidence } from "../../../src/runtime/prompt-step.js";
import {
  buildPortfolioRepairPrompt,
  createPortfolioOutputValidation,
  measureAllocationRows,
  validatePortfolioOutput,
} from "../../../src/workflows/portfolio-output-validation.js";

const constraints = { positionCount: 3, maxSinglePositionPct: 40 };

/** The crypto risk line a table holding coins needs above it (#375). */
function cryptoNote(share: number): string {
  return `Crypto risk: crypto is ${share}% of this portfolio, and its drawdown could not be measured from the fetched data.\n\n`;
}

/** Evidence captured from completed tool calls, as the workflow runtime sees it. */
function fetchedEvidence(calls: Array<{ tool: string; args: unknown; details: unknown }>) {
  const entries = calls.flatMap((call, index) => [
    {
      type: "message",
      id: `call-${index}`,
      parentId: null,
      timestamp: "2026-12-08T09:00:00.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: `tool-${index}`, name: call.tool, arguments: call.args }],
      },
    },
    {
      type: "message",
      id: `result-${index}`,
      parentId: `call-${index}`,
      timestamp: "2026-12-08T09:00:01.000Z",
      message: {
        role: "toolResult",
        toolCallId: `tool-${index}`,
        toolName: call.tool,
        details: call.details,
      },
    },
  ]);
  return captureToolEvidence(entries as unknown as SessionEntry[]);
}

/** Synthesize-step validation context after a mixed stocks and crypto run. */
function mixedRun(extraCalls: Array<{ tool: string; args: unknown; details: unknown }> = []) {
  return {
    stepType: "synthesize",
    currentEvidence: [],
    priorEvidence: fetchedEvidence([
      {
        tool: "get_stock_quote",
        args: { symbol: "AAPL" },
        details: { symbol: "AAPL", price: 200 },
      },
      {
        tool: "get_stock_quote",
        args: { symbol: "MSFT" },
        details: { symbol: "MSFT", price: 450 },
      },
      {
        tool: "get_crypto_price",
        args: { id: "bitcoin" },
        details: { id: "bitcoin", symbol: "btc", name: "Bitcoin", price: 48_000 },
      },
      {
        tool: "get_crypto_history",
        args: { id: "bitcoin", days: 365 },
        details: { bars: [{ date: "2026-12-05", close: 48_000 }], volumeAvailable: false },
      },
      {
        tool: "get_crypto_history",
        args: { id: "ethereum", days: 365 },
        details: { bars: [{ date: "2026-12-05", close: 1450 }], volumeAvailable: false },
      },
      ...extraCalls,
    ]),
  };
}

describe("validatePortfolioOutput", () => {
  it("accepts an exact allocation table", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % | Role |
| --- | ---: | --- |
| AAPL | 35% | Growth |
| JNJ | 35% | Defensive |
| PG | 30% | Staples |`,
        constraints,
      ),
    ).toEqual([]);
  });

  it("counts only the allocation table when a per-holding risk table follows", () => {
    const answer = `| Symbol | Allocation % |
| --- | ---: |
| VTI | 60% |
| BND | 40% |

| Symbol | Volatility | Max drawdown |
| --- | ---: | ---: |
| VTI | 15.2% | 9% |
| BND | 5.1% | 4% |`;
    const twoFunds = { positionCount: 2, maxSinglePositionPct: 60 };
    expect(validatePortfolioOutput(answer, twoFunds)).toEqual([]);
    expect(validatePortfolioOutput(answer.replace("BND | 40%", "BND | 30%"), twoFunds)).toEqual([
      "allocation percentages sum to 90%; expected 100%",
    ]);
  });

  it("still counts every table headed as an allocation, and a lone table with any header", () => {
    const table = (header: string, rows: string) =>
      `| Symbol | ${header} |\n| --- | ---: |\n${rows}`;
    expect(
      validatePortfolioOutput(
        `${table("Weight", "| AAPL | 35% |\n| JNJ | 35% |")}\n\n${table("Allocation", "| BND | 30% |")}`,
        constraints,
      ),
    ).toEqual([]);
    expect(
      validatePortfolioOutput(
        `${table("Allocation", "| AAPL | 35% |\n| JNJ | 35% |")}\n\n${table("Target %", "| BND | 30% |")}\n\n${table("Upside to target %", "| AAPL | 12% |")}`,
        constraints,
      ),
    ).toEqual([]);
    // Either bold marker around the header reads the same.
    for (const bold of ["**Target**", "__Target__"]) {
      expect(
        validatePortfolioOutput(
          `${table(bold, "| AAPL | 35% |\n| JNJ | 35% |\n| BND | 30% |")}\n\n${table("Volatility", "| AAPL | 22% |")}`,
          constraints,
        ),
      ).toEqual([]);
    }
    expect(
      validatePortfolioOutput(
        table("Size", "| AAPL | 35% |\n| JNJ | 35% |\n| BND | 30% |"),
        constraints,
      ),
    ).toEqual([]);
  });

  it("reports incorrect count, cap, and arithmetic", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 45% |
| MSFT | 40% |`,
        constraints,
      ),
    ).toEqual([
      "allocation table has 2 positions; expected exactly 3",
      "positions above the 40% cap: AAPL 45%",
      "allocation percentages sum to 85%; expected 100%",
    ]);
  });

  it("reports fractional percentages to two decimals at most", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 33.5% |
| MSFT | 33.33% |
| GOOGL | 33.1% |`,
        { positionCount: 3, maxSinglePositionPct: 33.25 },
      ),
    ).toEqual([
      "positions above the 33.25% cap: AAPL 33.5%, MSFT 33.33%",
      "allocation percentages sum to 99.93%; expected 100%",
    ]);
  });

  it("rejects duplicate and composite holdings that bypass diversification constraints", () => {
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 35% |
| AAPL | 35% |
| MSFT / NVDA | 30% |`,
        constraints,
      ),
    ).toEqual([
      "allocation rows must contain one holding each; composite symbols: MSFT / NVDA",
      "duplicate allocation symbols: AAPL",
    ]);
  });

  it("counts crypto rows written as the provider ids this run fetched", () => {
    expect(
      validatePortfolioOutput(
        `${cryptoNote(40)}| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| ethereum | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun(),
      ),
    ).toEqual([]);
  });

  it("does not count a lowercase word the run never fetched as a position", () => {
    expect(
      validatePortfolioOutput(
        `${cryptoNote(20)}| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| moonshot | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun([
          {
            tool: "manage_watchlist",
            args: { action: "add", symbol: "moonshot" },
            details: { added: "moonshot" },
          },
        ]),
      ),
    ).toEqual([
      "allocation table has 3 positions; expected exactly 4",
      "allocation percentages sum to 80%; expected 100%",
    ]);
  });

  it("still validates when the capture truncated a long tool call's arguments", () => {
    const tickers = Array.from({ length: 120 }, (_, index) => `T${index}`);
    expect(
      validatePortfolioOutput(
        `${cryptoNote(40)}| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| ethereum | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun([
          {
            tool: "get_price_comparison",
            args: { symbols: tickers, range: "1y" },
            details: { series: [{ symbol: "T0", bars: [] }] },
          },
        ]),
      ),
    ).toEqual([]);
  });

  it("treats a crypto ticker and its fetched provider id as the same holding", () => {
    expect(
      validatePortfolioOutput(
        `${cryptoNote(40)}| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| BTC | 20% |`,
        { positionCount: 4, maxSinglePositionPct: 30 },
        mixedRun(),
      ),
    ).toEqual(["duplicate allocation symbols: bitcoin and BTC"]);
  });

  describe("price evidence per holding (#357)", () => {
    /** Stock quotes succeed while CoinGecko is rate limited for every coin call. */
    const coinGeckoDown = {
      stepType: "synthesize",
      currentEvidence: [],
      priorEvidence: fetchedEvidence([
        {
          tool: "get_stock_quote",
          args: { symbol: "NVDA" },
          details: { symbol: "NVDA", price: 181.2 },
        },
        {
          tool: "get_stock_quote",
          args: { symbol: "MSFT" },
          details: { symbol: "MSFT", price: 452.1 },
        },
        { tool: "get_crypto_price", args: { id: "solana" }, details: null },
        { tool: "get_crypto_history", args: { id: "solana", days: 365 }, details: null },
        { tool: "search_web", args: { query: "solana price" }, details: { results: [1] } },
      ]),
    };
    const threePositions = { positionCount: 3, maxSinglePositionPct: 40 };

    it("rejects a crypto price that no price tool returned", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares | Role |
| --- | ---: | ---: | ---: | ---: | --- |
| NVDA | 40% | $8,000 | $181.20 | 44 | Growth |
| MSFT | 40% | $8,000 | $452.10 | 17 | Core |
| SOL | 20% | $4,000 | $180.00 | 22.2 | Crypto |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([
        "no tool returned a price for SOL; show its current price and estimated shares as unavailable instead of a number",
      ]);
    });

    it("accepts a row that discloses its price as unavailable", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares | Role |
| --- | ---: | ---: | ---: | ---: | --- |
| NVDA | 40% | $8,000 | $181.20 | 44 | Growth |
| MSFT | 40% | $8,000 | $452.10 | 17 | Core |
| SOL | 20% | $4,000 | Unavailable (CoinGecko HTTP 429) | n/a | Crypto |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([]);
    });

    it("accepts a row that stops before the price columns", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares |
| --- | ---: | ---: | ---: | ---: |
| NVDA | 40% | $8,000 | $181.20 | 44 |
| MSFT | 40% | $8,000 | $452.10 | 17 |
| SOL | 20% | $4,000 |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([]);
    });

    it("rejects estimated units derived from a price no tool returned", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Price | Est. Units |
| --- | ---: | ---: | ---: |
| NVDA | 40% | $181.20 | 44 |
| MSFT | 40% | $452.10 | 17 |
| SOL | 20% | unavailable | ~22 |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([
        "no tool returned a price for SOL; show its current price and estimated shares as unavailable instead of a number",
      ]);
    });

    it("accepts prices from a quote or history under any name the run fetched", () => {
      expect(
        validatePortfolioOutput(
          `${cryptoNote(40)}| Symbol | Allocation % | Current Price | Estimated Shares |
| --- | ---: | ---: | ---: |
| AAPL | 30% | $200.00 | 15 |
| MSFT | 30% | $450.00 | 6 |
| BTC | 20% | $48,000 | 0.04 |
| ethereum | 20% | $1,450 | 1.38 |`,
          { positionCount: 4, maxSinglePositionPct: 30 },
          mixedRun(),
        ),
      ).toEqual([]);
    });

    it("accepts a coin priced only by its history when the history names the coin's symbol", () => {
      const priceDown = {
        stepType: "synthesize",
        currentEvidence: [],
        priorEvidence: fetchedEvidence([
          { tool: "get_stock_quote", args: { symbol: "AAPL" }, details: { symbol: "AAPL" } },
          { tool: "get_stock_quote", args: { symbol: "MSFT" }, details: { symbol: "MSFT" } },
          { tool: "get_crypto_price", args: { id: "bitcoin" }, details: null },
          {
            tool: "get_crypto_history",
            args: { id: "bitcoin", symbol: "BTC", days: 365 },
            details: {
              id: "bitcoin",
              symbol: "BTC",
              bars: [{ date: "2026-12-05", close: 48_000 }],
              volumeAvailable: false,
            },
          },
        ]),
      };
      expect(
        validatePortfolioOutput(
          `${cryptoNote(30)}| Symbol | Allocation | Amount | Price | Est. shares |
|---|---|---|---|---|
| AAPL | 40% | $8,000 | $200 | 40 |
| MSFT | 30% | $6,000 | $450 | 13 |
| BTC | 30% | $6,000 | $48,000 | 0.125 |`,
          constraints,
          priceDown,
        ),
      ).toEqual([]);
    });

    it("matches a share class written with a dot to the quote fetched with a dash", () => {
      const run = {
        stepType: "synthesize",
        currentEvidence: [],
        priorEvidence: fetchedEvidence([
          { tool: "get_stock_quote", args: { symbol: "AAPL" }, details: { symbol: "AAPL" } },
          { tool: "get_stock_quote", args: { symbol: "MSFT" }, details: { symbol: "MSFT" } },
          { tool: "get_stock_quote", args: { symbol: "BRK-B" }, details: { symbol: "BRK-B" } },
        ]),
      };
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation | Price | Est. shares |
|---|---|---|---|
| AAPL | 40% | $200 | 40 |
| MSFT | 30% | $450 | 13 |
| BRK.B | 30% | $480 | 12 |`,
          constraints,
          run,
        ),
      ).toEqual([]);
    });

    it("matches a coin written as its USD pair to the coin the run priced", () => {
      expect(
        validatePortfolioOutput(
          `${cryptoNote(30)}| Symbol | Allocation | Price | Est. shares |
|---|---|---|---|
| AAPL | 40% | $200 | 40 |
| MSFT | 30% | $450 | 13 |
| BTC-USD | 30% | $48,000 | 0.125 |`,
          constraints,
          mixedRun(),
        ),
      ).toEqual([]);
    });

    it("accepts an unavailable price whose explanation carries a status code", () => {
      for (const cell of [
        "Unavailable — HTTP 429",
        "N/A - rate limited 429",
        "Not available: 429",
      ]) {
        expect(
          validatePortfolioOutput(
            `| Symbol | Allocation % | Dollar Amount | Current Price | Estimated Shares |
| --- | ---: | ---: | ---: | ---: |
| NVDA | 40% | $8,000 | $181.20 | 44 |
| MSFT | 40% | $8,000 | $452.10 | 17 |
| SOL | 20% | $4,000 | ${cell} | — |`,
            threePositions,
            coinGeckoDown,
          ),
        ).toEqual([]);
      }
    });

    it("rejects an invented price that only mentions the quote was unavailable", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Current Price | Estimated Shares |
| --- | ---: | ---: | ---: |
| NVDA | 40% | $181.20 | 44 |
| MSFT | 40% | $452.10 | 17 |
| SOL | 20% | $180.00 — live quote unavailable | 22 |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([
        "no tool returned a price for SOL; show its current price and estimated shares as unavailable instead of a number",
      ]);
    });

    it("ignores a price target dash on a row disclosed as unavailable", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation | Price | Est. shares | Price target |
|---|---|---|---|---|
| NVDA | 40% | $181.20 | 44 | $250 |
| MSFT | 40% | $452.10 | 17 | $500 |
| SOL | 20% | N/A | N/A | — |`,
          threePositions,
          coinGeckoDown,
        ),
      ).toEqual([]);
    });
  });

  describe("requested stock/bond split (#374)", () => {
    const sixty40 = {
      positionCount: 6,
      maxSinglePositionPct: 20,
      stockBondSplit: { stocks: 60, bonds: 40 },
    };
    const STOCK_FUND = { stocks: 99.9, bonds: 0, other: 0.1 };
    const COMPANY = { stocks: 100, bonds: 0, other: 0 };
    const BOND_FUND = { stocks: 0, bonds: 98.6, other: 1.4 };

    /** Synthesize-step context after quotes that reported each holding's asset mix. */
    function quotedRun(mixes: Record<string, object | undefined>) {
      return {
        stepType: "synthesize",
        currentEvidence: [],
        priorEvidence: fetchedEvidence(
          Object.entries(mixes).map(([symbol, assetMix]) => ({
            tool: "get_stock_quote",
            args: { symbol },
            details: { symbol, price: 100, ...(assetMix ? { assetMix } : {}) },
          })),
        ),
      };
    }

    const issueRun = quotedRun({
      SPY: STOCK_FUND,
      SCHD: STOCK_FUND,
      QQQ: STOCK_FUND,
      XLV: STOCK_FUND,
      AAPL: COMPANY,
      BND: BOND_FUND,
      AGG: BOND_FUND,
    });

    it("rejects a 90/10 draft when 60/40 was requested", () => {
      const errors = validatePortfolioOutput(
        `| Symbol | Allocation % | Role |
|---|---|---|
| SPY | 20% | Core |
| SCHD | 20% | Dividend |
| QQQ | 20% | Growth |
| XLV | 15% | Healthcare |
| AAPL | 15% | Single stock |
| BND | 10% | Bonds |`,
        sixty40,
        issueRun,
      );

      expect(errors).toEqual([
        expect.stringMatching(
          /stock\/bond split is 90% stocks \/ 10% bonds; requested 60% stocks \/ 40% bonds/,
        ),
      ]);
    });

    it("accepts a draft within 5 points of the requested split", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Role |
|---|---|---|
| SPY | 20% | Core |
| SCHD | 20% | Dividend |
| QQQ | 17% | Growth |
| BND | 20% | Bonds |
| AGG | 20% | Bonds |
| AAPL | 3% | Single stock |`,
          sixty40,
          issueRun,
        ),
      ).toEqual([]);
    });

    it("rejects a draft 6 points off the requested split", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % | Role |
|---|---|---|
| SPY | 20% | Core |
| SCHD | 20% | Dividend |
| QQQ | 20% | Growth |
| XLV | 6% | Healthcare |
| BND | 17% | Bonds |
| AGG | 17% | Bonds |`,
          sixty40,
          issueRun,
        ),
      ).toEqual([expect.stringMatching(/stock\/bond split is 66% stocks \/ 34% bonds/)]);
    });

    it("counts a balanced fund by the stocks and bonds it holds", () => {
      const run = quotedRun({
        SPY: STOCK_FUND,
        AOR: { stocks: 58.8, bonds: 40.3, other: 0.9 },
      });

      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % |
|---|---|
| SPY | 50% |
| AOR | 50% |`,
          { positionCount: 2, maxSinglePositionPct: 50, stockBondSplit: { stocks: 80, bonds: 20 } },
          run,
        ),
      ).toEqual([]);
    });

    it("rejects only a split that holdings with no asset-class data cannot explain", () => {
      const run = quotedRun({ SPY: STOCK_FUND, QQQ: STOCK_FUND, BND: BOND_FUND, GLD: undefined });
      const table = (stockFund: number, bonds: number, gold: number) => `| Symbol | Allocation % |
|---|---|
| SPY | ${stockFund}% |
| QQQ | ${stockFund}% |
| BND | ${bonds}% |
| GLD | ${gold}% |`;
      const fourPositions = { ...sixty40, positionCount: 4, maxSinglePositionPct: 40 };

      expect(validatePortfolioOutput(table(30, 30, 10), fourPositions, run)).toEqual([]);
      expect(validatePortfolioOutput(table(40, 10, 10), fourPositions, run)).toEqual([
        expect.stringMatching(/80-90% stocks \/ 10-20% bonds \(no asset-class data for GLD\)/),
      ]);
    });

    it("spends holdings with no asset-class data on stocks or bonds, not both (#374)", () => {
      const run = quotedRun({ BAL: { stocks: 50, bonds: 25, other: 25 }, UNK: undefined });
      const table = (balanced: number) => `| Symbol | Allocation % |
|---|---|
| BAL | ${balanced}% |
| UNK | ${100 - balanced}% |`;
      const twoPositions = { ...sixty40, positionCount: 2, maxSinglePositionPct: 100 };

      // 80% BAL holds 40% stocks and 20% bonds: reaching 55% and 35% takes
      // 30 points, and UNK has only 20.
      expect(validatePortfolioOutput(table(80), twoPositions, run)).toEqual([
        expect.stringMatching(/stock\/bond split is 40-60% stocks \/ 20-40% bonds/),
      ]);
      // 40% BAL needs 35 + 25 = 60 points, exactly UNK's 60.
      expect(validatePortfolioOutput(table(40), twoPositions, run)).toEqual([]);
      // 44% BAL needs 33 + 24 = 57 points, one more than UNK's 56.
      expect(validatePortfolioOutput(table(44), twoPositions, run)).toHaveLength(1);
    });

    it("still caps each class when holdings with no asset-class data could fill the other", () => {
      const run = quotedRun({ SPY: STOCK_FUND, UNK: undefined });
      const table = (stockFund: number) => `| Symbol | Allocation % |
|---|---|
| SPY | ${stockFund}% |
| UNK | ${100 - stockFund}% |`;
      const twoPositions = { ...sixty40, positionCount: 2, maxSinglePositionPct: 100 };

      expect(validatePortfolioOutput(table(65), twoPositions, run)).toEqual([]);
      expect(validatePortfolioOutput(table(66), twoPositions, run)).toHaveLength(1);
    });

    it("leaves a draft unchecked for a split when none was requested", () => {
      expect(
        validatePortfolioOutput(
          `| Symbol | Allocation % |
|---|---|
| SPY | 20% |
| SCHD | 20% |
| QQQ | 20% |
| XLV | 20% |
| AAPL | 10% |
| BND | 10% |`,
          { positionCount: 6, maxSinglePositionPct: 20 },
          issueRun,
        ),
      ).toEqual([]);
    });

    it("discloses a split the positions cannot hold only when every other check passes", () => {
      const twoPositions = createPortfolioOutputValidation(
        { positionCount: 2, maxSinglePositionPct: 50, stockBondSplit: { stocks: 60, bonds: 40 } },
        "stocks_and_etfs",
      );
      const run = quotedRun({ SPY: STOCK_FUND, BND: BOND_FUND });
      const fullTable = `| Symbol | Allocation % |
|---|---|
| SPY | 50% |
| BND | 50% |`;

      expect(twoPositions.evidenceGap).toBeUndefined();
      expect(twoPositions.unmetRequest?.(run, fullTable)).toBe(
        "The requested 60% stocks / 40% bonds split was not met. 2 positions capped at 50% each cannot hold it when each position is all stocks or all bonds. The allocation table holds about 50% stocks and 49% bonds, whatever the answer above says about the split. Check the stock and bond shares before investing.",
      );
      expect(
        twoPositions.unmetRequest?.(
          run,
          `| Symbol | Allocation % |
|---|---|
| SPY | 50% |`,
        ),
      ).toBeUndefined();
    });

    it("discloses a split the positions could hold but the repaired table still misses (#374)", () => {
      const sixPositions = createPortfolioOutputValidation(sixty40, "stocks_and_etfs");
      const allEquity = `| Symbol | Allocation % |
|---|---|
| SPY | 20% |
| SCHD | 20% |
| QQQ | 20% |
| XLV | 20% |
| AAPL | 10% |
| BND | 10% |`;

      expect(sixPositions.unmetRequest?.(issueRun, allEquity)).toBe(
        "The requested 60% stocks / 40% bonds split was not met, although 6 positions capped at 20% each can hold it. The allocation table holds about 90% stocks and 10% bonds, whatever the answer above says about the split. Check the stock and bond shares before investing.",
      );
      expect(
        sixPositions.unmetRequest?.(issueRun, allEquity.replace("| BND | 10% |", "")),
      ).toBeUndefined();
    });

    it("gives the share range when some holdings have no asset-class data (#374)", () => {
      const validation = createPortfolioOutputValidation(
        { positionCount: 2, maxSinglePositionPct: 100, stockBondSplit: { stocks: 60, bonds: 40 } },
        "stocks_and_etfs",
      );
      const run = quotedRun({ SPY: STOCK_FUND, UNK: undefined });

      expect(
        validation.unmetRequest?.(
          run,
          `| Symbol | Allocation % |
|---|---|
| SPY | 90% |
| UNK | 10% |`,
        ),
      ).toContain(
        "holds about 90-100% stocks and 0-10% bonds (no asset-class data for UNK), whatever the answer above says",
      );
    });

    it("measures each table row with the asset mix its quote reported", () => {
      const rows = measureAllocationRows(
        `| Symbol | Allocation % | Role |
|---|---|---|
| **SPY** | 40% | Core |
| bnd | 35% | Bonds |
| GLD | 25% | Hedge |
| Total | 100% | |`,
        quotedRun({ SPY: STOCK_FUND, BND: BOND_FUND, GLD: undefined }),
      );

      expect(rows).toEqual([
        { symbol: "SPY", percent: 40, assetMix: STOCK_FUND },
        { symbol: "bnd", percent: 35, assetMix: BOND_FUND },
        { symbol: "GLD", percent: 25 },
      ]);
    });

    it("names the requested split and how to report missing it in the repair prompt (#374)", () => {
      const prompt = buildPortfolioRepairPrompt(["split missed"], sixty40, "stocks_and_etfs");

      expect(prompt).toContain("60% stocks / 40% bonds");
      expect(prompt).toContain("cannot reach that split");
    });
  });

  it("builds a bounded repair prompt from deterministic failures", () => {
    const prompt = buildPortfolioRepairPrompt(
      ["allocation percentages sum to 90%; expected 100%"],
      { positionCount: 8, maxSinglePositionPct: 15 },
      "stocks_only",
    );

    expect(prompt).toContain("exactly 8 positions");
    expect(prompt).toContain('hard asset scope "stocks_only"');
    expect(prompt).toContain("no position above 15%");
    expect(prompt).toContain("Do not make new tool calls");
  });
});

describe("crypto risk disclosure and portfolio risk figures (#375)", () => {
  const fourPositions = { positionCount: 4, maxSinglePositionPct: 30 };
  const coinHistory = (id: string, symbol: string, percent: number) => ({
    tool: "get_crypto_history",
    args: { id, symbol, days: 365 },
    details: {
      id,
      symbol,
      bars: [{ date: "2026-12-05", close: 1 }],
      maxDrawdown: {
        percent,
        peak: { date: "2026-03-01", price: 2 },
        trough: { date: "2026-08-01", price: 1 },
      },
      volumeAvailable: false,
    },
  });
  const fundRisk = (symbol: string, volatility: number, drawdown: number) => ({
    tool: "analyze_risk",
    args: { symbol },
    details: {
      symbol,
      annualizedReturn: 0.08,
      annualizedVolatility: volatility,
      sharpeRatio: 0.5,
      maxDrawdown: drawdown,
      var95: 0.02,
      periodsPerYear: 252,
      provider: "yahoo",
      caveats: [],
    },
  });
  function fundsAndCoinsRun() {
    return {
      stepType: "synthesize",
      currentEvidence: [],
      priorEvidence: fetchedEvidence([
        {
          tool: "get_stock_quote",
          args: { symbol: "VOO" },
          details: { symbol: "VOO", price: 600 },
        },
        { tool: "get_stock_quote", args: { symbol: "BND" }, details: { symbol: "BND", price: 70 } },
        {
          tool: "get_crypto_price",
          args: { id: "bitcoin", symbol: "BTC" },
          details: { id: "bitcoin", symbol: "btc", price: 48_000 },
        },
        {
          tool: "get_crypto_price",
          args: { id: "ethereum", symbol: "ETH" },
          details: { id: "ethereum", symbol: "eth", price: 1_450 },
        },
        fundRisk("VOO", 0.182, 0.19),
        fundRisk("BND", 0.061, 0.08),
        coinHistory("bitcoin", "BTC", 31.4),
        coinHistory("ethereum", "ETH", 52.75),
      ]),
    };
  }
  const table = `| Symbol | Allocation % |
| --- | ---: |
| VOO | 30% |
| BND | 30% |
| BTC | 20% |
| ETH | 20% |`;

  it("requires a crypto risk disclosure above the table, naming the facts to state", () => {
    const errors = validatePortfolioOutput(
      `Bottom line: a balanced mix of funds and coins.\n\n${table}`,
      fourPositions,
      fundsAndCoinsRun(),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("crypto risk disclosure");
    expect(errors[0]).toContain("cryptocurrency is 40% of the portfolio");
    expect(errors[0]).toContain("BTC fell 31.4% from its high on 2026-03-01 to 2026-08-01");
    expect(errors[0]).toContain("ETH fell 52.75%");
  });

  it("accepts a disclosure above the table with the crypto share and a fetched drawdown", () => {
    expect(
      validatePortfolioOutput(
        `Bottom line: a balanced mix of funds and coins.\n**Crypto risk:** crypto is 40% of this portfolio, and ETH fell about 53% peak to trough in the fetched history, so this sleeve can lose half its value.\n\n${table}`,
        fourPositions,
        fundsAndCoinsRun(),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "naming the coins by ticker",
      `Bottom line: a balanced mix of funds and coins.\nBTC and ETH are 40% of this portfolio, and ETH fell 52.75% peak to trough in the fetched history.\n\n${table}`,
    ],
    [
      "with the figure on the line after the share",
      `Bottom line: a balanced mix of funds and coins.\nCrypto is 40% of this portfolio.\nIts riskiest coin, ETH, fell 52.75% peak to trough in the fetched history.\n\n${table}`,
    ],
  ])("accepts a crypto disclosure %s", (_case, text) => {
    expect(validatePortfolioOutput(text, fourPositions, fundsAndCoinsRun())).toEqual([]);
  });

  it.each([
    [
      "with the share in words",
      `Bottom line: funds and coins.\nCrypto is two fifths of this portfolio; ETH fell 52.75% peak to trough.\n\n${table}`,
    ],
    [
      "in a paragraph apart from the figure",
      `Bottom line: funds and coins.\nCrypto is 40% of this portfolio.\n\nETH fell 52.75% peak to trough.\n\n${table}`,
    ],
    [
      "below the table",
      `Bottom line: funds and coins.\n\n${table}\n\nCrypto risk: crypto is 40% of this portfolio and ETH fell 52.75% peak to trough.`,
    ],
    [
      "without the crypto share",
      `Bottom line: funds and coins.\nCrypto risk: ETH fell 52.75% peak to trough.\n\n${table}`,
    ],
    [
      "without a fetched drawdown or volatility figure",
      `Bottom line: funds and coins.\nCrypto risk: crypto is 40% of this portfolio and is very volatile.\n\n${table}`,
    ],
  ])("rejects a crypto disclosure %s", (_case, text) => {
    expect(validatePortfolioOutput(text, fourPositions, fundsAndCoinsRun())).toEqual([
      expect.stringContaining("crypto risk disclosure"),
    ]);
  });

  it("applies to a stocks-and-crypto portfolio too", () => {
    const errors = validatePortfolioOutput(
      `| Symbol | Allocation % |
| --- | ---: |
| AAPL | 30% |
| MSFT | 30% |
| bitcoin | 20% |
| ethereum | 20% |`,
      fourPositions,
      mixedRun(),
    );

    expect(errors).toEqual([expect.stringContaining("cryptocurrency is 40% of the portfolio")]);
  });

  it("asks for no crypto disclosure when the table holds no coins", () => {
    const run = fundsAndCoinsRun();
    expect(
      validatePortfolioOutput(
        `| Symbol | Allocation % |
| --- | ---: |
| VOO | 50% |
| BND | 50% |`,
        { positionCount: 2, maxSinglePositionPct: 50 },
        run,
      ),
    ).toEqual([]);
  });

  it.each([
    "Risk summary:\n- Estimated volatility is ~12% annualized.",
    "Overall portfolio risk:\n- Volatility: about 12%.",
    "The blended portfolio volatility is roughly 12%.",
    "Expected max drawdown of 25% in a bad year.",
    "Portfolio volatility is estimated at 30%.",
    "Portfolio volatility is 6.1%.",
    "Overall portfolio volatility is about 8%, anchored by VOO.",
    "Overall portfolio drawdown could reach 18.2%, led by VOO.",
    "This mix should see 12% volatility.",
    "Total volatility: 12%",
    "| Metric | Value |\n| --- | --- |\n| Portfolio volatility | 12% |",
  ])("rejects a portfolio-level risk figure no risk tool returned: %s", (summary) => {
    const errors = validatePortfolioOutput(
      `Bottom line: funds and coins.\nCrypto risk: crypto is 40% of this portfolio; ETH fell 52.75% peak to trough.\n\n${table}\n\n${summary}`,
      fourPositions,
      fundsAndCoinsRun(),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("portfolio-level risk figure");
    expect(errors[0]).toMatch(/\b(?:12|25|30|6\.1|8|18\.2)%/);
  });

  it.each([
    "Overall portfolio risk:\n- VOO volatility is 18.2% and BND's is 6.1%, per the risk tool.",
    "Overall portfolio risk:\n- The largest risk is ETH, which fell 52.75% peak to trough.",
    "Overall portfolio risk:\n- Invalidation: revisit if the portfolio drawdown exceeds 15%.",
    "Overall portfolio risk:\n- A portfolio-level volatility figure is not available from the tools.",
    "Overall, the largest drawdown the tools measured was 52.75%, for ETH.",
    "Overall drawdown: VOO volatility is 18.2%.",
    "Overall drawdown exposure comes mostly from the 20% ETH position.",
    "Bond funds have far lower volatility than the coins in the 20% slots.",
    "Cryptocurrencies are 40% of the portfolio, with 1y drawdowns of -31.4% (Bitcoin) and -52.75% (Ethereum).",
  ])("accepts risk lines that cite tool figures or state thresholds: %s", (summary) => {
    expect(
      validatePortfolioOutput(
        `Bottom line: funds and coins.\nCrypto risk: crypto is 40% of this portfolio; ETH fell 52.75% peak to trough.\n\n${table}\n\n${summary}`,
        fourPositions,
        fundsAndCoinsRun(),
      ),
    ).toEqual([]);
  });

  function oneCoinRun(riskSymbol: string) {
    return {
      stepType: "synthesize",
      currentEvidence: [],
      priorEvidence: fetchedEvidence([
        {
          tool: "get_stock_quote",
          args: { symbol: "VOO" },
          details: { symbol: "VOO", price: 600 },
        },
        {
          tool: "get_crypto_price",
          args: { id: "bitcoin", symbol: "BTC" },
          details: { id: "bitcoin", symbol: "btc", price: 48_000 },
        },
        fundRisk(riskSymbol, 0.55, 0.6),
      ]),
    };
  }
  const oneCoinTable = `| Symbol | Allocation % |
| --- | ---: |
| VOO | 70% |
| BTC | 30% |`;
  const twoPositions = { positionCount: 2, maxSinglePositionPct: 70 };

  it("names the volatility and drawdown a risk tool returned for a coin", () => {
    expect(
      validatePortfolioOutput(
        `Bottom line: mostly funds.\n\n${oneCoinTable}`,
        twoPositions,
        oneCoinRun("BTC"),
      ),
    ).toEqual([
      expect.stringContaining("BTC fell 60% at its worst, BTC annualized volatility 55%"),
    ]);
  });

  it("gives a coin none of the risk figures measured for an asset no price tool fetched", () => {
    expect(
      validatePortfolioOutput(
        `Bottom line: mostly funds.\n\n${oneCoinTable}`,
        twoPositions,
        oneCoinRun("SOL"),
      ),
    ).toEqual([expect.stringContaining("could not be measured from the fetched data")]);
  });

  it("rejects a portfolio figure credited to a holding no risk tool measured", () => {
    expect(
      validatePortfolioOutput(
        `Bottom line: mostly funds.\nCrypto risk: crypto is 30% of the portfolio and its drawdown could not be measured.\n\n${oneCoinTable}\n\nPortfolio volatility is about 15%, mostly from VOO.`,
        twoPositions,
        oneCoinRun("SOL"),
      ),
    ).toEqual([expect.stringContaining("portfolio-level risk figure 15%")]);
  });

  it("reports a crypto disclosure the repair still omits as a notice of the fetched facts", () => {
    const validation = createPortfolioOutputValidation(fourPositions, "etfs_and_crypto");

    expect(
      validation.unmetRequest?.(fundsAndCoinsRun(), `Bottom line: funds and coins.\n\n${table}`),
    ).toBe(
      "Crypto risk: cryptocurrency is 40% of this portfolio. In the fetched data, BTC fell 31.4% from its high on 2026-03-01 to 2026-08-01; ETH fell 52.75% from its high on 2026-03-01 to 2026-08-01. The answer above does not state this risk; weigh it before investing.",
    );
    expect(
      createPortfolioOutputValidation(twoPositions, "etfs_and_crypto").unmetRequest?.(
        oneCoinRun("SOL"),
        `Bottom line: mostly funds.\n\n${oneCoinTable}`,
      ),
    ).toBe(
      "Crypto risk: cryptocurrency is 30% of this portfolio. Its drawdown and volatility could not be measured from the fetched data. The answer above does not state this risk; weigh it before investing.",
    );
  });

  it("still fails a repaired answer whose only gaps are not notices", () => {
    const validation = createPortfolioOutputValidation(fourPositions, "etfs_and_crypto");

    expect(
      validation.unmetRequest?.(
        fundsAndCoinsRun(),
        `Bottom line: funds and coins.\nCrypto is 40% of this portfolio; ETH fell 52.75% peak to trough.\n\n${table}`,
      ),
    ).toBeUndefined();

    expect(
      validation.unmetRequest?.(
        fundsAndCoinsRun(),
        `Bottom line: funds and coins.\n\n${table}\n\nPortfolio volatility is about 12%.`,
      ),
    ).toBeUndefined();
  });
});

describe("risk the final table leaves unchecked or misstates", () => {
  const constraints = { positionCount: 4, maxSinglePositionPct: 40 };
  const risk = (symbol: string, volatility: number, drawdown: number) => ({
    tool: "analyze_risk",
    args: { symbol, period: "5y" },
    details: { symbol, annualizedVolatility: volatility, maxDrawdown: drawdown },
  });
  const run = (extra: Array<{ tool: string; args: unknown; details: unknown }> = []) => ({
    stepType: "synthesize",
    currentEvidence: [],
    priorEvidence: fetchedEvidence([
      ...["VOO", "VWO", "SGOV", "TIP", "GLD"].map((symbol) => ({
        tool: "get_stock_quote",
        args: { symbol },
        details: { symbol, price: 100 },
      })),
      risk("VOO", 0.1732, 0.2541),
      risk("VWO", 0.1816, 0.3106),
      risk("SGOV", 0.0114, 0.0068),
      risk("TIP", 0.0631, 0.1433),
      ...extra,
    ]),
  });
  const gldRisk = risk("GLD", 0.1961, 0.3489);
  const answer = (summary: string) => `Bottom line: a balanced mix.

| Symbol | Alloc | Role |
|---|---|---|
| VOO | 40% | Core Equity |
| SGOV | 30% | Cash Stability |
| GLD | 20% | Inflation Ballast |
| VWO | 10% | Emerging Mkts |

**Risk Summary:**
- ${summary}`;
  const validation = createPortfolioOutputValidation(
    constraints,
    "diversified_etf_building_blocks",
  );

  it.each([
    [
      "Underlying max drawdowns range from 0.68% (SGOV) to 31.06% (VWO); correlation is low.",
      "drawdown",
      "GLD 34.89%",
    ],
    [
      "Drawdowns reach 31.06% (VWO); volatilities span 1.14% to 18.16%.",
      "volatility",
      "GLD 19.61%",
    ],
    ["Historical 5y drawdowns span 25.4% (VOO) to 34.9% (GLD).", "drawdown", "SGOV 0.68%"],
  ])("sends back a range that leaves a holding out: %s", (summary, kind, left) => {
    const errors = validation.validate(answer(summary), run([gldRisk]));

    expect(errors).toEqual([expect.stringContaining(`${kind} range`)]);
    expect(errors[0]).toContain(left);
    // The range the error asks for has to pass when the model writes it.
    const advised = /in the table \((.*%.*)\), or name/.exec(errors[0])?.[1];
    expect(
      validation.validate(answer(`Max ${kind} runs from ${advised}.`), run([gldRisk])),
    ).toEqual([]);
    expect(advised).toMatch(/^[\d.]+% \(SGOV\) to [\d.]+% \(GLD\)$/);
  });

  it.each([
    "Underlying max drawdowns range from 0.68% (SGOV) to 34.89% (GLD).",
    "The horizon absorbs equity volatility (VOO/VWO drawdowns ~25-31%).",
    "Equity drawdowns ranged from 25.41% to 31.06% for VOO and VWO.",
    "GLD fell most; revisit if VOO drawdowns exceed 25-31%.",
    "VOO volatility 17.32%, max drawdown 25.41%; GLD volatility 19.61%, max drawdown 34.89%.",
  ])("accepts a full range, or one stated for named holdings: %s", (summary) => {
    expect(validation.validate(answer(summary), run([gldRisk]))).toEqual([]);
  });

  it("completes with the measured range when the repair keeps the wrong one", () => {
    const text = answer("Max drawdowns range from 0.68% (SGOV) to 31.06% (VWO).");

    expect(validation.unmetRequest?.(run([gldRisk]), text)).toMatch(
      /drawdown range of 0\.68% to 31\.06%.*leaves out GLD 34\.89%.*0\.68% \(SGOV\) to 34\.89% \(GLD\)/,
    );
  });

  it("owes a notice for a final holding no risk tool measured, unless a gap already names it", () => {
    const text = answer("Low correlation.");

    expect(validation.validate(text, run())).toEqual([]);
    const notice = validation.notice?.(text, run());
    expect(notice?.text).toMatch(/^Risk check incomplete for GLD:/);
    expect(notice?.text).not.toMatch(/VOO|VWO|SGOV|TIP/);
    expect(validation.notice?.(text, run([gldRisk]))).toBeUndefined();
    expect(
      validation.notice?.(text, { ...run(), evidenceGaps: [notice?.text ?? ""] }),
    ).toBeUndefined();
  });
});
