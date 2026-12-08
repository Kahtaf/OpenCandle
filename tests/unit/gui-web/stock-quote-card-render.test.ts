import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
});
