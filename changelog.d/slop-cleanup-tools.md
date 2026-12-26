**Breaking for add-on packages:** `opencandle/providers` no longer exports `getLseFinancialReports`, `getLseUsage`, `LseHttpError`, `LseCandle`, `LseFinancialReportRow`, `braveSearch`, `ddgSearch`, `normalizeFinancialQuery`, `clearCrumbCache`, `computeTimeToExpiry`, `getYahooCrumb` or `scoreSentiment`; use `searchWeb`, `getLseFinancials` and `getOptionsChain` instead.
**Breaking for add-on packages:** `getLseCandles` no longer accepts `order` or `limit` and always returns every candle in the range oldest first, and `getSubredditPosts` returns only the posts, without sentiment scores or mentions.
**Breaking for add-on packages:** `opencandle/infra` no longer exports `getLogsDir` or `getBrowserProfileDir`, and `cache.invalidate()` is gone.
**Breaking for add-on packages:** the unused types `Position`, `PortfolioSummary` and `TechnicalIndicators` are gone, and `FearGreedData` no longer has `weekAgo` or `monthAgo`.
**Breaking for add-on packages:** `searchFilings` no longer accepts `snippetLimitPerFiling` and returns at most 2 evidence snippets per filing instead of 3.
**Breaking for add-on packages:** tool result details no longer include `p25`, `p75` or `worst` for company comparisons, `includedLotIds` or `excludedLotIds` for portfolios, or `matchedTerms` for sentiment items.
The Fear & Greed card no longer shows week-ago and month-ago tiles, which never had a value.
Repeating a ticker search that falls back to TradingView within a minute reuses the first result.
