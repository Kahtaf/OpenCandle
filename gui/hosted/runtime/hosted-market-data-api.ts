import type { MarketQuoteSnapshotDependencies } from "../../shared/market-quote-snapshot.js";
import { wrapProvider } from "../../../src/providers/wrap-provider.js";
import { getYahooCompanyOverview } from "../../../src/providers/yahoo-finance.js";
import { fetchHistoryWithFallback } from "../../../src/tools/market/stock-history.js";
import {
  DAILY_OR_LONGER_INTERVALS,
  fetchQuoteSnapshot,
  historySource,
  resolveHistoryRange,
} from "../../shared/market-data.js";
import {
  buildMarketQuoteSnapshot,
  buildMarketIndicesSnapshot,
  buildUnavailableMarketQuoteSnapshot,
  type MarketQuoteState,
} from "../../shared/market-quote-snapshot.js";

export async function getHostedInstrumentOverviewSnapshot(symbol: string) {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) return { symbol: "", status: "unavailable" as const, reason: "symbol is required" };
  const result = await wrapProvider("yahoo", () => getYahooCompanyOverview(normalized));
  if (result.status === "unavailable") {
    return { symbol: normalized, status: "unavailable" as const, reason: result.reason };
  }
  return { symbol: normalized, status: "ok" as const, ...result.data, stale: result.stale === true };
}

export async function getHostedInstrumentHistorySnapshot(symbol: string, rangeLabel = "1D") {
  const normalized = symbol.trim().toUpperCase();
  const resolved = resolveHistoryRange(rangeLabel);
  if ("status" in resolved) return resolved;
  const result = await fetchHistoryWithFallback(normalized, resolved.range, resolved.interval, {
    splitAdjusted: true,
  });
  if (result.status === "unavailable") {
    return { status: "unavailable" as const, reason: result.reason };
  }
  const source = historySource(result.provider);
  if (!source) {
    return { status: "unavailable" as const, reason: "History provider attribution is unavailable" };
  }
  const daily = DAILY_OR_LONGER_INTERVALS.has(resolved.interval);
  const bars = result.data.map((bar) => {
    const time =
      Number.isFinite(bar.timestamp) && bar.timestamp > 0
        ? bar.timestamp
        : daily
          ? Date.parse(`${bar.date}T00:00:00Z`) / 1_000
          : Number.NaN;
    const prices = [bar.open, bar.high, bar.low, bar.close];
    if (
      !Number.isFinite(time) ||
      !prices.every((price) => Number.isFinite(price) && price > 0) ||
      bar.low > Math.min(bar.open, bar.close) ||
      bar.high < Math.max(bar.open, bar.close) ||
      !Number.isFinite(bar.volume) ||
      bar.volume < 0
    ) {
      return null;
    }
    return { time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };
  });
  if (bars.length === 0 || bars.some((bar) => bar == null)) {
    return { status: "unavailable" as const, reason: "History contains no usable price bars" };
  }
  return {
    status: "ok" as const,
    symbol: normalized,
    range: rangeLabel,
    interval: resolved.interval,
    source,
    fetchedAt: result.timestamp,
    dataAsOf: result.data.at(-1)?.date,
    stale: result.stale === true,
    prevClose: daily && result.data.length >= 2 ? result.data.at(-2)?.close ?? null : null,
    bars,
  };
}

export async function buildHostedMarketIndicesSnapshot() {
  return buildMarketIndicesSnapshot({
    fetchQuote: fetchQuoteSnapshot,
  });
}

export function buildHostedMarketQuoteSnapshot(state: MarketQuoteState, dependencies: Partial<MarketQuoteSnapshotDependencies> = {}) {
  return buildMarketQuoteSnapshot(state, {
    fetchQuote: fetchQuoteSnapshot,
    ...dependencies,
  });
}

export function buildHostedUnavailableMarketQuoteSnapshot(
  state: MarketQuoteState,
  reason: string,
) {
  return buildUnavailableMarketQuoteSnapshot(state, reason);
}
