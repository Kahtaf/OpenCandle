import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PriceComparisonCard } from "../../../gui/web/src/features/renderers/cards/price-comparison.jsx";
import { formatRawClose } from "../../../gui/web/src/features/renderers/cards/price-comparison-format.js";
import { ToolResultCard } from "../../../gui/web/src/features/renderers/ToolResultCard.jsx";
import { SERIES_COLORS } from "../../../gui/web/src/lib/series-colors.js";

const dates = ["2026-07-14", "2026-07-15"];
const makeSeries = (symbol: string, closes: [number, number], indexed: [number, number]) => ({
  symbol,
  bars: dates.map((date, index) => ({
    date,
    open: closes[index] - 1,
    high: closes[index] + 2,
    low: closes[index] - 2,
    close: closes[index],
    volume: 10_000 + index * 1_000,
  })),
  indexed,
});

const details = {
  range: "1y",
  interval: "1d",
  baseDate: "2026-07-14",
  series: [
    makeSeries("AAPL", [190, 200], [100, 105.3]),
    makeSeries("MSFT", [420, 410], [100, 97.6]),
  ],
  unavailableSymbols: [] as string[],
  freshness: {
    fetchedAt: "2026-07-16T12:00:00.000Z",
    providerDataDate: "2026-07-15",
    cacheStatus: "live",
    marketSession: "after_close",
    isStaleForSession: false,
  },
};

async function renderComparison(
  value: typeof details | { source: string; value: typeof details } = details,
) {
  const element = React.createElement(PriceComparisonCard, {
    message: { toolName: "get_price_comparison", details: value },
    header: React.createElement("div", null, "Price comparison"),
    text: "comparison output",
  });
  renderToStaticMarkup(element);
  await import("../../../gui/web/src/components/market-chart.jsx");
  await Promise.resolve();
  return renderToStaticMarkup(element);
}

