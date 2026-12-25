import { describe, expect, it } from "vitest";
import { BEARISH_TERMS, BULLISH_TERMS } from "../../../src/sentiment/keywords.js";

describe("shared keyword lists", () => {
  it("bullish terms have no duplicates", () => {
    expect(new Set(BULLISH_TERMS).size).toBe(BULLISH_TERMS.length);
  });

  it("bearish terms have no duplicates", () => {
    expect(new Set(BEARISH_TERMS).size).toBe(BEARISH_TERMS.length);
  });
});
