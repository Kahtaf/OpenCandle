import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MarketStateService } from "../../../src/market-state/service.js";
import {
  formatLatestReportSummary,
  formatPortfolioSummary,
  formatWatchlistSummary,
} from "../../../src/market-state/summaries.js";
import { initDatabase } from "../../../src/memory/sqlite.js";

describe("market-state summaries", () => {
  it("formats saved objects as data-only lines for prompt attachments", () => {
    const dir = mkdtempSync(join(tmpdir(), "opencandle-summaries-"));
    const db = initDatabase(join(dir, "state.db"));
    const service = new MarketStateService(db);
    const asts = {
      symbol: "ASTS",
      assetType: "equity",
      name: "AST SpaceMobile, Inc.",
      exchange: "NMS",
      currency: "USD",
      provider: "yahoo",
    };
    service.addPortfolioLot({
      instrument: asts,
      quantity: 40,
      avgCost: 28,
      currency: "USD",
    });
    service.addWatchlistItem({
      instrument: asts,
    });
    service.recordReportRun({
      status: "completed",
      completedAt: "2026-07-05T14:30:00.000Z",
      summary: {
        symbols: ["ASTS"],
        headline: "Launch cadence improved",
        text: "Daily Watchlist Report\nASTS quote line\nData gaps: none\nConclusion: launch cadence improved.",
      },
      errors: [],
    });

    const portfolio = formatPortfolioSummary(service.listPortfolioLots());
    const watchlist = formatWatchlistSummary(service.listWatchlistItems());
    const report = formatLatestReportSummary(service.listReportRuns()[0]);

    expect(portfolio).toEqual([
      "Portfolio lots:",
      "- ASTS: 40 @ $28.00, cost basis $1120.00 (AST SpaceMobile, Inc.)",
    ]);
    expect(watchlist).toEqual(["Watchlist:", "- ASTS (AST SpaceMobile, Inc.)"]);
    expect(report[0]).toContain("Latest report run: completed at 2026-07-05T14:30:00.000Z");
    expect(report[0]).toContain('"headline":"Launch cadence improved"');
    expect(report).toContain("Report text:");
    expect(report).toContain(
      "Daily Watchlist Report\nASTS quote line\nData gaps: none\nConclusion: launch cadence improved.",
    );
    expect([...portfolio, ...watchlist, ...report].join("\n")).not.toContain(
      "Use this saved user state",
    );

    const compactReport = formatLatestReportSummary(service.listReportRuns()[0], {
      includeSummary: false,
    });
    expect(compactReport).toEqual(["Latest report run: completed at 2026-07-05T14:30:00.000Z"]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists every saved lot and watchlist symbol", () => {
    const db = initDatabase(":memory:");
    const service = new MarketStateService(db);
    const symbols = Array.from({ length: 12 }, (_, index) => `SYM${index + 1}`);
    for (const symbol of symbols) {
      const instrument = { symbol, assetType: "equity", currency: "USD", provider: "yahoo" };
      service.addPortfolioLot({ instrument, quantity: 1, avgCost: 10, currency: "USD" });
      service.addWatchlistItem({ instrument });
    }

    const listed = (lines: string[]) =>
      lines.slice(1).map((line) => line.replace(/^- (\w+).*/, "$1"));
    expect(listed(formatPortfolioSummary(service.listPortfolioLots())).sort()).toEqual(
      [...symbols].sort(),
    );
    expect(listed(formatWatchlistSummary(service.listWatchlistItems())).sort()).toEqual(
      [...symbols].sort(),
    );
    db.close();
  });

  it("shows the saved cost of a sub-cent asset instead of zero", () => {
    const db = initDatabase(":memory:");
    const service = new MarketStateService(db);
    service.addPortfolioLot({
      instrument: { symbol: "SHIB-USD", assetType: "crypto", currency: "USD", provider: "yahoo" },
      quantity: 1_000_000,
      avgCost: 0.00001234,
      currency: "USD",
    });
    expect(formatPortfolioSummary(service.listPortfolioLots())[1]).toBe(
      "- SHIB-USD: 1000000 @ $0.00001234, cost basis $12.34",
    );
    db.close();
  });
});
