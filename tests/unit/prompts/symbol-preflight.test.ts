import { describe, expect, it, vi } from "vitest";
import type { InstrumentCandidate } from "../../../src/market-state/resolve.js";
import {
  formatPreflightDropAnnotation,
  preflightSymbols,
  type SymbolValidationCache,
} from "../../../src/prompts/symbol-preflight.js";

function candidate(symbol: string): InstrumentCandidate {
  return {
    symbol,
    name: symbol,
    quoteType: "EQUITY",
    assetType: "equity",
    exchange: "NMS",
    provider: "yahoo",
    score: 1,
  };
}

describe("preflightSymbols", () => {
  it("keeps symbols with exact resolver search matches", async () => {
    const search = vi.fn(async (query: string) => [candidate(query.toUpperCase())]);

    const result = await preflightSymbols(["AAPL", "MSFT"], { search });

    expect(result.valid).toEqual(["AAPL", "MSFT"]);
    expect(result.dropped).toEqual([]);
  });

  it("drops symbols without exact resolver search matches", async () => {
    const search = vi.fn(async (query: string) =>
      query === "AAPL" ? [candidate("AAPL")] : [candidate("FAKE")],
    );

    const result = await preflightSymbols(["AAPL", "XXFAKEXX"], { search });

    expect(result.valid).toEqual(["AAPL"]);
    expect(result.dropped).toEqual([
      {
        symbol: "XXFAKEXX",
        reason: "no matching ticker found via resolver search",
      },
    ]);
  });

  // Yahoo's search finds a share class only by its dashed spelling: "BRK.B"
  // returns options and look-alikes, "BRK-B" returns BRK-B.
  it("resolves a dotted share class to the dashed symbol Yahoo lists", async () => {
    const search = vi.fn(async (query: string) =>
      query === "BRK.B" ? [candidate("BRKC")] : [candidate(query)],
    );
    const cache: SymbolValidationCache = new Map();

    const result = await preflightSymbols(["BRK.B", "JPM"], { cache, search });

    expect(result).toEqual({ valid: ["BRK-B", "JPM"], dropped: [] });
    expect((await preflightSymbols(["BRK.B"], { cache, search })).valid).toEqual(["BRK-B"]);
  });

  it("counts two spellings of one share class once", async () => {
    const search = vi.fn(async () => [candidate("BRK-B")]);
    expect((await preflightSymbols(["BRK.B", "BRK-B"], { search })).valid).toEqual(["BRK-B"]);
  });

  it("keeps an exchange suffix that is listed with a dot", async () => {
    const search = vi.fn(async (query: string) => [candidate(query)]);
    expect((await preflightSymbols(["BP.L"], { search })).valid).toEqual(["BP.L"]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("uses a per-turn cache for repeated validations", async () => {
    const cache: SymbolValidationCache = new Map();
    const search = vi.fn(async (query: string) => [candidate(query.toUpperCase())]);

    await preflightSymbols(["AAPL"], { cache, search });
    await preflightSymbols(["AAPL"], { cache, search });

    expect(search).toHaveBeenCalledTimes(1);
  });

  it("keeps symbols when resolver search is temporarily unavailable", async () => {
    const search = vi.fn(async () => {
      throw new Error("rate limited");
    });

    const result = await preflightSymbols(["AAPL", "MSFT"], { search });

    expect(result.valid).toEqual(["AAPL", "MSFT"]);
    expect(result.dropped).toEqual([]);
  });

  it("formats a prompt annotation for dropped symbols", () => {
    expect(
      formatPreflightDropAnnotation([
        { symbol: "XXFAKEXX", reason: "no matching ticker found via resolver search" },
      ]),
    ).toBe(
      "[Pre-flight: dropped 1 unknown symbol - XXFAKEXX (no matching ticker found via resolver search)]",
    );
  });
});
