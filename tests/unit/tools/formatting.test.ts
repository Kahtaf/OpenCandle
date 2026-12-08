import { describe, expect, it } from "vitest";
import { formatLargeNumber, formatMoney } from "../../../src/tools/formatting.js";

describe("tool output formatting", () => {
  it("formats large financial values with stable magnitude suffixes", () => {
    expect(formatLargeNumber(1_250_000)).toBe("1.25M");
    expect(formatLargeNumber(2_500_000_000)).toBe("2.50B");
    expect(formatLargeNumber(3_750_000_000_000)).toBe("3.75T");
    expect(formatLargeNumber(1_234)).toBe((1_234).toLocaleString());
  });

  it("labels money in the given currency and never assumes dollars", () => {
    expect(formatMoney(180, "USD")).toBe("$180.00");
    expect(formatMoney(1.08, "GBP")).toBe("GBP 1.08");
    expect(formatMoney(1.08, null)).toBe("1.08");
    expect(formatMoney(1.08, undefined)).toBe("1.08");
  });
});
