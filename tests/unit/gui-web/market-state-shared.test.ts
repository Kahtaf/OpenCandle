import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  filterItems,
  money,
  moneyOrDash,
  RowActions,
} from "../../../gui/web/src/features/market-state/shared.jsx";

describe("market-state money helpers", () => {
  it("print the stated currency, and a bare amount when none is stated", () => {
    expect(money(190, "USD")).toBe("$190.00");
    expect(money(1.0995, "GBP")).toBe("GBP 1.10");
    expect(money(3376)).toBe("3,376.00");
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

describe("RowActions", () => {
  it("renders tuple and object actions, keeping read-only-safe actions enabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(RowActions, {
        disabled: true,
        actions: [["Remove", () => {}], { label: "Open", onClick: () => {}, readOnlySafe: true }],
      }),
    );

    const button = (label: string) =>
      html.split("<button").find((chunk) => chunk.includes(`>${label}</button>`)) ?? "";
    expect(button("Remove")).toContain('disabled=""');
    expect(button("Open")).not.toContain('disabled=""');
  });
});
