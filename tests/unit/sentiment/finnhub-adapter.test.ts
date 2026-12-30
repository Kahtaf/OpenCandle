import { describe, expect, it } from "vitest";
import {
  extractTickersFromQuery,
  FinnhubAdapter,
} from "../../../src/sentiment/adapters/finnhub.js";
import fixture from "../../fixtures/finnhub/company-news.json";

describe("FinnhubAdapter", () => {
  describe("mapToRecords", () => {
    const records = new FinnhubAdapter().mapToRecords(fixture.slice(0, 1), "AAPL");

    it("maps FinnhubArticle to SentinelRecord with source 'finnhub'", () => {
      expect(records).toHaveLength(1);
      const r = records[0];
      expect(r.source).toBe("finnhub");
      expect(r.sourceId).toBe(String(fixture[0].id));
      expect(r.title).toBe(fixture[0].headline);
      expect(r.text).toBe(fixture[0].summary);
      expect(r.author).toBe(fixture[0].source);
      expect(r.url).toBe(fixture[0].url);
    });

    it("converts UNIX datetime to ISO 8601 publishedAt", () => {
      expect(records[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      const parsed = new Date(records[0].publishedAt!);
      expect(parsed.getTime()).toBe(fixture[0].datetime * 1000);
    });

    it("sets engagement to zeros", () => {
      expect(records[0].engagement).toEqual({
        score: 0,
        replies: null,
        shares: null,
        views: null,
      });
    });

    it("includes metadata.category from article", () => {
      expect(records[0].metadata.category).toBe("company");
    });
  });

  describe("extractTickersFromQuery", () => {
    it("extracts bare ticker", () => {
      expect(extractTickersFromQuery("AAPL")).toEqual(["AAPL"]);
    });

    it("extracts cashtag", () => {
      expect(extractTickersFromQuery("$TSLA")).toEqual(["TSLA"]);
    });

    it("returns empty for non-ticker query", () => {
      expect(extractTickersFromQuery("tariff impact on tech sector")).toEqual([]);
    });

    it("extracts multiple tickers", () => {
      const result = extractTickersFromQuery("AAPL vs MSFT");
      expect(result).toContain("AAPL");
      expect(result).toContain("MSFT");
    });

    it("keeps an exchange suffix on a listing symbol", () => {
      expect(extractTickersFromQuery("sentiment on VOD.L today")).toEqual(["VOD.L"]);
      expect(extractTickersFromQuery("Is BRK-B bullish?")).toEqual(["BRK-B"]);
      expect(extractTickersFromQuery("VOD.L vs AAPL.")).toEqual(["VOD.L", "AAPL"]);
    });

    it("caps at 3 tickers", () => {
      const result = extractTickersFromQuery("AAPL MSFT GOOGL NVDA TSLA");
      expect(result.length).toBeLessThanOrEqual(3);
    });
  });
});
