import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OptionsChainCard } from "../../../gui/web/src/features/renderers/cards/options.jsx";

function contract(type: "call" | "put", strike: number, lastPrice: number) {
  return {
    contractSymbol: `X${type}${strike}`,
    type,
    strike,
    lastPrice,
    volume: 10,
    impliedVolatility: 0.3,
    inTheMoney: false,
  };
}

const usdChain = {
  symbol: "AAPL",
  underlyingPrice: 248.8,
  currency: "USD",
  expirationDate: "2026-05-22",
  expirationDates: ["2026-05-22"],
  calls: [contract("call", 260, 3.15)],
  puts: [contract("put", 240, 2.05)],
  totalCallVolume: 10,
  totalPutVolume: 10,
  putCallRatio: 1,
};

function render(details: unknown): string {
  return renderToStaticMarkup(
    React.createElement(OptionsChainCard, {
      message: { toolName: "get_option_chain", details },
      header: null,
      text: "",
    }),
  );
}

describe("OptionsChainCard out-of-the-money lists", () => {
  it("lists the strikes nearest the price on both sides", () => {
    const html = render({
      ...usdChain,
      calls: [255, 260, 265, 270, 275].map((strike) => contract("call", strike, 1)),
      puts: [100, 105, 230, 235, 240, 245].map((strike) => contract("put", strike, 1)),
    });
    const strikes = (section: string) =>
      [...section.matchAll(/text-foreground">\$(\d+)\.00</g)].map((match) => Number(match[1]));
    const [calls, puts] = html.split("OTM calls")[1].split("OTM puts");

    expect(strikes(calls)).toEqual([255, 260, 265, 270]);
    expect(strikes(puts)).toEqual([245, 240, 235, 230]);
  });
});

describe("OptionsChainCard currency", () => {
  it("keeps a US chain in dollars", () => {
    const html = render(usdChain);

    expect(html).toContain("$248.80");
    expect(html).toContain("$260.00");
    expect(html).toContain("last $3.15");
  });

  it("labels a pound chain in pounds", () => {
    const html = render({
      ...usdChain,
      currency: "GBP",
      underlyingPrice: 2.488,
      calls: [contract("call", 2.6, 0.0315)],
      puts: [],
    });

    expect(html).toContain("GBP 2.49");
    expect(html).toContain("GBP 2.60");
    expect(html).not.toContain("$");
  });

  it("prints a yen chain without invented decimals", () => {
    const html = render({
      ...usdChain,
      currency: "JPY",
      underlyingPrice: 2450.5,
      calls: [contract("call", 2500, 31.5)],
      puts: [],
    });

    expect(html).toContain("JPY 2451");
    expect(html).toContain("JPY 2500");
    expect(html).not.toContain("JPY 2500.00");
  });

  it("prints bare prices when the chain states no currency", () => {
    const html = render({ ...usdChain, currency: null });

    expect(html).toContain("248.80");
    expect(html).not.toContain("$");
  });
});