describe("PriceComparisonCard", () => {
  it("renders indexed series with a symbol legend and indexing-basis subtitle", async () => {
    const html = await renderComparison();

    expect(html).toContain('data-slot="market-chart"');
    expect(html).toContain('data-slot="market-chart-legend"');
    expect(html).toContain("AAPL");
    expect(html).toContain("MSFT");
    expect(html).toContain("% change, indexed to 100 at 2026-07-14");
  });

  it("keeps positional legend and end-label colors when a requested symbol is unavailable", async () => {
    const html = await renderComparison({ ...details, unavailableSymbols: ["GOOG"] });

    for (const [index, symbol] of ["AAPL", "MSFT"].entries()) {
      // The swatch and the end label sit beside their own symbol, with no other
      // symbol or color in between.
      const own = `data-symbol="${symbol}"(?:(?!data-symbol=)[\\s\\S])*?`;
      const colors = [...html.matchAll(new RegExp(`${own}background-color:([^;"]+)`, "g"))];
      // Once for the legend, once for the end label.
      expect(colors.map((match) => match[1])).toEqual([SERIES_COLORS[index], SERIES_COLORS[index]]);
    }
  });

  it("renders direct end-of-line symbol labels for four or fewer series", async () => {
    const html = await renderComparison();

    expect(html.match(/data-slot="comparison-end-label"/g)).toHaveLength(2);
    expect(html).toMatch(/data-slot="comparison-end-label"[^>]*>[\s\S]*?AAPL/);
    expect(html).toMatch(/data-slot="comparison-end-label"[^>]*>[\s\S]*?MSFT/);
  });

  it("warns about every unavailable symbol", async () => {
    const html = await renderComparison({
      ...details,
      unavailableSymbols: ["GOOG", "META"],
    });

    expect(html).toContain("Unavailable: GOOG, META");
  });

  it("labels the chart without range controls", async () => {
    const html = await renderComparison();

    expect(html).toContain('aria-label="Indexed price comparison of AAPL, MSFT over 1y"');
    expect(html).toContain("1y");
    expect(html).toContain("As of 2026-07-15");
    expect(html).not.toContain('data-slot="market-chart-range-selector"');
  });

  it("never labels a comparison with no market time by its fetch time or as market open", async () => {
    const html = await renderComparison({
      ...details,
      freshness: {
        fetchedAt: "2026-07-15T15:00:00.000Z",
        cacheStatus: "live",
        marketSession: "open",
        isStaleForSession: false,
      } as typeof details.freshness,
    });

    expect(html).toContain("Price time unknown");
    expect(html).not.toContain("market open");
    expect(html).not.toContain("11:00");
  });

  describe("freshness line", () => {
    const base = {
      fetchedAt: "2026-07-16T12:00:00.000Z",
      cacheStatus: "live",
      isStaleForSession: false,
    };
    const lineFor = async (freshness: Record<string, unknown>) =>
      renderComparison({ ...details, freshness } as unknown as typeof details);

    it.each([
      ["open", "market open"],
      ["pre_market", "pre-market"],
      ["after_close", "after close"],
      ["closed_weekend", "market closed — weekend"],
      ["closed_holiday", "market closed — holiday"],
      ["closed_after_hours", "market closed"],
      ["always_open", "24/7 market"],
      ["unknown", "market session unknown"],
    ])("labels a current %s session as %s", async (marketSession, label) => {
      const html = await lineFor({
        ...base,
        providerDataAt: "2026-07-15T15:00:00.000Z",
        marketSession,
      });

      expect(html).toContain(`As of 2026-07-15 11:00 ET (${label}).`);
    });

    it("states a delay instead of the session when the data is delayed", async () => {
      const html = await lineFor({
        ...base,
        providerDataAt: "2026-07-15T15:00:00.000Z",
        dataDelayMs: 15 * 60_000,
        marketSession: "open",
      });

      expect(html).toContain("As of 2026-07-15 11:00 ET (~15m delayed).");
    });

    it("does not label a non-New York listing's market date as an ET date", async () => {
      const html = await lineFor({
        ...base,
        providerDataDate: "2026-07-15",
        exchangeTimezone: "Europe/London",
        marketSession: "closed_after_hours",
      });

      expect(html).toContain("As of 2026-07-15 (market closed).");
    });

    it("says the price time is unknown when the provider's market time is in the future", async () => {
      const html = await lineFor({ ...base, futureMarketTime: true, marketSession: "open" });

      expect(html).toContain("a market time in the future");
      expect(html).not.toContain("market open");
    });

    it("names the closed day on a session-stale price and its cache time", async () => {
      const html = await lineFor({
        ...base,
        providerDataAt: "2026-07-02T20:00:00.000Z",
        cachedAt: "2026-07-02T20:05:00.000Z",
        isStaleForSession: true,
        marketSession: "closed_holiday",
      });

      expect(html).toContain(
        "Last available price as of 2026-07-02 (market closed — holiday). This is not a live quote. Cached from 2026-07-02 16:05 ET.",
      );
    });

    it("reports a stale cache when the provider is unavailable", async () => {
      const html = await lineFor({
        ...base,
        cacheStatus: "stale",
        cachedAt: "2026-07-15T19:00:00.000Z",
        marketSession: "open",
      });

      expect(html).toContain("Using cached data from 2026-07-15 15:00 ET (provider unavailable).");
    });

    it("says the freshness is unavailable when the details carry none", async () => {
      const html = await lineFor(undefined as unknown as Record<string, unknown>);

      expect(html).toContain("As of unavailable");
    });
  });

  it("shows no currency symbols in legend, subtitle, or end labels", async () => {
    const html = await renderComparison();
    const subtitle = html.match(/data-slot="comparison-subtitle"[^>]*>(.*?)<\/div>/)?.[1] ?? "";
    const legend =
      html.match(/data-slot="market-chart-legend"[^>]*>([\s\S]*?)<\/div><\/div>/)?.[1] ?? "";
    const endLabels = [...html.matchAll(/data-slot="comparison-end-label"[^>]*>([\s\S]*?)<\/div>/g)]
      .map((match) => match[1])
      .join(" ");

    expect(`${subtitle}${legend}${endLabels}`).not.toContain("$");
  });

  it("formats raw comparison closes without assuming US dollars", () => {
    expect(formatRawClose(123.456)).toBe("123.46");
  });

  it("reads details through the wrapper of a UI-run result", async () => {
    const html = await renderComparison({ source: "ui", value: details });

    expect(html).toContain("Indexed price comparison of AAPL, MSFT over 1y");
    expect(html).toContain("indexed to 100 at 2026-07-14");
  });

  it("keeps compare_companies registered to the fundamentals CompareCard", () => {
    const html = renderToStaticMarkup(
      React.createElement(ToolResultCard, {
        message: {
          toolName: "compare_companies",
          content: "comparison",
          details: {
            quotes: [
              { symbol: "AAPL", price: 200, change: 10, changePercent: 5.26 },
              { symbol: "MSFT", price: 410, change: -10, changePercent: -2.38 },
            ],
          },
        },
      }),
    );

    expect(html).toContain("AAPL");
    expect(html).toContain("$200.00");
    expect(html).toContain("MSFT");
    expect(html).toContain("$410.00");
    expect(html).not.toContain("indexed to 100");
  });
});
