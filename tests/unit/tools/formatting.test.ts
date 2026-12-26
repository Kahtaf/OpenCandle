import { describe, expect, it } from "vitest";
import {
  formatEps,
  formatLargeMoney,
  formatLargeNumber,
  formatMoney,
  formatUnitChange,
  formatUnitMoney,
} from "../../../src/tools/formatting.js";

describe("tool output formatting", () => {
  it("formats large financial values with stable magnitude suffixes", () => {
    expect(formatLargeNumber(1_250_000)).toBe("1.25M");
    expect(formatLargeNumber(2_500_000_000)).toBe("2.50B");
    expect(formatLargeNumber(3_750_000_000_000)).toBe("3.75T");
    expect(formatLargeNumber(1_234)).toBe((1_234).toLocaleString());
  });

  it("scales a negative value like a positive one", () => {
    expect(formatLargeNumber(-4_169_000_000)).toBe("-4.17B");
    expect(formatLargeNumber(-1_250_000)).toBe("-1.25M");
    expect(formatLargeNumber(-3_750_000_000_000)).toBe("-3.75T");
  });

  it("promotes a value that rounds to 1000 of one unit to the next unit", () => {
    expect(formatLargeNumber(999_999_999)).toBe("1.00B");
    expect(formatLargeNumber(-999_995_000)).toBe("-1.00B");
    expect(formatLargeNumber(999_995_000_000)).toBe("1.00T");
    expect(formatLargeNumber(999_994_999)).toBe("999.99M");
  });

  it("never prints a negative zero", () => {
    expect(formatLargeNumber(-0)).toBe("0");
    expect(formatLargeMoney(-0, "USD")).toBe("$0");
  });

  it("puts a loss's minus sign before the currency label", () => {
    expect(formatLargeMoney(-4_169_000_000, "USD")).toBe("-$4.17B");
    expect(formatLargeMoney(-2_500_000, "EUR")).toBe("-EUR 2.50M");
    expect(formatLargeMoney(112_010_000_000, "USD")).toBe("$112.01B");
    expect(formatLargeMoney(-4_169_000_000, null)).toBe("-4.17B");
  });

  it("labels money in the given currency and never assumes dollars", () => {
    expect(formatMoney(180, "USD")).toBe("$180.00");
    expect(formatMoney(1.08, "GBP")).toBe("GBP 1.08");
    expect(formatMoney(1.08, null)).toBe("1.08");
    expect(formatMoney(1.08, undefined)).toBe("1.08");
  });

  it("prints a currency's own minor-unit digits, never invented decimals", () => {
    expect(formatMoney(2450.5, "JPY")).toBe("JPY 2451");
    expect(formatMoney(71_300, "KRW")).toBe("KRW 71300");
    expect(formatMoney(248.8, "USD")).toBe("$248.80");
    expect(formatMoney(1.2346, "KWD")).toBe("KWD 1.235");
    expect(formatMoney(248.8, "XAU")).toBe("XAU 248.80");
  });

  it("keeps EPS decimals only when the figure has them", () => {
    expect(formatEps(245, "JPY")).toBe("JPY 245");
    expect(formatEps(26.65, "JPY")).toBe("JPY 26.65");
    expect(formatEps(7.5, "USD")).toBe("$7.50");
    expect(formatEps(7, "USD")).toBe("$7.00");
    expect(formatEps(1.5, null)).toBe("1.50");
  });

  it("keeps four significant digits for a price or cost below one", () => {
    expect(formatUnitMoney(0.00001234, "USD")).toBe("$0.00001234");
    expect(formatUnitMoney(0.5, "USD")).toBe("$0.50");
    expect(formatUnitMoney(0.12345, "GBP")).toBe("GBP 0.1235");
    expect(formatUnitMoney(28, "USD")).toBe("$28.00");
    expect(formatUnitMoney(26.65, "JPY")).toBe("JPY 26.65");
    expect(formatUnitMoney(0, "USD")).toBe("$0.00");
  });

  it("keeps four decimals for a currency rate, whatever the quote currency", () => {
    expect(formatUnitMoney(161.8, "JPY", "JPY=X")).toBe("JPY 161.80");
    expect(formatUnitMoney(161.985, "JPY", "JPY=X")).toBe("JPY 161.985");
    expect(formatUnitMoney(1.0704, "USD", "EURUSD=X")).toBe("$1.0704");
    expect(formatUnitMoney(1.0704, "USD", "AAPL")).toBe("$1.07");
    expect(formatUnitMoney(162, "JPY", "JPY=X")).toBe("JPY 162.00");
  });

  it("states a price change at the price's precision, and never as a false zero", () => {
    expect(formatUnitChange(0.456787, 189.72, "USD")).toBe("$0.46");
    expect(formatUnitChange(-0.154, 161.8, "JPY", "JPY=X")).toBe("-JPY 0.154");
    expect(formatUnitChange(0.0005, 1.0704, "USD", "EURUSD=X")).toBe("$0.0005");
    expect(formatUnitChange(0.0035, 1.2705, "GBP")).toBe("GBP 0.0035");
    expect(formatUnitChange(0.00000012, 0.00000321, "USD")).toBe("$0.00000012");
    expect(formatUnitChange(0, 189.72, "USD")).toBe("$0.00");
  });
});
