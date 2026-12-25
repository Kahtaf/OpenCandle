import type { MarketStateService } from "../../src/market-state/service.js";

export type MarketStateSnapshot = ReturnType<typeof buildMarketStateSnapshot>;

export function buildMarketStateSnapshot(service: MarketStateService) {
  const alerts = service.listAlertRules();
  const instrumentIds = [
    ...new Set(alerts.map((rule) => rule.instrumentId).filter((id) => id != null)),
  ];
  const watchlists = service.listWatchlists();
  const portfolios = service.listPortfolios();
  return {
    instruments: instrumentIds
      .map((id) => service.getInstrument(id))
      .filter((instrument) => instrument != null),
    watchlists,
    portfolios,
    watchlist: watchlists.flatMap((watchlist) => service.listWatchlistItems(watchlist.id)),
    portfolio: portfolios.flatMap((portfolio) => service.listPortfolioLots(portfolio.id)),
    alerts,
    alertEvents: service.listAlertEvents(),
    alertCheckRuns: service.listAlertCheckRuns(),
    reportTemplates: service.listReportTemplates(),
    reportRuns: service.listReportRuns(),
    runnerLease: service.getAutomationRunnerLease(),
    notifications: service.listNotificationEvents(),
    notificationDeliveryAttempts: service.listNotificationDeliveryAttempts(),
  };
}
