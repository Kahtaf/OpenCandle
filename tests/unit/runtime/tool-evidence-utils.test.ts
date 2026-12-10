import { describe, expect, it } from "vitest";
import {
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

  it("does not summarize a result that is not an option chain", () => {
    expect(extractOptionChainSummary({ content: [], details: null })).toBeUndefined();
    expect(extractOptionChainSummary({ symbol: "XYZ", price: 10 })).toBeUndefined();
    expect(
      extractOptionChainSummary({ symbol: "XYZ", expirationDate: "2026-12-18", puts: "none" }),
    ).toBeUndefined();
  });
});
