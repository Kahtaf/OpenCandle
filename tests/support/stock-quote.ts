import type { StockQuote } from "../../src/types/market.js";

/** An unchanged-on-the-day quote. Currency and asOf stay unset, as when a provider omits them. */
export function stockQuote(
  symbol: string,
  price: number,
  overrides: Partial<StockQuote> = {},
): StockQuote {
  return {
    symbol,
    price,
    change: 0,
    changePercent: 0,
    open: price,
    high: price,
    low: price,
    previousClose: price,
    volume: 1_000,
    marketCap: 0,
    pe: null,
    week52High: price + 10,
    week52Low: price - 10,
    timestamp: Date.now(),
    ...overrides,
  };
}
