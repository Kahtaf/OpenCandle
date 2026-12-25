import { PlainOutput, ToolCard } from "./_shared.jsx";
import { CompanyOverviewCard, DcfCard, EarningsCard, FinancialsCard } from "./fundamentals.jsx";
import { FearGreedCard, MacroSeriesCard } from "./macro.jsx";
import { CryptoPriceCard, HistoryCard, StockQuoteCard } from "./market.jsx";
import {
  SentimentSummaryCard,
  SocialSentimentCard,
  WebSearchCard,
  WebSentimentCard,
} from "./news.jsx";
import { OptionsChainCard } from "./options.jsx";
import { CorrelationCard, PortfolioCard, RiskCard, SECFilingsCard } from "./portfolio.jsx";
import { PriceComparisonCard } from "./price-comparison.jsx";
import { TechnicalIndicatorsCard } from "./technical.jsx";

const CARDS = new Map([
  ["get_stock_quote", StockQuoteCard],
  ["get_crypto_price", CryptoPriceCard],
  ["get_price_comparison", PriceComparisonCard],
  ["get_stock_history", HistoryCard],
  ["get_crypto_history", HistoryCard],

  ["get_company_overview", CompanyOverviewCard],
  ["get_financials", FinancialsCard],
  ["get_earnings", EarningsCard],
  ["compute_dcf", DcfCard],

  ["get_option_chain", OptionsChainCard],

  ["get_technical_indicators", TechnicalIndicatorsCard],

  ["get_economic_data", MacroSeriesCard],
  ["get_fear_greed", FearGreedCard],

  ["search_web", WebSearchCard],
  ["get_web_sentiment", WebSentimentCard],
  ["get_reddit_sentiment", (props) => <SocialSentimentCard {...props} sourceLabel="Reddit" />],
  [
    "get_twitter_sentiment",
    (props) => <SocialSentimentCard {...props} sourceLabel="Twitter / X" />,
  ],
  ["get_sentiment_summary", SentimentSummaryCard],
  ["get_sentiment_trend", SentimentSummaryCard],

  ["get_sec_filings", SECFilingsCard],

  ["track_portfolio", PortfolioCard],
  ["analyze_risk", RiskCard],
  ["analyze_correlation", CorrelationCard],
]);

function GenericCard({ text }) {
  return (
    <ToolCard>
      <PlainOutput text={text} />
    </ToolCard>
  );
}

export function cardFor(toolName) {
  return CARDS.get(toolName) ?? GenericCard;
}
