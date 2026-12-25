import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CorrelationCard,
  PortfolioCard,
  RiskCard,
} from "../../../gui/web/src/features/renderers/cards/portfolio.jsx";

it.each(["EUR", "GBP", "USD"])("labels aggregate P&L in %s", (baseCurrency) => {
  const html = renderToStaticMarkup(
    React.createElement(PortfolioCard, {
      message: {
        details: {
          baseCurrency,
          totalValue: 25,
          totalCost: 20,
          totalPnl: 5,
          totalPnlPercent: 25,
          positions: [
            {
              lotId: 1,
              symbol: "SAP",
              shares: 1,
              avgCost: 20,
              currency: baseCurrency,
              marketValue: 25,
              pnlPercent: 25,
              allocationPercent: 100,
            },
          ],
        },
      },
      text: "",
      header: null,
    }),
  );
  expect(html).toContain(`${baseCurrency} 5.00`);
  expect(html).not.toContain("$5.00");
});

describe("CorrelationCard", () => {
  it("marks matrix symbols as row headers", () => {
    const html = renderToStaticMarkup(
      React.createElement(CorrelationCard, {
        header: React.createElement("h2", null, "Correlation"),
        text: "",
        message: {
          details: {
            symbols: ["AAPL", "NVDA"],
            matrix: {
              AAPL: { AAPL: 1, NVDA: 0.5 },
              NVDA: { AAPL: 0.5, NVDA: 1 },
            },
          },
        },
      }),
    );

    expect(html).toContain('<th scope="row"');
    expect(html).toContain('<th scope="col"');
  });
});

it("renders converted portfolio values separately from unavailable P&L", async () => {
  const { PortfolioCard } = await import(
    "../../../gui/web/src/features/renderers/cards/portfolio.jsx"
  );
  const html = renderToStaticMarkup(
    React.createElement(PortfolioCard, {
      message: {
        details: {
          baseCurrency: "EUR",
          totalValue: 25,
          totalPnl: null,
          totalCost: null,
          positions: [
            {
              lotId: 1,
              symbol: "SAP",
              shares: 2,
              avgCost: 8,
              currency: "USD",
              marketValue: 25,
              pnlPercent: null,
            },
          ],
        },
      },
      text: "",
      header: null,
    }),
  );
  expect(html).toContain("EUR 25");
  expect(html).toContain("P&amp;L unavailable");
  expect(html).not.toContain("$25");
});

describe("RiskCard loss figures", () => {
  // analyze_risk reports drawdown, VaR and volatility as positive magnitudes.
  const tile = (label: string, details: Record<string, unknown>) => {
    const html = renderToStaticMarkup(
      React.createElement(RiskCard, {
        header: null,
        text: "",
        message: {
          details: {
            symbol: "AAPL",
            annualizedReturn: 0.1,
            annualizedVolatility: 0.2,
            sharpeRatio: 0.3,
            maxDrawdown: 0.45,
            var95: 0.03,
            ...details,
          },
        },
      }),
    );
    return html.split(label)[1]?.split("</div></div>")[0] ?? "";
  };

  it("shows a severe drawdown as a loss, not a gain", () => {
    const severe = tile("Max drawdown", { maxDrawdown: 0.45 });
    expect(severe).toContain("45.00%");
    expect(severe).toContain("text-destructive");
    expect(severe).not.toContain("+");
    expect(tile("Max drawdown", { maxDrawdown: 0.15 })).toContain("text-foreground");
    expect(tile("Max drawdown", { maxDrawdown: 0.05 })).toContain("text-success");
  });

  it("prints value at risk and volatility without a gain sign", () => {
    expect(tile("VaR 95% (daily)", {})).toMatch(/>3\.00%/);
    expect(tile("Volatility (annl.)", {})).toMatch(/>20\.00%/);
  });
});

describe("risk history caveats", () => {
  const caveat = "Stale cache from 2026-12-01T00:00:00.000Z; live yahoo history was unavailable.";

  it("shows a stale history caveat on the risk card", () => {
    const html = renderToStaticMarkup(
      React.createElement(RiskCard, {
        header: null,
        text: "",
        message: {
          details: {
            symbol: "AAPL",
            annualizedReturn: 0.1,
            annualizedVolatility: 0.2,
            sharpeRatio: 0.3,
            maxDrawdown: 0.1,
            var95: 0.02,
            provider: "yahoo",
            caveats: [caveat],
          },
        },
      }),
    );
    expect(html).toContain("Stale cache from 2026-12-01");
  });

  it("shows a stale history caveat on the correlation card", () => {
    const html = renderToStaticMarkup(
      React.createElement(CorrelationCard, {
        header: null,
        text: "",
        message: {
          details: {
            matrix: {
              AAPL: { AAPL: 1, MSFT: 0.5 },
              MSFT: { AAPL: 0.5, MSFT: 1 },
            },
            warnings: [],
            caveats: [`MSFT: ${caveat}`],
          },
        },
      }),
    );
    expect(html).toContain("MSFT: Stale cache from 2026-12-01");
  });
});
