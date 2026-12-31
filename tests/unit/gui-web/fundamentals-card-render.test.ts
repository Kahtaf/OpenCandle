import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CompanyOverviewCard,
  EarningsCard,
  FinancialsCard,
} from "../../../gui/web/src/features/renderers/cards/fundamentals.jsx";

const usdStatement = {
  fiscalDate: "2025-09-27",
  revenue: 416_161_000_000,
  grossProfit: 195_201_000_000,
  operatingIncome: 133_050_000_000,
  netIncome: 112_010_000_000,
  eps: 7.49,
  totalAssets: 359_241_000_000,
  totalLiabilities: 285_508_000_000,
  totalEquity: 73_733_000_000,
  operatingCashFlow: 111_482_000_000,
  freeCashFlow: 98_767_000_000,
  totalDebt: 112_377_000_000,
  currency: "USD",
};

function render(Card: React.ComponentType<any>, toolName: string, details: unknown): string {
  return renderToStaticMarkup(
    React.createElement(Card, { message: { toolName, details }, text: "" }),
  );
}

describe("FinancialsCard currency", () => {
  it("keeps US statements in dollars", () => {
    const html = render(FinancialsCard, "get_financials", [usdStatement]);

    expect(html).toContain("$416.16B");
    expect(html).toContain("$7.49");
    expect(html).toContain("$112.38B");
    expect(html).not.toMatch(/currency/i);
  });

  it("shows a missing figure as a dash, with no growth or tone computed from it", () => {
    const html = render(FinancialsCard, "get_financials", [
      { ...usdStatement, revenue: null, netIncome: null, freeCashFlow: null, currency: "USD" },
      { ...usdStatement, fiscalDate: "2024-09-28", eps: null },
    ]);

    expect(html).not.toContain("100.00%");
    expect(html).not.toContain("Year over year");
    expect(html).not.toContain("text-success");
    expect(html.match(/—/g)).toHaveLength(3);
  });

  it("shows a dash and no yearly EPS change when the statement carries no EPS", () => {
    const html = render(FinancialsCard, "get_financials", [
      { ...usdStatement, revenue: 110, eps: null },
      { ...usdStatement, revenue: 100, fiscalDate: "2024-09-28", eps: null },
    ]);

    expect(html).toContain("Year over year");
    expect(html).toContain("10.00%");
    expect(html.match(/>EPS</g)).toHaveLength(1);
    expect(html.match(/—/g)).toHaveLength(1);
  });

  it("shows an unreported earnings surprise without a gain arrow", () => {
    const quarter = { reportedEPS: 1.2, estimatedEPS: null, surprise: null, surprisePercent: null };
    const html = render(EarningsCard, "get_earnings", {
      symbol: "TINY",
      currency: "USD",
      quarterly: [
        { ...quarter, date: "2025-09-30" },
        { ...quarter, date: "2025-06-30" },
      ],
    });

    expect(html).not.toContain("↑");
    expect(html).not.toContain("text-success");
  });

  it("labels EPS in its own stated currency, not the statement's", () => {
    // As stored by older versions: yen statements, EPS from a currency-less earnings feed.
    const html = render(FinancialsCard, "get_financials", [
      {
        ...usdStatement,
        revenue: 48_036_704_000_000,
        eps: 26.65,
        currency: "JPY",
        epsCurrency: "USD",
      },
    ]);
    expect(html).toContain("JPY 48.04T");
    expect(html).toContain("$26.65");
    expect(html).not.toContain("JPY 26.65");

    const bare = render(FinancialsCard, "get_financials", [
      { ...usdStatement, eps: 26.65, currency: "JPY", epsCurrency: null },
    ]);
    expect(bare).toContain(">26.65<");
    expect(bare).not.toContain("JPY 26.65");
  });

  it("labels yen statements in yen", () => {
    const html = render(FinancialsCard, "get_financials", [
      { ...usdStatement, revenue: 48_036_704_000_000, eps: 365.94, currency: "JPY" },
    ]);

    expect(html).toContain("JPY 48.04T");
    expect(html).toContain("JPY 365.94");
    expect(html).not.toContain("$");

    const whole = render(FinancialsCard, "get_financials", [
      { ...usdStatement, eps: 245, currency: "JPY" },
    ]);
    expect(whole).toContain("JPY 245<");
    expect(whole).not.toContain("JPY 245.00");
  });

  it("shows bare figures and says the currency is unknown when the statement states none", () => {
    const html = render(FinancialsCard, "get_financials", [{ ...usdStatement, currency: null }]);

    expect(html).toContain("416.16B");
    expect(html).toContain("Reporting currency not stated");
    expect(html).not.toContain("$");
  });
});

