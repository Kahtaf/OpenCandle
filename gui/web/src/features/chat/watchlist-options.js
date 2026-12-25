export function normalizeNamedOptions(rows) {
  const options = [];
  for (const row of rows ?? []) {
    const name = String(row?.name ?? "").trim();
    if (!name) continue;
    options.push({ id: row?.id == null ? "default" : String(row.id), name });
  }
  return options.length > 0 ? options : [{ id: "default", name: "Default" }];
}

/** The composer attachment for a normalized portfolio or watchlist option. */
export function attachmentForOption(kind, option) {
  const prefix = kind === "portfolio" ? "Portfolio" : "Watchlist";
  return { kind, id: option.id, label: `${prefix}: ${option.name}` };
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
    portfolios: normalizeNamedOptions(marketState?.portfolios).map((option) => ({
      ...option,
      unavailableReason: reason(lotCounts.get(option.id) ?? 0, "No holdings yet"),
    })),
    watchlists: normalizeNamedOptions(marketState?.watchlists).map((option) => ({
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
