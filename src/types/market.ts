export interface StockQuote {
  symbol: string;
  name?: string;
  price: number;
  change: number;
  changePercent: number;
  /** `open`, `high` and `low` are NaN when the provider's figure is missing or contradicts the price. */
  open: number;
  high: number;
  low: number;
  previousClose: number;
  volume: number;
  marketCap: number;
  pe: number | null;
  week52High: number;
  week52Low: number;
  timestamp: number;
  asOf?: string;
  currency?: string | null;
  /** Original provider price unit, before major-unit normalization. */
  rawCurrency?: string | null;
  marketState?: "PRE" | "REGULAR" | "POST" | "CLOSED";
  /** IANA timezone of the listing exchange, as the provider reported it. */
  exchangeTimezone?: string;
  /** The listing exchange's regular session for its current trading day. */
  regularSession?: { start: string; end: string };
  extendedPrice?: number;
  extendedChange?: number;
  extendedChangePercent?: number;
  extendedAsOf?: string;
  /** Provider instrument type, e.g. EQUITY, ETF or MUTUALFUND. */
  instrumentType?: string;
}

/** How a holding's value divides across asset classes, in percent. */
export interface AssetMix {
  stocks: number;
  bonds: number;
  /** Cash, preferred, convertible and anything else. */
  other: number;
}

export interface OHLCV {
  date: string;
  /** UTC epoch seconds; present when the provider supplies per-bar timestamps. */
  timestamp?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /**
   * The close with later splits and dividends taken off, for total-return math
   * only: it is no price anyone paid, so never show it as one. Absent when the
   * provider gives none that can be trusted.
   */
  adjustedClose?: number;
}

/** Price history with the listing exchange's session, as the provider reported it. */
export interface HistorySeries {
  bars: OHLCV[];
  /**
   * The listing's exchange (a `QuoteVenue`): a timezone means each bar is dated
   * in that exchange's calendar; none means the session is unknown.
   */
  venue: {
    exchangeTimezone?: string;
    regularSession?: { start: string; end: string };
    marketState?: "PRE" | "REGULAR" | "POST" | "CLOSED";
  };
  /** ISO code of the bars' price unit, after any minor-unit rescaling. */
  currency?: string;
}

export interface CryptoPrice {
  id: string;
  symbol: string;
  name: string;
  price: number;
  change24h: number;
  changePercent24h: number;
  marketCap: number;
  volume24h: number;
  high24h: number;
  low24h: number;
  ath: number;
  athDate: string;
  circulatingSupply: number;
  totalSupply: number | null;
  timestamp: number;
  asOf?: string;
}
