import { describe, expect, it } from "vitest";
import {
  formatChartPrice,
  formatCompactMoney,
  formatCompactNumber,
  formatEps,
  formatMoney,
  formatQuantity,
  formatSignedMoney,
  formatSignedUnitChange,
  formatUnitMoney,
  plainUsTickerCurrency,
} from "../../../gui/web/src/lib/financial-format.js";

describe("shared financial formatting", () => {
  it("formats prices with separators and the instrument currency", () => {
    expect(formatMoney(2160.8, "USD")).toBe("$2,160.80");
    expect(formatMoney(2160.8, "CAD")).toBe("CAD 2,160.80");
    expect(formatMoney(2160.8, "JPY")).toBe("JPY 2,161");
    expect(formatMoney(71_300, "KRW")).toBe("KRW 71,300");
    expect(formatMoney(6321.45, null)).toBe("6,321.45");
    expect(formatMoney(420.5, "CAD")).toBe("CAD 420.50");
  });

  it("uses compact notation for large counts and currency values", () => {
    expect(formatCompactNumber(52_700_000)).toBe("52.7M");
    expect(formatCompactMoney(3_000_000_000, "CAD")).toBe("CAD 3.00B");
  });

  it("puts the sign before the currency", () => {
    expect(formatSignedMoney(-904, "USD")).toBe("−$904.00");
    expect(formatSignedMoney(1000, "CAD")).toBe("+CAD 1,000.00");
    expect(formatSignedMoney(null, "USD")).toBe("—");
  });

  it("removes decimal noise from large chart scales", () => {
    expect(formatChartPrice(63_086.42)).toBe("63,086");
    expect(formatChartPrice(216)).toBe("216.00");
    expect(formatChartPrice(216.3)).toBe("216.30");
  });

  it("never shows a sub-cent price, or its change, as zero", () => {
    expect(formatUnitMoney(0.00000321, "USD")).toBe("$0.00000321");
    expect(formatSignedUnitChange(-0.00000012, 0.00000321, "USD")).toBe("−$0.00000012");
    expect(formatUnitMoney(2160.8, "USD")).toBe("$2,160.80");
    expect(formatUnitMoney(2161, "JPY")).toBe("JPY 2,161");
    expect(formatUnitMoney(undefined, "USD")).toBe("—");
  });

  it("keeps a currency rate's decimals in the price and in its change", () => {
    expect(formatUnitMoney(161.8, "JPY", "JPY=X")).toBe("JPY 161.80");
    expect(formatSignedUnitChange(-0.154, 161.8, "JPY", "JPY=X")).toBe("−JPY 0.154");
    expect(formatUnitMoney(1.0704, "USD", "EURUSD=X")).toBe("$1.0704");
    expect(formatSignedUnitChange(0.0005, 1.0704, "USD", "EURUSD=X")).toBe("+$0.0005");
  });

  it("preserves fractional holding quantities", () => {
    expect(formatQuantity(0.001)).toBe("0.001");
    expect(formatQuantity(0.00000001)).toBe("0.00000001");
    expect(formatQuantity(12.5)).toBe("12.5");
  });

  it("prints a bare amount when the currency is missing or not an ISO code", () => {
    expect(formatMoney(2160.8, null)).toBe("2,160.80");
    expect(formatMoney(2160.8, undefined)).toBe("2,160.80");
    // GBp is pence; upper-casing it to GBP would print pence as pounds.
    expect(formatMoney(216.5, "GBp")).toBe("216.50");
    expect(formatCompactMoney(3_000_000_000, null)).toBe("3.00B");
  });

  it("keeps EPS decimals only when the figure has them", () => {
    expect(formatEps(245, "JPY")).toBe("JPY 245");
    expect(formatEps(26.65, "JPY")).toBe("JPY 26.65");
    expect(formatEps(7.5, "USD")).toBe("$7.50");
    expect(formatEps(1.5, null)).toBe("1.50");
  });

  it("names dollars only for a plain US ticker", () => {
    expect(plainUsTickerCurrency("AAPL")).toBe("USD");
    expect(plainUsTickerCurrency("brk-b")).toBe("USD");
    expect(plainUsTickerCurrency("SHOP.TO")).toBeNull();
    expect(plainUsTickerCurrency("7203.T")).toBeNull();
    expect(plainUsTickerCurrency(undefined)).toBeNull();
  });

  it("returns a dash for unavailable numeric values", () => {
    expect(formatMoney(Number.NaN, "USD")).toBe("—");
    expect(formatCompactNumber(undefined)).toBe("—");
  });
});
