export function normalizeWatchlistOptions(watchlists) {
  const options = [];
  for (const watchlist of watchlists ?? []) {
    const name = String(watchlist?.name ?? "").trim();
    if (!name) continue;
    options.push({
      id: watchlist?.id == null ? "default" : String(watchlist.id),
      name,
    });
  }
  return options.length > 0 ? options : [{ id: "default", name: "Default" }];
}

export function watchlistAttachmentForOption(watchlist) {
  const option = watchlist ?? { id: "default", name: "Default" };
  return {
    kind: "watchlist",
    id: String(option.id ?? "default"),
    label: `Watchlist: ${option.name || "Default"}`,
  };
}

export function normalizePortfolioOptions(portfolios) {
  const options = [];
  for (const portfolio of portfolios ?? []) {
    const name = String(portfolio?.name ?? "").trim();
    if (!name) continue;
    options.push({
      id: portfolio?.id == null ? "default" : String(portfolio.id),
      name,
    });
  }
  return options.length > 0 ? options : [{ id: "default", name: "Default" }];
}

export function portfolioAttachmentForOption(portfolio) {
  const option = portfolio ?? { id: "default", name: "Default" };
  return {
    kind: "portfolio",
    id: String(option.id ?? "default"),
    label: `Portfolio: ${option.name || "Default"}`,
  };
}

/**
 * Saved context the composer attach menu offers. Each option carries why it
 * cannot be attached yet, or null: the run route rejects an empty portfolio or
 * watchlist and a missing report, so the menu must never let one be picked.
 */
export function attachMenuOptions(marketState) {
  const loaded = marketState?.loaded === true;
  const reason = (count, emptyReason) => {
    if (!loaded) return "Loading…";
    return count > 0 ? null : emptyReason;
  };
  const lotCounts = countBy(marketState?.portfolio, "portfolioId");
  const itemCounts = countBy(marketState?.watchlist, "watchlistId");
  return {
    portfolios: normalizePortfolioOptions(marketState?.portfolios).map((option) => ({
      ...option,
      unavailableReason: reason(lotCounts.get(option.id) ?? 0, "No holdings yet"),
    })),
    watchlists: normalizeWatchlistOptions(marketState?.watchlists).map((option) => ({
      ...option,
      unavailableReason: reason(itemCounts.get(option.id) ?? 0, "No symbols yet"),
    })),
    latestReportUnavailableReason: reason(marketState?.reportRuns?.length ?? 0, "No report yet"),
  };
}

function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows ?? []) {
    const id = String(row?.[key]);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
