import { describe, expect, it } from "vitest";
import {
  normalizeCurrencyUnit,
  parseReportingCurrency,
} from "../../../src/portfolio/currency-unit.js";

describe("explicit currency units", () => {
  it.each([
    ["GBp", "GBP", 0.01],
    ["GBX", "GBP", 0.01],
    ["ZAc", "ZAR", 0.01],
    ["ILA", "ILS", 0.01],
    ["GBP", "GBP", 1],
    ["EUR", "EUR", 1],
    ["CAD", "CAD", 1],
  ])("normalizes %s without losing scale", (raw, currency, scale) => {
    expect(normalizeCurrencyUnit(raw)).toEqual({ raw, currency, scale });
  });
  it.each([null, undefined, "", "gbp", "ZAC", "zac", "ila", "XYZ"])(
    "rejects missing or ambiguous unit %s",
    (unit) => {
      expect(normalizeCurrencyUnit(unit)).toBeNull();
    },
  );
});

describe("statement reporting currency", () => {
  it.each([
    ["EUR", "EUR"],
    [" USD ", "USD"],
    ["GBp", null],
    ["ZAc", null],
    ["", null],
    [undefined, null],
    [42, null],
  ])("parses %j as %j", (raw, currency) => {
    expect(parseReportingCurrency(raw)).toBe(currency);
  });
});
