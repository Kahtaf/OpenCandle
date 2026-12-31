export interface Greeks {
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
}

/** What the Greeks in a chain were computed with. Rates and yields are annual fractions. */
export interface OptionsGreeksModel {
  /** Null when Yahoo states no yield; the Greeks then assume zero. A stated 0 is a non-payer. */
  dividendYield: number | null;
  riskFreeRate: number;
  /** Date of the Treasury bill quote behind the rate; null when the rate is an assumed one. */
  riskFreeRateAsOf: string | null;
  /** Past expiry each delta is 1, 0 or -1 by moneyness, and neither input is used. */
  expired: boolean;
}

export interface OptionContract {
  contractSymbol: string;
  type: "call" | "put";
  strike: number;
  expiration: string;
  bid: number;
  ask: number;
  lastPrice: number;
  volume: number;
  openInterest: number;
  /** Null when the provider reports none (Yahoo omits it or sends a near-zero stub). */
  impliedVolatility: number | null;
  inTheMoney: boolean;
  /** Null when an input they need, such as implied volatility, is missing. */
  greeks: Greeks | null;
  /** ISO timestamp of the contract's most recent trade, when the provider reports one. */
  lastTradeDate?: string;
}

export type OptionsMarketSession = "pre_market" | "regular" | "after_hours" | "closed";

/**
 * - live_quotes: nonzero bid/ask during the regular options session.
 * - last_session_quotes: nonzero bid/ask outside the regular session; carried
 *   over from the last regular session and not executable now.
 * - closed_market_or_stale_quotes: all-zero bid/ask outside the regular session.
 * - live_zero_bid_ask: all-zero bid/ask during the regular session.
 */
export type OptionsBidAskState =
  | "live_quotes"
  | "last_session_quotes"
  | "closed_market_or_stale_quotes"
  | "live_zero_bid_ask"
  | "mixed_or_unknown";

/**
 * Where marketSession came from: the provider's reported market state, the
 * local holiday-aware ET market calendar when the provider did not report one,
 * or a calendar recheck of a cached chain whose regular session has since ended.
 */
export type OptionsMarketSessionSource =
  "provider_market_state" | "local_calendar" | "local_calendar_recheck";

export interface OptionsQuoteStatus {
  marketSession: OptionsMarketSession;
  marketSessionSource: OptionsMarketSessionSource;
  /** Raw provider market state (for Yahoo: PRE, REGULAR, POST, CLOSED, ...). */
  providerMarketState?: string;
  bidAskState: OptionsBidAskState;
  zeroBidAskContracts: number;
  totalContracts: number;
  /** ISO timestamp of the most recent trade across all contracts in the chain. */
  latestContractTradeAt?: string;
  warning?: string;
}

export interface OptionsChain {
  symbol: string;
  underlyingPrice: number;
  /** Major ISO currency of every price in the chain; null when Yahoo states none or several. */
  currency: string | null;
  /** The units Yahoo stated when they do not resolve to one currency (e.g. USD and EUR). */
  statedCurrencies?: string[];
  expirationDate: string;
  expirationDates: string[];
  calls: OptionContract[];
  puts: OptionContract[];
  totalCallVolume: number;
  totalPutVolume: number;
  /** Null when no call traded, so there is no ratio to state. */
  putCallRatio: number | null;
  greeksModel: OptionsGreeksModel;
  quoteStatus: OptionsQuoteStatus;
  fetchedAt: string;
  asOf?: string;
}
