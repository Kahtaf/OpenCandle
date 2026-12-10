import { describe, expect, it } from "vitest";
import {
  extractDcfCurrencyRefusal,
  extractOptionChainSummary,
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
      calls: [{ type: "call", strike: 105, expiration: "2026-12-18", bid: 1.9 }],
    };
    const summary = { symbol: "XYZ", expiration: "2026-12-18", puts: [95, 100], calls: [105] };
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
    ).toEqual({ symbol: "XYZ", expiration: "2026-12-18", puts: [100], calls: [] });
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
