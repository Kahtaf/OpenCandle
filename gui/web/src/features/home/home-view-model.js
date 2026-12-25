// One row per symbol: the snapshot carries a quote per watchlist item, and the
// same symbol can be saved in several watchlists.
export function orderWatchlistMovers(watchlistQuotes = []) {
  const ordered = [...watchlistQuotes].sort((left, right) => {
    const leftChange = Number.isFinite(left?.changePercent) ? Math.abs(left.changePercent) : null;
    const rightChange = Number.isFinite(right?.changePercent)
      ? Math.abs(right.changePercent)
      : null;
    if (leftChange == null) return rightChange == null ? 0 : 1;
    if (rightChange == null) return -1;
    return rightChange - leftChange;
  });
  const seen = new Set();
  return ordered.filter((quote) => {
    if (seen.has(quote.symbol)) return false;
    seen.add(quote.symbol);
    return true;
  });
}
