export type { CompanyOverview, EarningsData, FinancialStatement } from "./fundamentals.js";
export type { FredObservation, FredSeries } from "./macro.js";
export { FRED_SERIES } from "./macro.js";
export type { CryptoPrice, OHLCV, StockQuote } from "./market.js";
export type { Greeks, OptionContract, OptionsChain } from "./options.js";
export type { PortfolioSummary, Position, RiskMetrics, TechnicalIndicators } from "./portfolio.js";
export type { PredictionMarketQuote } from "./prediction-markets.js";
export type {
  FearGreedData,
  RedditSentimentResult,
  WebSearchEnvelope,
  WebSearchResult,
} from "./sentiment.js";

/**
 * Handler for `ask_user` tool invocations in non-UI contexts (e.g. test harness).
 * When provided to `createOpenCandleSession`, the ask-user tool calls this handler
 * instead of `ctx.ui.*` methods.
 *
 * `options.signal` is the asking tool's run signal. A handler that waits on a
 * person should settle as cancelled once it aborts, so a stopped run can end.
 */
export type AskUserHandler = (
  params: {
    question: string;
    questionType: "select" | "text" | "confirm";
    options?: string[];
    placeholder?: string;
    reason?: string;
  },
  /** `toolCallId`: the `ask_user` call asking, so a GUI can place the card with its turn. */
  options?: { signal?: AbortSignal; toolCallId?: string },
) => Promise<{ answer: string | null; cancelled: boolean }>;
