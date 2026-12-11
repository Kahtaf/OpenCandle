import { describe, expect, it } from "vitest";
import {
  extractDcfCurrencyRefusal,
  extractOptionChainSummary,
  extractRiskStats,
  serializeToolValue,
  truncateToolValue,
} from "../../../src/runtime/tool-evidence-utils.js";

describe("tool evidence utilities", () => {
  it("serializes strings, structured values, and circular values safely", () => {
    expect(serializeToolValue("already text")).toBe("already text");
    expect(serializeToolValue({ symbol: "AAPL", price: 123 })).toBe(
      '{"symbol":"AAPL","price":123}',
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(serializeToolValue(circular)).toBe("[object Object]");
  });

  it("caps evidence previews without changing shorter values", () => {
    expect(truncateToolValue("abcdef", 3)).toBe("abc");
    expect(truncateToolValue("abc", 3)).toBe("abc");
  });

  it("summarizes an option chain's symbol, expiry and strikes for grounding", () => {
    const details = {
      symbol: "XYZ",
      expirationDate: "2026-12-18",
      underlyingPrice: 101.5,
      puts: [
        { type: "put", strike: 95, expiration: "2026-12-18", bid: 1.1 },
        { type: "put", strike: 100, expiration: "2026-12-18", bid: 2.4 },
      ],
      calls: [{ type: "call", strike: 105, expiration: "2026-12-18", bid: 1.9, lastPrice: 2.05 }],
      currency: "USD",
    };
    const summary = {
      symbol: "XYZ",
      expiration: "2026-12-18",
      puts: [95, 100],
      calls: [105],
      callQuotes: [{ strike: 105, bid: 1.9, lastPrice: 2.05 }],
      currency: "USD",
    };
    expect(extractOptionChainSummary({ content: [], details })).toEqual(summary);
    expect(extractOptionChainSummary(details)).toEqual(summary);
  });

  it("skips chain rows without a numeric strike", () => {
    expect(
      extractOptionChainSummary({
        symbol: "XYZ",
        expirationDate: "2026-12-18",
        puts: [{ strike: "95" }, { strike: 100 }, null, { strike: Number.NaN }],
        calls: [],
      }),
    ).toEqual({ symbol: "XYZ", expiration: "2026-12-18", puts: [100], calls: [], callQuotes: [] });
  });

  it("keeps a call's valid bid when it has no last price", () => {
    const summary = extractOptionChainSummary({
      symbol: "XYZ",
      expirationDate: "2026-12-18",
      puts: [],
      calls: [{ strike: 105, bid: 1.9 }],
    });
    expect(summary?.callQuotes).toEqual([{ strike: 105, bid: 1.9 }]);
  });

  it("keeps a call's quote when its bid or last price is a number, and no unstated currency", () => {
    const summary = extractOptionChainSummary({
      symbol: "XYZ",
      expirationDate: "2026-12-18",
      currency: null,
      puts: [],
      calls: [
        { strike: 105, bid: 1.9, lastPrice: 2 },
        { strike: 110, bid: "0.5", lastPrice: 0.6 },
        { strike: 115 },
      ],
    });
    expect(summary?.calls).toEqual([105, 110, 115]);
    expect(summary?.callQuotes).toEqual([
      { strike: 105, bid: 1.9, lastPrice: 2 },
      { strike: 110, lastPrice: 0.6 },
    ]);
    expect(summary).not.toHaveProperty("currency");
  });

  it("gives no quote for a call entry with no numeric strike", () => {
    const summary = extractOptionChainSummary({
      symbol: "XYZ",
      expirationDate: "2026-12-18",
      puts: [],
      calls: ["105 call", { strike: "110", bid: 0.5 }, { strike: 115, bid: 0.4 }],
    });
    expect(summary?.callQuotes).toEqual([{ strike: 115, bid: 0.4 }]);
  });

  it("does not summarize a result that is not an option chain", () => {
    expect(extractOptionChainSummary({ content: [], details: null })).toBeUndefined();
    expect(extractOptionChainSummary({ symbol: "XYZ", price: 10 })).toBeUndefined();
    expect(
      extractOptionChainSummary({ symbol: "XYZ", expirationDate: "2026-12-18", puts: "none" }),
    ).toBeUndefined();
    expect(extractOptionChainSummary("**XYZ chain**")).toBeUndefined();
    expect(extractOptionChainSummary(null)).toBeUndefined();
    const chain = { symbol: "XYZ", expirationDate: "2026-12-18", puts: [], calls: [] };
    expect(extractOptionChainSummary({ ...chain, symbol: "" })).toBeUndefined();
    expect(extractOptionChainSummary({ ...chain, symbol: 7 })).toBeUndefined();
    expect(extractOptionChainSummary({ ...chain, expirationDate: 20261218 })).toBeUndefined();
    expect(extractOptionChainSummary({ ...chain, calls: undefined })).toBeUndefined();
  });
});

describe("extractDcfCurrencyRefusal", () => {
  const refusal = {
    symbol: "TM",
    statementCurrency: "JPY",
    priceCurrency: "USD",
    reason: "statements report in JPY and the quote is in USD",
    code: "unsupported_currency",
  };

  it("reads the refusal from a result envelope or from bare details", () => {
    expect(
      extractDcfCurrencyRefusal({ content: [], details: { currencyRefusal: refusal } }),
    ).toEqual(refusal);
    expect(extractDcfCurrencyRefusal({ currencyRefusal: refusal })).toEqual(refusal);
  });

  it("is null when the DCF compared value and price", () => {
    expect(extractDcfCurrencyRefusal({ details: { currencyRefusal: null } })).toBeNull();
  });

  it("is null when the refusal lacks a symbol or reason", () => {
    expect(
      extractDcfCurrencyRefusal({ currencyRefusal: { ...refusal, symbol: undefined } }),
    ).toBeNull();
    expect(extractDcfCurrencyRefusal({ currencyRefusal: { ...refusal, reason: 7 } })).toBeNull();
  });

  it("is undefined for a result that carries no currency refusal field", () => {
    expect(extractDcfCurrencyRefusal({ details: { upside: 0.1 } })).toBeUndefined();
    expect(extractDcfCurrencyRefusal("**TM DCF**")).toBeUndefined();
    expect(extractDcfCurrencyRefusal(null)).toBeUndefined();
  });

  it("reads an empty or missing currency as unknown and a missing code as empty", () => {
    expect(
      extractDcfCurrencyRefusal({
        currencyRefusal: { ...refusal, statementCurrency: "", priceCurrency: undefined, code: 3 },
      }),
    ).toEqual({ ...refusal, statementCurrency: null, priceCurrency: null, code: "" });
  });
});

describe("extractRiskStats", () => {
  it("reads an analyze_risk result's fractions as percents", () => {
    expect(
      extractRiskStats({
        content: [],
        details: {
          annualizedVolatility: 0.1823,
          maxDrawdown: -0.19,
          var95: -0.021,
          annualizedReturn: 0.08,
        },
      }),
    ).toEqual({ volatilityPct: 18.23, maxDrawdownPct: 19, var95Pct: 2.1, annualizedReturnPct: 8 });
  });

  it("leaves out VaR and return when the risk result has none", () => {
    expect(extractRiskStats({ annualizedVolatility: 0.55, maxDrawdown: 0.6 })).toEqual({
      volatilityPct: 55,
      maxDrawdownPct: 60,
    });
  });

  it("reads a crypto history's candle drawdown with its dates", () => {
    expect(
      extractRiskStats({
        details: {
          maxDrawdown: {
            percent: -31.456,
            peak: { date: "2026-03-01", price: 2 },
            trough: { date: "2026-08-01", price: 1 },
          },
        },
      }),
    ).toEqual({
      maxDrawdownPct: 31.46,
      drawdownPeakDate: "2026-03-01",
      drawdownTroughDate: "2026-08-01",
    });
  });

  it("reads a candle drawdown without dates when the history gives none", () => {
    expect(extractRiskStats({ maxDrawdown: { percent: 12.5, peak: null, trough: "x" } })).toEqual({
      maxDrawdownPct: 12.5,
    });
    expect(
      extractRiskStats({ maxDrawdown: { percent: 12.5, peak: { date: 1 }, trough: { date: 2 } } }),
    ).toEqual({ maxDrawdownPct: 12.5 });
  });

  it("returns nothing for a result without risk figures", () => {
    expect(extractRiskStats({ details: { price: 10 } })).toBeUndefined();
    expect(extractRiskStats("text")).toBeUndefined();
  });
});