describe("FinancialsCard year over year", () => {
  const yearOverYear = (latestEps: number, priorEps: number) => {
    const html = render(FinancialsCard, "get_financials", [
      { ...usdStatement, eps: latestEps },
      { ...usdStatement, eps: priorEps, fiscalDate: "2024-09-28" },
    ]);
    return html.slice(html.indexOf(">EPS<", html.indexOf("Year over year")));
  };

  it("shows a swing from a loss to a profit as a rise, without a meaningless percent", () => {
    const eps = yearOverYear(0.5, -1);
    expect(eps).toContain("↑");
    expect(eps).toContain("text-success");
    expect(eps).toContain("$1.50");
    expect(eps).not.toContain("%");
  });

  it("shows a deepening loss as a decline", () => {
    const eps = yearOverYear(-2, -1);
    expect(eps).toContain("↓");
    expect(eps).toContain("$1.00");
    expect(eps).not.toContain("%");
  });

  it("keeps the percent when the prior year was a profit", () => {
    expect(yearOverYear(1.5, 1)).toContain("50.00%");
  });

  it("shows no change when the latest figures are zero, the provider's mark for missing", () => {
    for (const priorEps of [-1, 1]) {
      const html = render(FinancialsCard, "get_financials", [
        { ...usdStatement, revenue: 0, eps: 0 },
        { ...usdStatement, eps: priorEps, fiscalDate: "2024-09-28" },
      ]);
      expect(html).not.toContain("Year over year");
    }
  });
});

describe("EarningsCard currency", () => {
  const quarterly = [
    {
      date: "2025-09-30",
      reportedEPS: 4.97,
      estimatedEPS: 4.62,
      surprise: 0.35,
      surprisePercent: 7.58,
    },
    {
      date: "2025-06-30",
      reportedEPS: 4.13,
      estimatedEPS: 4.41,
      surprise: -0.28,
      surprisePercent: -6.35,
    },
  ];

  it("keeps a US listing's EPS in dollars", () => {
    const html = render(EarningsCard, "get_earnings", {
      symbol: "AAPL",
      currency: "USD",
      quarterly,
    });

    expect(html).toContain("$4.97");
    expect(html).toContain("$4.62");
    expect(html).toContain("EPS $4.13");
    expect(html).toContain("Latest fiscal quarter end");
    expect(html).toContain("may exclude one-off items");
    expect(html).not.toContain("EPS currency not stated");
  });

  it("shows EPS without a currency when the earnings data states none", () => {
    const html = render(EarningsCard, "get_earnings", {
      symbol: "7203.T",
      currency: null,
      quarterly,
    });

    expect(html).toContain("4.97");
    expect(html).toContain("4.62");
    expect(html).toContain("EPS currency not stated");
    expect(html).not.toContain("$");
  });
});

describe("CompanyOverviewCard currency", () => {
  const overview = {
    symbol: "RY.TRT",
    name: "Royal Bank of Canada",
    exchange: "TSX",
    marketCap: 250_000_000_000,
    pe: 15,
    eps: 12.1,
    week52Low: 128.5,
    week52High: 180.25,
    avgVolume: 4_000_000,
  };

  it("labels market cap and the 52-week range in the overview's currency", () => {
    const html = render(CompanyOverviewCard, "get_company_overview", {
      ...overview,
      currency: "CAD",
    });

    expect(html).toContain("CAD 250.00B");
    expect(html).toContain("CAD 128.50");
    expect(html).toContain("CAD 180.25");
    expect(html).not.toContain("$");
  });

  it("shows withheld figures as dashes with the reason", () => {
    const html = render(CompanyOverviewCard, "get_company_overview", {
      ...overview,
      marketCap: null,
      pe: null,
      eps: null,
      withheldNote: "Withheld: P/E and EPS, because this looks like a depositary receipt.",
    });

    expect(html).toContain("because this looks like a depositary receipt");
    expect(html).not.toContain("NaN");
  });

  it("names the source of the figures", () => {
    const html = render(CompanyOverviewCard, "get_company_overview", {
      ...overview,
      dataSource: "Yahoo Finance",
    });

    expect(html).toContain("Source: Yahoo Finance");
  });

  it("keeps US overviews in dollars", () => {
    const html = render(CompanyOverviewCard, "get_company_overview", {
      ...overview,
      currency: "USD",
    });

    expect(html).toContain("$250.00B");
    expect(html).toContain("$128.50");
  });

  it("shows bare values when the overview states no currency", () => {
    const html = render(CompanyOverviewCard, "get_company_overview", {
      ...overview,
      currency: null,
    });

    expect(html).toContain("250.00B");
    expect(html).toContain("128.50");
    expect(html).not.toContain("$");
  });
});
