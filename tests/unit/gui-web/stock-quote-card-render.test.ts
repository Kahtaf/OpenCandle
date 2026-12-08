import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StockQuoteCard } from "../../../gui/web/src/features/renderers/cards/market.jsx";

describe("StockQuoteCard", () => {
  it("fills missing valuation fields from session market facts", () => {
    const html = renderToStaticMarkup(
      React.createElement(StockQuoteCard, {
        message: {
          toolName: "get_stock_quote",
          details: {
            symbol: "MU",
            price: 919.25,
            change: -65.5,
            changePercent: -6.65,
            previousClose: 984.75,
            open: 922.84,
            high: 939.99,
            low: 891.66,
            volume: 40_400_000,
            marketCap: 0,
            pe: null,
            week52Low: 103.38,
            week52High: 1255,
            timestamp: 1_783_443_600_000,
          },
        },
        header: null,
        sessionMarketFacts: {
          MU: {
            symbol: "MU",
            pe: 22.28,
            marketCap: 103_000_000_000,
          },
        },
      }),
    );

    expect(html).toContain("22.28");
    expect(html).toContain("$103.00B");
    expect(html).not.toContain("<div>—</div>");
  });

  it("shows the provider observation time as of, and retrieval time separately", () => {
    const observedAt = "2026-11-16T21:00:01.000Z";
    const fetchedAt = "2026-11-17T09:49:50.000Z";
    const html = renderToStaticMarkup(
      React.createElement(StockQuoteCard, {
        message: {
          toolName: "get_stock_quote",
          details: {
            symbol: "AAPL",
            price: 230.5,
            change: 1.5,
            changePercent: 0.65,
            previousClose: 229,
            open: 229.5,
            high: 231,
            low: 228.8,
            volume: 50_000_000,
            marketCap: 3_400_000_000_000,
            pe: 35.1,
            week52Low: 164,
            week52High: 260,
            timestamp: Date.parse(fetchedAt),
            asOf: observedAt,
            freshness: {
              fetchedAt,
              providerDataAt: observedAt,
              cacheStatus: "live",
              marketSession: "closed",
              isStaleForSession: false,
            },
          },
        },
        header: null,
      }),
    );

    expect(html).toMatch(new RegExp(`As of<\\/div><div[^>]*><time dateTime="${observedAt}"`));
    expect(html).toMatch(new RegExp(`Retrieved <time dateTime="${fetchedAt}"`));
  });

  describe("with a date-only provider observation west of UTC", () => {
    let originalTz: string | undefined;
    beforeEach(() => {
      originalTz = process.env.TZ;
      process.env.TZ = "America/Los_Angeles";
    });
    afterEach(() => {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    function renderDateOnlyQuote(extra: Record<string, unknown>) {
      return renderToStaticMarkup(
        React.createElement(StockQuoteCard, {
          message: {
            toolName: "get_stock_quote",
            details: {
              symbol: "IBM",
              price: 250.1,
              change: 1.2,
              changePercent: 0.48,
              previousClose: 248.9,
              open: 249,
              high: 251,
              low: 248.5,
              volume: 3_000_000,
              marketCap: 0,
              pe: null,
              week52Low: 0,
              week52High: 0,
              timestamp: Date.parse("2026-12-08T15:30:00.000Z"),
              asOf: "2026-12-07",
              ...extra,
            },
          },
          header: null,
        }),
      );
    }

    function asOfTile(html: string): string {
      const match = html.match(/As of<\/div><div[^>]*>(.*?)<\/div>/);
      expect(match).not.toBeNull();
      return match?.[1] ?? "";
    }

    it("shows the Alpha Vantage trading date as a calendar date with no invented time", () => {
      const html = renderDateOnlyQuote({
        freshness: {
          fetchedAt: "2026-12-08T15:30:00.000Z",
          providerDataAt: "2026-12-07T00:00:00.000Z",
          providerDataDate: "2026-12-07",
          cacheStatus: "live",
          marketSession: "regular",
          isStaleForSession: false,
        },
      });

      const tile = asOfTile(html);
      expect(tile).toContain('dateTime="2026-12-07"');
      expect(tile).toContain("Dec 7, 2026");
      expect(tile).not.toMatch(/Dec 6|AM|PM/);
    });

    it("shows a legacy date-only asOf without freshness as the same calendar date", () => {
      const tile = asOfTile(renderDateOnlyQuote({}));
      expect(tile).toContain('dateTime="2026-12-07"');
      expect(tile).toContain("Dec 7, 2026");
      expect(tile).not.toMatch(/Dec 6|AM|PM/);
    });
  });
});
