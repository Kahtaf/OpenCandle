import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TechnicalIndicatorsCard } from "../../../gui/web/src/features/renderers/cards/technical.jsx";

function render(details: unknown): string {
  return renderToStaticMarkup(
    React.createElement(TechnicalIndicatorsCard, {
      message: { toolName: "get_technical_indicators", details },
      header: null,
      text: "",
    }),
  );
}

const base = { symbol: "AAPL", prices: [100, 110, 120], sma20: [], sma50: [], bb: [] };

describe("TechnicalIndicatorsCard currency", () => {
  it("keeps a US price range in dollars", () => {
    expect(render({ ...base, currency: "USD" })).toContain("$100.00 – $120.00");
  });

  it("labels a yen price range in yen", () => {
    const html = render({ ...base, symbol: "7203.T", currency: "JPY" });
    expect(html).toContain("JPY 100.00 – JPY 120.00");
    expect(html).not.toContain("$");
  });

  it("prints a bare range when the history states no currency", () => {
    const html = render({ ...base, currency: null });
    expect(html).toContain("100.00 – 120.00");
    expect(html).not.toContain("$");
  });
});
