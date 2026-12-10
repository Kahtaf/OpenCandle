import { describe, expect, it } from "vitest";
import {
  extractDcfCurrencyRefusal,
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
