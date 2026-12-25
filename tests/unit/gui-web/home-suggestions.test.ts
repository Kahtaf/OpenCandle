import { describe, expect, it } from "vitest";
import { homePromptsForMarketState } from "../../../gui/web/src/components/chat/home-prompts.js";

describe("homePromptsForMarketState", () => {
  it("suggests the first named watchlist and portfolio that contain saved positions", () => {
    expect(
      homePromptsForMarketState({
        watchlists: [
          { id: "empty-watchlist", name: "Empty" },
          { id: "growth", name: "Growth" },
        ],
        watchlistItems: [{ id: "watchlist-item", watchlistId: "growth", symbol: "NVDA" }],
        portfolios: [
          { id: "empty-portfolio", name: "Empty portfolio" },
          { id: "brokerage", name: "Interactive Brokers" },
        ],
        portfolioLots: [{ id: "lot-1", portfolioId: "brokerage", symbol: "AMD" }],
      }),
    ).toEqual([
      ["What's moving in Growth?", "What's moving in my Growth watchlist?"],
      ["How is Interactive Brokers doing?", "How is my Interactive Brokers portfolio doing?"],
    ]);
  });

  it("uses natural copy for default saved collections", () => {
    expect(
      homePromptsForMarketState({
        watchlists: [{ id: "default-watchlist", name: "Default" }],
        watchlistItems: [{ watchlistId: "default-watchlist", symbol: "NVDA" }],
        portfolios: [{ id: "default-portfolio", name: "Default" }],
        portfolioLots: [{ portfolioId: "default-portfolio", symbol: "AMD" }],
      }),
    ).toEqual([
      ["What's moving in my watchlist?", "What's moving in my watchlist?"],
      ["How is my portfolio doing?", "How is my portfolio doing?"],
    ]);
  });
});
