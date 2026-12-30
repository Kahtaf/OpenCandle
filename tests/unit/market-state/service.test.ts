import { join } from "node:path";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import { AAPL, TSLA, VTI } from "../../support/market-state.js";
import { tempDir } from "../../support/temp-dir.js";

describe("MarketStateService", () => {
  let db: Database.Database;
  let service: MarketStateService;

  beforeEach(() => {
    db = initDatabase(":memory:");
    service = new MarketStateService(db);
  });

  afterEach(() => {
    db.close();
  });

  it("rescales the saved cost when only the currency is corrected to a minor unit", () => {
    const lot = service.addPortfolioLot({
      instrument: { symbol: "UK.L", provider: "yahoo", assetType: "stock", currency: "GBp" },
      quantity: 2,
      avgCost: 250,
      currency: "USD",
    });
    // 250 pence is 2.50 pounds.
    expect(service.updatePortfolioLot(lot.id, { currency: "GBp" })).toMatchObject({
      avgCost: 2.5,
      currency: "GBP",
    });
    expect(service.updatePortfolioLot(lot.id, { currency: "EUR" })).toMatchObject({
      avgCost: 2.5,
      currency: "EUR",
    });
  });

  it("names the portfolio, not a watchlist, when a portfolio name is blank", () => {
    service.createPortfolio("Main");
    expect(() => service.createPortfolio("   ")).toThrow("portfolio name is required.");
    expect(() => service.getPortfolioByName("  ")).toThrow("portfolio name is required.");
    expect(() => service.renamePortfolio("Main", "  ")).toThrow("portfolio name is required.");
    expect(() => service.createWatchlist("  ")).toThrow("watchlist name is required.");
  });

  it("canonicalizes new explicit pence costs without rewriting existing pounds", () => {
    const instrument = {
      symbol: "UK.L",
      provider: "yahoo",
      assetType: "stock" as const,
      currency: "GBp",
    };
    const pence = service.addPortfolioLot({
      instrument,
      quantity: 2,
      avgCost: 150,
      currency: "GBp",
    });
    const pounds = service.addPortfolioLot({
      instrument,
      quantity: 2,
      avgCost: 150,
      currency: "GBP",
    });
    expect(pence).toMatchObject({ avgCost: 1.5, currency: "GBP" });
    expect(pounds).toMatchObject({ avgCost: 150, currency: "GBP" });
    expect(service.updatePortfolioLot(pence.id, { avgCost: 250, currency: "GBX" })).toMatchObject({
      avgCost: 2.5,
      currency: "GBP",
    });
    expect(service.updatePortfolioLot(pence.id, { quantity: 3 })).toMatchObject({
      avgCost: 2.5,
      currency: "GBP",
    });
    expect(service.updatePortfolioLot(pence.id, { currency: "GBX" })).toMatchObject({
      avgCost: 2.5,
      currency: "GBP",
    });
    expect(service.listPortfolioLots().find((lot) => lot.id === pounds.id)).toMatchObject({
      avgCost: 150,
      currency: "GBP",
    });
  });

  it("validates reporting currency and rejects conflicting repeated creation", () => {
    expect(service.createPortfolio("Europe", " eur ").baseCurrency).toBe("EUR");
    expect(service.createPortfolio("Europe").baseCurrency).toBe("EUR");
    expect(() => service.createPortfolio("Europe", "USD")).toThrow(/already.*EUR/);
    for (const code of ["", "EU", "ZZZ", "US D"]) {
      expect(() => service.createPortfolio("Invalid", code)).toThrow(/currency/i);
    }
    const original = service.getDefaultPortfolio();
    expect(service.setPortfolioBaseCurrency(original.name, "eur").baseCurrency).toBe("EUR");
    expect(new MarketStateService(db).getDefaultPortfolio().baseCurrency).toBe("EUR");
    expect(() => service.setPortfolioBaseCurrency("Missing", "EUR")).toThrow(/not found/);
  });

  it("honors currency during implicit creation and preserves saved/default currencies", () => {
    expect(service.getOrCreatePortfolio("Implicit", "eur").baseCurrency).toBe("EUR");
    expect(service.getOrCreatePortfolio("Implicit").baseCurrency).toBe("EUR");
    expect(() => service.getOrCreatePortfolio("Implicit", "GBP")).toThrow(/already uses EUR/);
    const original = service.getOrCreatePortfolio();
    expect(original.baseCurrency).toBe("USD");
    expect(() => service.getOrCreatePortfolio(undefined, "EUR")).toThrow(/already uses USD/);
  });

  it("returns the persisted reporting-currency edit timestamp", () => {
    const portfolio = service.getDefaultPortfolio();
    db.prepare("UPDATE portfolios SET updated_at = ? WHERE id = ?").run(
      "2000-01-01T00:00:00.000Z",
      portfolio.id,
    );
    const edited = service.setPortfolioBaseCurrency(portfolio.name, "EUR");
    expect(edited.updatedAt).toBe(service.getPortfolioByName(portfolio.name)?.updatedAt);
  });

  it("keeps lazy default rows singular across multiple sqlite connections", () => {
    const base = tempDir("opencandle-market-state-defaults-");
    const dbPath = join(base, "state.db");
    const firstDb = initDatabase(dbPath);
    const secondDb = initDatabase(dbPath);

    try {
      const firstService = new MarketStateService(firstDb);
      const secondService = new MarketStateService(secondDb);

      const firstWatchlist = firstService.getDefaultWatchlist();
      const secondWatchlist = secondService.getDefaultWatchlist();
      const firstPortfolio = firstService.getDefaultPortfolio();
      const secondPortfolio = secondService.getDefaultPortfolio();

      expect(secondWatchlist.id).toBe(firstWatchlist.id);
      expect(secondPortfolio.id).toBe(firstPortfolio.id);

      const watchlistCount = firstDb.prepare("SELECT COUNT(*) AS n FROM watchlists").get() as {
        n: number;
      };
      const portfolioCount = firstDb.prepare("SELECT COUNT(*) AS n FROM portfolios").get() as {
        n: number;
      };
      expect(watchlistCount.n).toBe(1);
      expect(portfolioCount.n).toBe(1);
    } finally {
      firstDb.close();
      secondDb.close();
    }
  });

  it("adds or updates one watchlist row per instrument", () => {
    const first = service.addWatchlistItem({
      instrument: {
        symbol: "aapl",
        assetType: "equity",
        name: "Apple Inc.",
        exchange: "NMS",
        currency: "USD",
        provider: "yahoo",
      },
    });

    const second = service.addWatchlistItem({
      instrument: AAPL,
    });

    expect(second.id).toBe(first.id);
    expect(second.symbol).toBe("AAPL");

    const itemCount = db.prepare("SELECT COUNT(*) AS n FROM watchlist_items").get() as {
      n: number;
    };
    expect(itemCount.n).toBe(1);
  });

  it("stores symbols in separate named watchlists", () => {
    const mag7 = service.createWatchlist("MAG7");
    const etfs = service.createWatchlist("ETFs");

    const aapl = service.addWatchlistItem({
      instrument: AAPL,
      watchlistId: mag7.id,
    });
    service.addWatchlistItem({
      instrument: {
        symbol: "VOO",
        assetType: "etf",
        name: "Vanguard S&P 500 ETF",
        exchange: "PCX",
        currency: "USD",
        provider: "yahoo",
      },
      watchlistId: etfs.id,
    });

    expect(service.listWatchlists().map((watchlist) => watchlist.name)).toEqual([
      "Default",
      "ETFs",
      "MAG7",
    ]);
    expect(service.listWatchlistItems(mag7.id).map((item) => item.symbol)).toEqual(["AAPL"]);
    expect(service.listWatchlistItems(etfs.id).map((item) => item.symbol)).toEqual(["VOO"]);

    expect(service.removeWatchlistItem(aapl.id, mag7.id)).toBe(true);

    expect(service.listWatchlistItems(mag7.id)).toEqual([]);
    expect(service.listWatchlistItems(etfs.id).map((item) => item.symbol)).toEqual(["VOO"]);
  });

  it("removes a watchlist item by stable row identity", () => {
    const watchlist = service.getDefaultWatchlist();
    const item = service.addWatchlistItem({
      watchlistId: watchlist.id,
      instrument: {
        symbol: "AAPL",
        assetType: "equity",
        provider: "test",
      },
    });

    expect(service.removeWatchlistItem(item.id, watchlist.id)).toBe(true);
    expect(service.removeWatchlistItem(item.id, watchlist.id)).toBe(false);
  });

  it("renames a watchlist without moving its symbols", () => {
    const growth = service.createWatchlist("Growth");
    service.addWatchlistItem({
      instrument: {
        symbol: "NVDA",
        assetType: "equity",
        name: "NVIDIA Corporation",
        exchange: "NMS",
        currency: "USD",
        provider: "yahoo",
      },
      watchlistId: growth.id,
    });

    const renamed = service.renameWatchlist("Growth", "AI");

    expect(renamed).toMatchObject({ id: growth.id, name: "AI", isDefault: false });
    expect(service.getWatchlistByName("Growth")).toBeNull();
    expect(service.listWatchlistItems(renamed.id).map((item) => item.symbol)).toEqual(["NVDA"]);
    expect(service.listWatchlists().map((watchlist) => watchlist.name)).toEqual(["Default", "AI"]);
  });

  it("deletes a watchlist, promotes another list, and keeps its other symbols intact", () => {
    service.createWatchlist("Growth");
    const etfs = service.createWatchlist("ETFs");

    const selected = service.deleteWatchlist("Default");

    expect(selected).toMatchObject({ id: etfs.id, name: "ETFs", isDefault: true });
    expect(service.getWatchlistByName("Default")).toBeNull();
    expect(service.listWatchlists().map((watchlist) => watchlist.name)).toEqual(["ETFs", "Growth"]);
  });

  it("does not delete the final remaining watchlist", () => {
    expect(() => service.deleteWatchlist("Default")).toThrow(
      "cannot delete the last remaining watchlist.",
    );
  });

  it("stores lots in separate named portfolios and renames a portfolio without moving lots", () => {
    const retirement = service.createPortfolio("Retirement");
    const trading = service.createPortfolio("Trading");

    service.addPortfolioLot({
      portfolioId: retirement.id,
      instrument: VTI,
      quantity: 2,
      avgCost: 250,
      currency: "USD",
    });
    service.addPortfolioLot({
      portfolioId: trading.id,
      instrument: TSLA,
      quantity: 1,
      avgCost: 200,
      currency: "USD",
    });

    const renamed = service.renamePortfolio("Trading", "Speculative");

    expect(service.listPortfolios().map((portfolio) => portfolio.name)).toEqual([
      "Default",
      "Retirement",
      "Speculative",
    ]);
    expect(renamed).toMatchObject({ id: trading.id, name: "Speculative", baseCurrency: "USD" });
    expect(service.getPortfolioByName("Trading")).toBeNull();
    expect(service.listPortfolioLots(retirement.id).map((lot) => lot.symbol)).toEqual(["VTI"]);
    expect(service.listPortfolioLots(renamed.id).map((lot) => lot.symbol)).toEqual(["TSLA"]);
  });

  it("rejects non-positive or non-finite portfolio lot quantities and costs", () => {
    const instrument = VTI;

    expect(() =>
      service.addPortfolioLot({
        instrument,
        quantity: 0,
        avgCost: 250,
        currency: "USD",
      }),
    ).toThrow("Portfolio lot quantity must be a positive finite number.");
    expect(() =>
      service.addPortfolioLot({
        instrument,
        quantity: 1,
        avgCost: -1,
        currency: "USD",
      }),
    ).toThrow("Portfolio lot average cost must be a positive finite number.");
    expect(() =>
      service.addPortfolioLot({
        instrument,
        quantity: Number.NaN,
        avgCost: 250,
        currency: "USD",
      }),
    ).toThrow("Portfolio lot quantity must be a positive finite number.");

    const lot = service.addPortfolioLot({
      instrument,
      quantity: 1,
      avgCost: 250,
      currency: "USD",
    });
    expect(() => service.updatePortfolioLot(lot.id, { avgCost: 0 })).toThrow(
      "Portfolio lot average cost must be a positive finite number.",
    );
    expect(service.updatePortfolioLot(lot.id, { notes: "kept" })?.notes).toBe("kept");
  });

  it("leaves the unused alias and import-source data of an existing database alone", () => {
    const path = join(tempDir("market-state-import-data-"), "state.db");
    const old = initDatabase(path);
    const oldService = new MarketStateService(old);
    const item = oldService.addWatchlistItem({ instrument: AAPL });
    const lot = oldService.addPortfolioLot({
      instrument: AAPL,
      quantity: 4,
      avgCost: 100,
      currency: "USD",
    });
    old.exec(`
      UPDATE watchlist_items SET source = 'tradingview', source_row_id = 'tv-1',
        source_metadata_json = '{"row":1}';
      UPDATE portfolio_lots SET source = 'broker', source_account_ref = 'acct', source_lot_id = 'lot-9',
        source_row_id = 'row-9', source_metadata_json = '{"row":9}';
      INSERT INTO instrument_aliases (instrument_id, source, source_symbol, created_at, updated_at)
        VALUES (${item.instrumentId}, 'tradingview', 'NASDAQ:AAPL', '2026-01-01', '2026-01-01');
    `);
    old.close();

    const reopened = initDatabase(path);
    try {
      const reopenedService = new MarketStateService(reopened);
      expect(reopenedService.addWatchlistItem({ instrument: AAPL }).id).toBe(item.id);
      reopenedService.updatePortfolioLot(lot.id, { quantity: 5 });
      reopenedService.addPortfolioLot({
        instrument: TSLA,
        quantity: 1,
        avgCost: 200,
        currency: "USD",
      });

      expect(reopenedService.listWatchlistItems().map((row) => row.symbol)).toEqual(["AAPL"]);
      expect(reopenedService.listPortfolioLots().map((row) => [row.symbol, row.quantity])).toEqual([
        ["AAPL", 5],
        ["TSLA", 1],
      ]);
      expect(
        reopened
          .prepare("SELECT source, source_row_id, source_metadata_json FROM watchlist_items")
          .all(),
      ).toEqual([
        { source: "tradingview", source_row_id: "tv-1", source_metadata_json: '{"row":1}' },
      ]);
      expect(
        reopened
          .prepare(
            `SELECT source, source_account_ref, source_lot_id, source_row_id, source_metadata_json
             FROM portfolio_lots WHERE id = ?`,
          )
          .get(lot.id),
      ).toEqual({
        source: "broker",
        source_account_ref: "acct",
        source_lot_id: "lot-9",
        source_row_id: "row-9",
        source_metadata_json: '{"row":9}',
      });
      expect(
        reopened.prepare("SELECT instrument_id, source_symbol FROM instrument_aliases").all(),
      ).toEqual([{ instrument_id: item.instrumentId, source_symbol: "NASDAQ:AAPL" }]);

      expect(reopenedService.removePortfolioLot(lot.id)?.id).toBe(lot.id);
      expect(reopenedService.removeWatchlistItem(item.id)).toBe(true);
    } finally {
      reopened.close();
    }
  });
});
