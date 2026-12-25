import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  FearGreedCard,
  MacroSeriesCard,
} from "../../../gui/web/src/features/renderers/cards/macro.jsx";

function render(Card: React.ComponentType<any>, details: unknown): string {
  return renderToStaticMarkup(
    React.createElement(Card, { message: { details }, header: null, text: "plain text" }),
  );
}

describe("MacroSeriesCard change", () => {
  const series = (values: string[]) =>
    render(MacroSeriesCard, {
      id: "T10Y2Y",
      title: "10-Year minus 2-Year",
      observations: values.map((value, index) => ({ date: `2026-07-0${index + 1}`, value })),
    });

  it("shows a rise in a negative series as a rise, without a percent of a negative base", () => {
    const html = series(["-0.50", "-0.20"]);
    expect(html).toContain("↑");
    expect(html).toContain("0.30");
    expect(html).not.toContain("↓");
    expect(html).not.toContain("%");
  });

  it("keeps the percent for a positive series", () => {
    const html = series(["4.00", "3.00"]);
    expect(html).toContain("↓");
    expect(html).toContain("25.00%");
  });
});

describe("FearGreedCard", () => {
  const observation = {
    value: 22,
    label: "Extreme Fear",
    previousClose: 25,
    weekAgo: null,
    monthAgo: null,
  };

  it("draws the gauge for a model-run result", () => {
    const html = render(FearGreedCard, observation);
    expect(html).toContain("Extreme Fear");
    expect(html).toContain("Sentiment scale");
  });

  it("draws the gauge for a result run from the UI", () => {
    const html = render(FearGreedCard, { source: "ui", args: {}, value: observation });
    expect(html).toContain("Extreme Fear");
    expect(html).toContain("Sentiment scale");
  });
});
