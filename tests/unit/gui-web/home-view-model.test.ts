import { describe, expect, it } from "vitest";
import { orderWatchlistMovers } from "../../../gui/web/src/features/home/home-view-model.js";

describe("orderWatchlistMovers", () => {
  it("sorts mixed signs by absolute change and leaves missing changes last", () => {
    const quotes = [
      { symbol: "FLAT", changePercent: 0.5 },
      { symbol: "DOWN", changePercent: -3.2 },
      { symbol: "MISSING" },
      { symbol: "UP", changePercent: 1.4 },
      { symbol: "INVALID", changePercent: Number.NaN },
    ];

    const ordered = orderWatchlistMovers(quotes);

    expect(ordered.map((quote) => quote.symbol)).toEqual([
      "DOWN",
      "UP",
      "FLAT",
      "MISSING",
      "INVALID",
    ]);
    expect(quotes.map((quote) => quote.symbol)).toEqual([
      "FLAT",
      "DOWN",
      "MISSING",
      "UP",
      "INVALID",
    ]);
  });

  it("lists a symbol saved in several watchlists once, keeping a row that has a change", () => {
    const ordered = orderWatchlistMovers([
      { itemId: 1, symbol: "NVDA" },
      { itemId: 2, symbol: "AMD", changePercent: 1 },
      { itemId: 3, symbol: "NVDA", changePercent: 4 },
    ]);

    expect(ordered.map((quote) => quote.itemId)).toEqual([3, 2]);
  });
});
