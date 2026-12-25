import { describe, expect, it } from "vitest";
import {
  collectSessionMarketFacts,
  enrichStockQuoteDetails,
} from "../../../gui/web/src/features/chat/session-market-facts.js";

describe("session market facts", () => {
  it("fills missing quote valuation fields from later comparison results", () => {
    const rows = [
      {
        type: "tool_run",
        steps: [
          {
            result: {
              toolName: "get_stock_quote",
              details: {
                symbol: "MU",
                price: 919.25,
                changePercent: -6.65,
                pe: null,
              },
            },
          },
          {
            result: {
              toolName: "compare_companies",
              details: {
                companies: [
                  {
                    symbol: "MU",
                    name: "Micron Technology, Inc.",
                    marketCap: 103_000_000_000,
                    pe: 22.28,
                    forwardPe: 6.36,
                  },
                ],
              },
            },
          },
        ],
      },
    ];

    const facts = collectSessionMarketFacts(rows);
    expect(facts.MU.pe).toBe(22.28);

    const enriched = enrichStockQuoteDetails(
      { symbol: "MU", price: 919.25, changePercent: -6.65, pe: null, marketCap: 0 },
      facts,
    );
    expect(enriched.pe).toBe(22.28);
    expect(enriched.marketCap).toBe(103_000_000_000);
  });

  it("keeps the quote's currency with its prices", () => {
    const facts = collectSessionMarketFacts([
      {
        type: "tool_result",
        message: {
          toolName: "get_stock_quote",
          details: { symbol: "VOD.L", price: 1.0995, currency: "GBP" },
        },
      },
    ]);

    expect(facts["VOD.L"].currency).toBe("GBP");
  });

  it("prefers the latest non-empty fact for repeated symbols", () => {
    const facts = collectSessionMarketFacts([
      {
        type: "tool_result",
        message: {
          toolName: "get_stock_quote",
          details: { symbol: "SNDK", price: 1500, pe: null },
        },
      },
      {
        type: "tool_result",
        message: {
          toolName: "get_stock_quote",
          details: { symbol: "SNDK", price: 1575.12, pe: null },
        },
      },
      {
        type: "tool_result",
        message: {
          toolName: "compare_companies",
          details: {
            companies: [{ symbol: "SNDK", pe: 53.74 }],
          },
        },
      },
    ]);

    expect(facts.SNDK.price).toBe(1575.12);
    expect(facts.SNDK.pe).toBe(53.74);
  });
});
