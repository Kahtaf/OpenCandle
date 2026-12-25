import type Database from "better-sqlite3";
import { MarketStateService } from "../../src/market-state/service.js";
import { initDefaultDatabase } from "../../src/memory/sqlite.js";
import { wrapProvider } from "../../src/providers/wrap-provider.js";
import { getYahooCompanyOverview } from "../../src/providers/yahoo-finance.js";
import { fetchHistoryWithFallback } from "../../src/tools/market/stock-history.js";
import type { CompanyOverview } from "../../src/types/fundamentals.js";
import {
  DAILY_OR_LONGER_INTERVALS,
  fetchQuoteSnapshot,
  type HistoryInterval,
  historySource,
  type InvalidHistoryRequest,
  resolveHistoryRange,
} from "../shared/market-data.js";
import type { MarketQuoteSnapshotDependencies } from "../shared/market-quote-snapshot.js";
import {
  buildMarketQuoteSnapshot as buildSharedMarketQuoteSnapshot,
  type MarketStateQuoteSnapshot as SharedMarketStateQuoteSnapshot,
} from "../shared/market-quote-snapshot.js";
import { HistorySnapshotStore } from "./history-snapshot-store.js";

export interface InstrumentHistoryBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface InstrumentHistorySnapshotOk {
  status: "ok";
  symbol: string;
  range: string;
  interval: HistoryInterval;
  source: "Yahoo Finance" | "London Strategic Edge";
  fetchedAt: string;
  dataAsOf?: string;
  stale: boolean;
  prevClose: number | null;
  bars: InstrumentHistoryBar[];
}

export interface InstrumentHistorySnapshotUnavailable {
  status: "unavailable";
  reason: string;
  dataAsOf?: string;
  stale?: boolean;
}

export type InstrumentHistorySnapshot =
  | InstrumentHistorySnapshotOk
  | InstrumentHistorySnapshotUnavailable
  | InvalidHistoryRequest;

const instrumentHistorySnapshotStore = new HistorySnapshotStore<InstrumentHistorySnapshot>(
  (snapshot) => snapshot.status === "ok",
);

export async function getInstrumentHistorySnapshot(
  symbol: string,
  rangeLabel = "1D",
): Promise<InstrumentHistorySnapshot> {
  const resolved = resolveHistoryRange(rangeLabel);
  if ("status" in resolved) return resolved;

  const key = `${symbol}|${resolved.range}|${resolved.interval}`;
  return instrumentHistorySnapshotStore.get(key, async () => {
    const result = await fetchHistoryWithFallback(symbol, resolved.range, resolved.interval, {
      splitAdjusted: true,
    });
    if (result.status === "unavailable") {
      return { status: "unavailable", reason: result.reason };
    }
    const source = historySource(result.provider);
    if (source === null) {
      return { status: "unavailable", reason: "History provider attribution is unavailable" };
    }

    const bars = result.data.filter((bar) => Number.isFinite(bar.close));
    const dataAsOf = bars.at(-1)?.date;
    const chartBars: InstrumentHistoryBar[] = [];
    for (const bar of bars) {
      let time = bar.timestamp;
      if (typeof time !== "number" || !Number.isFinite(time)) {
        if (DAILY_OR_LONGER_INTERVALS.has(resolved.interval)) {
          time = Date.parse(`${bar.date}T00:00:00Z`) / 1_000;
        }
        if (typeof time !== "number" || !Number.isFinite(time)) {
          return {
            status: "unavailable",
            reason: `Historical bars for ${resolved.interval} are missing finite timestamps`,
            dataAsOf,
            stale: result.stale === true || undefined,
          };
        }
      }
      chartBars.push({
        time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      });
    }

    // Design D3: daily+ bars can honestly derive the previous close from the prior bar.
    const prevClose =
      DAILY_OR_LONGER_INTERVALS.has(resolved.interval) && bars.length >= 2
        ? bars[bars.length - 2].close
        : null;

    return {
      status: "ok",
      symbol,
      range: rangeLabel,
      interval: resolved.interval,
      source,
      fetchedAt: result.timestamp,
      dataAsOf,
      stale: result.stale === true,
      prevClose,
      bars: chartBars,
    };
  });
}

export function resetInstrumentHistoryMemoForTests(): void {
  instrumentHistorySnapshotStore.clear();
}

export interface MarketStateSnapshot {
  instruments: Array<NonNullable<ReturnType<MarketStateService["getInstrument"]>>>;
  watchlists: ReturnType<MarketStateService["listWatchlists"]>;
  portfolios: ReturnType<MarketStateService["listPortfolios"]>;
  watchlist: ReturnType<MarketStateService["listWatchlistItems"]>;
  portfolio: ReturnType<MarketStateService["listPortfolioLots"]>;
  alerts: ReturnType<MarketStateService["listAlertRules"]>;
  alertEvents: ReturnType<MarketStateService["listAlertEvents"]>;
  alertCheckRuns: ReturnType<MarketStateService["listAlertCheckRuns"]>;
  reportTemplates: ReturnType<MarketStateService["listReportTemplates"]>;
  reportRuns: ReturnType<MarketStateService["listReportRuns"]>;
  runnerLease: ReturnType<MarketStateService["getAutomationRunnerLease"]>;
  notifications: ReturnType<MarketStateService["listNotificationEvents"]>;
  notificationDeliveryAttempts: ReturnType<MarketStateService["listNotificationDeliveryAttempts"]>;
}

export type MarketStateQuoteSnapshot = SharedMarketStateQuoteSnapshot;

