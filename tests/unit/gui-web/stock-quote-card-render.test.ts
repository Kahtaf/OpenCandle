import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StockQuoteCard } from "../../../gui/web/src/features/renderers/cards/market.jsx";

describe("StockQuoteCard", () => {
  it("shows the P/E and market cap the quote carries", () => {
    const html = renderToStaticMarkup(
      React.createElement(StockQuoteCard, {
        message: {
          toolName: "get_stock_quote",
          details: {
            symbol: "MU",
            currency: "USD",
            price: 919.25,
            change: -65.5,
            changePercent: -6.65,
            previousClose: 984.75,
            open: 922.84,
            high: 939.99,
            low: 891.66,
            volume: 40_400_000,
            marketCap: 103_000_000_000,
            pe: 22.28,
            week52Low: 103.38,
            week52High: 1255,
            timestamp: 1_783_443_600_000,
          },
        },
      }),
    );

    expect(html).toContain("22.28");
    expect(html).toContain("$103.00B");
    expect(html).not.toContain("<div>—</div>");
  });

  it("gives a long price two columns, where a four-column tile would cut its digits off", () => {
    const shib = { price: 0.00000321, open: 0.000003211, high: 0.000003215, low: 0.000003197 };
    expect(renderQuote({ symbol: "SHIB-USD", ...shib })).not.toContain("sm:grid-cols-4");
    expect(renderQuote({})).toContain("sm:grid-cols-4");
  });

  function renderQuote(extra: Record<string, unknown>) {
    return renderToStaticMarkup(
      React.createElement(StockQuoteCard, {
        message: {
          toolName: "get_stock_quote",
          details: {
            symbol: "VOD.L",
            price: 1.08,
            change: -0.0045,
            changePercent: -0.41,
            previousClose: 1.0845,
            open: 1.085,
            high: 1.09,
            low: 1.0745,
            volume: 4_579_167,
            marketCap: 25_024_329_728,
            pe: null,
            week52Low: 0.9326,
            week52High: 1.32072,
            timestamp: 1_796_736_176_000,
            ...extra,
          },
        },
      }),
    );
  }

  it("labels a pound-quoted London listing in GBP, never dollars", () => {
    const html = renderQuote({ currency: "GBP" });

    expect(html).not.toContain("$");
    expect(html).toContain("GBP 1.08");
    expect(html).toContain("GBP 25.02B");
    expect(html).toContain("GBP 0.93");
  });

  it("shows a sub-penny move instead of rounding it to zero", () => {
    const html = renderQuote({ currency: "GBP" });

    expect(html).toContain("GBP 0.0045 · 0.41%");
    expect(html).not.toContain("GBP 0.00 ");
  });

  it("keeps two decimals for a move of a cent or more", () => {
    const html = renderQuote({ currency: "GBP", change: -0.35, changePercent: -24.5 });

    expect(html).toContain("GBP 0.35 · 24.50%");
  });

  it("shows no currency symbol when the quote does not report one", () => {
    const html = renderQuote({ currency: null });

    expect(html).not.toContain("$");
    expect(html).toContain("1.08");
    expect(html).toContain("25.02B");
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
