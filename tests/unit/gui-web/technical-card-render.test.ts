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

describe("TechnicalIndicatorsCard time alignment", () => {
  const points = (path: string) =>
    [...path.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map((match) => [
      Number(match[1]),
      Number(match[2]),
    ]);

  it("draws each indicator from the bar it starts on, with the price line", () => {
    // 61 bars on a 600-wide chart are 10 units apart.
    const prices = Array.from({ length: 61 }, (_, index) => 100 + index);
    const tail = (length: number) => prices.slice(-length);
    const html = render({
      ...base,
      currency: "USD",
      prices,
      sma20: tail(42),
      sma50: tail(12),
      bb: tail(42).map((v) => ({ upper: v + 1, middle: v, lower: v - 1 })),
      rsi: Array(47).fill(50),
      macd: Array(28).fill({ macd: 1, signal: 0.5, histogram: 0.5 }),
    });
    const paths = [...html.matchAll(/ d="([^"]+)"/g)].map((match) => points(match[1]));
    const [envelope, sma50, sma20, price, rsi, signal, macd] = paths;

    expect(price[0][0]).toBe(0);
    expect(sma20[0][0]).toBe(190);
    expect(sma50[0][0]).toBe(490);
    // These averages equal the close on every bar, so they must overlay it.
    expect(price).toEqual(expect.arrayContaining(sma50));
    expect(Math.min(...envelope.map(([x]) => x))).toBe(190);
    expect(rsi[0][0]).toBe(140);
    expect(signal[0][0]).toBe(330);
    expect(macd[0][0]).toBe(330);
    expect(html).toContain('x1="330.0"');
    for (const path of [price, sma20, sma50, rsi, signal, macd]) {
      expect(path.at(-1)?.[0]).toBe(600);
    }
  });
});

describe("TechnicalIndicatorsCard currency", () => {
  it("keeps a US price range in dollars", () => {
    expect(render({ ...base, currency: "USD" })).toContain("$100.00 – $120.00");
  });

  it("labels a yen price range in yen", () => {
    const html = render({ ...base, symbol: "7203.T", currency: "JPY" });
    expect(html).toContain("JPY 100 – JPY 120");
    expect(html).not.toContain("$");
  });

  it("prints a bare range when the history states no currency", () => {
    const html = render({ ...base, currency: null });
    expect(html).toContain("100.00 – 120.00");
    expect(html).not.toContain("$");
  });
});

describe("TechnicalIndicatorsCard RSI pane", () => {
  it("is shown for RSI values and hidden for a price that has none", () => {
    expect(render({ ...base, rsi: [40, 55, 60] })).toContain("RSI");
    expect(render({ ...base, rsi: [null, null, null] })).not.toContain("RSI");
  });
});