interface SavedSymbolsMemoOptions {
  ttlMs?: number;
  now?: () => number;
}

export function createSavedSymbolsMemo(
  load: () => string[],
  options: SavedSymbolsMemoOptions = {},
): () => string[] {
  const ttlMs = options.ttlMs ?? 30_000;
  const now = options.now ?? Date.now;
  let cachedAt = 0;
  let cached: string[] | null = null;
  return () => {
    const current = now();
    if (cached && current - cachedAt < ttlMs) return cached;
    cached = load();
    cachedAt = current;
    return cached;
  };
}

export const getSavedMarketStateSymbols = createSavedSymbolsMemo(loadSavedMarketStateSymbols);

export function buildMarketStateSnapshot(db?: Database.Database): MarketStateSnapshot {
  const ownedDb = db ?? initDefaultDatabase();
  const service = new MarketStateService(ownedDb);
  try {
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
  } finally {
    if (!db) ownedDb.close();
  }
}

function loadSavedMarketStateSymbols(): string[] {
  const db = initDefaultDatabase();
  const service = new MarketStateService(db);
  try {
    const symbols = [
      ...service
        .listWatchlists()
        .flatMap((watchlist) =>
          service.listWatchlistItems(watchlist.id).map((item) => item.symbol),
        ),
      ...service
        .listPortfolios()
        .flatMap((portfolio) => service.listPortfolioLots(portfolio.id).map((lot) => lot.symbol)),
    ];
    return normalizeSymbols(symbols);
  } finally {
    db.close();
  }
}

function normalizeSymbols(symbols: string[]): string[] {
  const normalized: string[] = [];
  for (const symbol of symbols) {
    const next = symbol.trim().toUpperCase();
    if (!next || normalized.includes(next)) continue;
    normalized.push(next);
  }
  return normalized;
}

export async function buildMarketStateQuoteSnapshot(
  db?: Database.Database,
  dependencies: Partial<MarketQuoteSnapshotDependencies> = {},
): Promise<MarketStateQuoteSnapshot> {
  const ownedDb = db ?? initDefaultDatabase();
  try {
    return buildSharedMarketQuoteSnapshot(buildMarketStateSnapshot(ownedDb), {
      fetchQuote: fetchQuoteSnapshot,
      ...dependencies,
    });
  } finally {
    if (!db) ownedDb.close();
  }
}

export type InstrumentOverviewSnapshot =
  | (CompanyOverview & {
      status: "ok";
      /** Major trading currency of market cap and the 52-week range; null when unstated. */
      currency: string | null;
      /** EPS currency; null when Yahoo's EPS currency cannot be told apart. */
      epsCurrency: string | null;
      stale: boolean;
    })
  | { symbol: string; status: "unavailable"; reason: string };

interface InstrumentOverviewMemoEntry {
  snapshot: Extract<InstrumentOverviewSnapshot, { status: "ok" }> | null;
  fetchedAtMs: number;
  inFlight: Promise<InstrumentOverviewSnapshot> | null;
}

const INSTRUMENT_OVERVIEW_TTL_MS = 5 * 60_000;
const instrumentOverviewMemo = new Map<string, InstrumentOverviewMemoEntry>();

export async function getInstrumentOverviewSnapshot(
  symbol: string,
): Promise<InstrumentOverviewSnapshot> {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) return { symbol: "", status: "unavailable", reason: "symbol is required" };

  const existing = instrumentOverviewMemo.get(normalized);
  if (existing?.snapshot && Date.now() - existing.fetchedAtMs < INSTRUMENT_OVERVIEW_TTL_MS) {
    return existing.snapshot;
  }
  if (existing?.snapshot) {
    if (!existing.inFlight) refreshInstrumentOverview(normalized, existing).catch(() => {});
    return { ...existing.snapshot, stale: true };
  }
  if (existing?.inFlight) return existing.inFlight;

  const entry = existing ?? { snapshot: null, fetchedAtMs: 0, inFlight: null };
  return refreshInstrumentOverview(normalized, entry);
}

function refreshInstrumentOverview(
  normalized: string,
  entry: InstrumentOverviewMemoEntry,
): Promise<InstrumentOverviewSnapshot> {
  if (entry.inFlight) return entry.inFlight;
  const inFlight = loadInstrumentOverviewSnapshot(normalized)
    .then((snapshot) => {
      // A failed load is never memoized, so the next request retries it.
      if (snapshot.status === "unavailable") return entry.snapshot ?? snapshot;
      entry.snapshot = snapshot;
      entry.fetchedAtMs = Date.now();
      return snapshot;
    })
    .finally(() => {
      if (entry.inFlight === inFlight) entry.inFlight = null;
    });
  entry.inFlight = inFlight;
  instrumentOverviewMemo.set(normalized, entry);
  return inFlight;
}

async function loadInstrumentOverviewSnapshot(
  normalized: string,
): Promise<InstrumentOverviewSnapshot> {
  const result = await wrapProvider("yahoo", () => getYahooCompanyOverview(normalized));
  if (result.status === "unavailable") {
    return { symbol: normalized, status: "unavailable", reason: result.reason };
  }
  return {
    ...result.data,
    symbol: normalized,
    status: "ok",
    currency: result.data.currency ?? null,
    epsCurrency: result.data.epsCurrency ?? null,
    stale: result.stale === true,
  };
}

export function resetInstrumentOverviewMemoForTests(): void {
  instrumentOverviewMemo.clear();
}
