import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DcfCard } from "../../../gui/web/src/features/renderers/cards/fundamentals.jsx";

function renderDcf(details: Record<string, unknown>): string {
  return renderToStaticMarkup(React.createElement(DcfCard, { message: { details }, text: "" }));
}

it("shows no upside when the statements and quote use different currencies", () => {
  const html = renderDcf({
    intrinsicValue: 3.2,
    currency: "EUR",
    currentPrice: 1.09,
    priceCurrency: "GBP",
    upside: null,
    marginOfSafety: null,
  });

  expect(html).toContain("EUR 3.20");
  expect(html).toContain("GBP 1.09");
  expect(html).not.toContain("$");
  expect(html).not.toContain("%");
});

it("shows the converted fair value next to an upside computed across currencies", () => {
  const html = renderDcf({
    intrinsicValue: 3.2,
    currency: "EUR",
    intrinsicValueInPriceCurrency: 2,
    currentPrice: 1,
    priceCurrency: "GBP",
    fx: { source: "EUR", target: "GBP", rate: 0.625 },
    upside: 1,
    marginOfSafety: 0.5,
  });

  expect(html).toContain("EUR 3.20");
  expect(html).toContain("≈ GBP 2.00");
  expect(html).toContain("100.00%");
});

it("shows the tool's upside as a percent in the shared currency", () => {
  const html = renderDcf({
    intrinsicValue: 2.16,
    currency: "GBP",
    currentPrice: 1.08,
    priceCurrency: "GBP",
    upside: 1,
    marginOfSafety: 0.5,
  });

  expect(html).toContain("GBP 2.16");
  expect(html).toContain("GBP 1.08");
  expect(html).toContain("100.00%");
  expect(html).not.toContain("$");
});

it("names the assumptions and shows rates as percents", () => {
  const html = renderDcf({
    intrinsicValue: 2.16,
    currency: "GBP",
    currentPrice: 1.08,
    priceCurrency: "GBP",
    upside: 1,
    assumptions: { growthRate: 0.08, discountRate: 0.105, terminalGrowth: 0.025, years: 5 },
  });

  expect(html).toContain("Growth rate");
  expect(html).toContain("8.0%");
  expect(html).toContain("10.5%");
  expect(html).not.toMatch(/growthRate|discountRate|terminalGrowth/);
});

it("shows where faded growth starts and ends", () => {
  const html = renderDcf({
    intrinsicValue: 2,
    currentPrice: 1,
    assumptions: { growthRate: 0.15, finalGrowthRate: 0.03 },
  });

  expect(html).toMatch(/Growth rate, first year.*15\.0%.*Growth rate, last year.*3\.0%/);
});

it("shows how the growth rate was derived", () => {
  const html = renderDcf({
    intrinsicValue: 2,
    currentPrice: 1,
    assumptions: { growthRate: 0.1 },
    growthBasis: { source: "default", note: "default, not measured" },
  });

  expect(html).toContain("Growth rate basis: default, not measured");
});
