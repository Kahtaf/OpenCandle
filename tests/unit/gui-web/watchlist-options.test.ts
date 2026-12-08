import { describe, expect, it } from "vitest";
import {
  attachMenuOptions,
  normalizeWatchlistOptions,
  watchlistAttachmentForOption,
} from "../../../gui/web/src/features/chat/watchlist-options.js";

describe("GUI watchlist options", () => {
  it("normalizes named watchlists for chat controls", () => {
    expect(
      normalizeWatchlistOptions([
        { id: 7, name: "MAG7" },
        { id: 8, name: " ETFs " },
        { id: 9, name: "" },
      ]),
    ).toEqual([
      { id: "7", name: "MAG7" },
      { id: "8", name: "ETFs" },
    ]);
  });

  it("falls back to the default watchlist when state has not loaded", () => {
    expect(normalizeWatchlistOptions([])).toEqual([{ id: "default", name: "Default" }]);
  });

  it("labels watchlist chat attachments with the selected list name", () => {
    expect(watchlistAttachmentForOption({ id: "7", name: "MAG7" })).toEqual({
      kind: "watchlist",
      id: "7",
      label: "Watchlist: MAG7",
    });
  });
});

describe("GUI attach menu options", () => {
  it("marks every option as loading before market state arrives", () => {
    expect(attachMenuOptions(undefined)).toEqual({
      portfolios: [{ id: "default", name: "Default", unavailableReason: "Loading…" }],
      watchlists: [{ id: "default", name: "Default", unavailableReason: "Loading…" }],
      latestReportUnavailableReason: "Loading…",
    });
  });

  it("disables empty portfolios, empty watchlists and a missing report with a reason", () => {
    expect(
      attachMenuOptions({
        loaded: true,
        portfolios: [{ id: 1, name: "Core" }],
        portfolio: [],
        watchlists: [{ id: 7, name: "MAG7" }],
        watchlist: [],
        reportRuns: [],
      }),
    ).toEqual({
      portfolios: [{ id: "1", name: "Core", unavailableReason: "No holdings yet" }],
      watchlists: [{ id: "7", name: "MAG7", unavailableReason: "No symbols yet" }],
      latestReportUnavailableReason: "No report yet",
    });
  });

  it("enables portfolios with holdings, watchlists with symbols and a present report", () => {
    expect(
      attachMenuOptions({
        loaded: true,
        portfolios: [
          { id: 1, name: "Core" },
          { id: 2, name: "Empty" },
        ],
        portfolio: [{ portfolioId: 1 }, { portfolioId: 1 }],
        watchlists: [
          { id: 7, name: "MAG7" },
          { id: 8, name: "ETFs" },
        ],
        watchlist: [{ watchlistId: 8 }],
        reportRuns: [{ id: "run-1" }],
      }),
    ).toEqual({
      portfolios: [
        { id: "1", name: "Core", unavailableReason: null },
        { id: "2", name: "Empty", unavailableReason: "No holdings yet" },
      ],
      watchlists: [
        { id: "7", name: "MAG7", unavailableReason: "No symbols yet" },
        { id: "8", name: "ETFs", unavailableReason: null },
      ],
      latestReportUnavailableReason: null,
    });
  });
});
