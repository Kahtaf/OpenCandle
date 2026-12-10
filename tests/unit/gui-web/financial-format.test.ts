import { describe, expect, it } from "vitest";
import {
  formatChartPrice,
  formatCompactMoney,
  formatCompactNumber,
  formatEps,
  formatMoney,
  formatPrice,
  formatQuantity,
  formatSignedMoneyChange,
  plainUsTickerCurrency,
} from "../../../gui/web/src/lib/financial-format.js";

describe("shared financial formatting", () => {
  it("formats prices with separators and the instrument currency", () => {
    expect(formatMoney(2160.8, "USD")).toBe("$2,160.80");
    expect(formatMoney(2160.8, "CAD")).toBe("CAD 2,160.80");
    expect(formatMoney(2160.8, "JPY")).toBe("JPY 2,161");
    expect(formatMoney(71_300, "KRW")).toBe("KRW 71,300");
    expect(formatPrice(6321.45, null)).toBe("6,321.45");
    expect(formatPrice(420.5, "CAD")).toBe("CAD 420.50");
  });

  it("uses compact notation for large counts and currency values", () => {
    expect(formatCompactNumber(52_700_000)).toBe("52.7M");
    expect(formatCompactMoney(3_000_000_000, "CAD")).toBe("CAD 3.00B");
  });

  it("keeps signed amount and percentage together", () => {
    expect(formatSignedMoneyChange(-904, -17, "USD")).toBe("−$904.00 (−17.0%)");
    expect(formatSignedMoneyChange(1000, 12.5, "CAD")).toBe("+CAD 1,000.00 (+12.5%)");
  });

  it("removes decimal noise from large chart scales", () => {
    expect(formatChartPrice(63_086.42)).toBe("63,086");
    expect(formatChartPrice(216)).toBe("216.00");
    expect(formatChartPrice(216.3)).toBe("216.30");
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
    expect(formatSignedMoneyChange(-904, -17, null)).toBe("−904.00 (−17.0%)");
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
    expect(formatSignedMoneyChange(null, null, "USD")).toBe("—");
  });
});
