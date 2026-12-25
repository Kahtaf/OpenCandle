import { describe, expect, it } from "vitest";
import { filterItems, moneyOrDash } from "../../../gui/web/src/features/market-state/shared.jsx";

describe("market-state money helpers", () => {
  it("print a dash for a missing amount and a bare amount when no currency is stated", () => {
    expect(moneyOrDash(undefined, "USD")).toBe("—");
    expect(moneyOrDash(3376, null)).toBe("3,376.00");
  });
});

describe("filterItems", () => {
  const items = [
    { symbol: "AAPL", tags: ["tech", "mega cap"] },
    { symbol: "VOD.L", tags: ["telecom"] },
    { symbol: "XYZ" },
  ];

  it("returns every item for a blank filter", () => {
    expect(filterItems(items, "   ", ["symbol"])).toBe(items);
  });

  it("matches inside list-valued fields and skips missing ones", () => {
    expect(filterItems(items, "MEGA", ["tags"]).map((item) => item.symbol)).toEqual(["AAPL"]);
    expect(filterItems(items, "vod", ["tags", "symbol"]).map((item) => item.symbol)).toEqual([
      "VOD.L",
    ]);
    expect(filterItems(items, "telecom", ["missing"])).toEqual([]);
  });
});
