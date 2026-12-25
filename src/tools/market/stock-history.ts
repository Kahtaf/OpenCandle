import { Type } from "@sinclair/typebox";
import { getConfig } from "../../config.js";
import {
  buildFreshnessStamp,
  type FreshnessStamp,
  formatAsOfLine,
  type QuoteVenue,
  UNKNOWN_VENUE,
  US_LISTING,
} from "../../infra/freshness.js";
import { isOverSoftThreshold } from "../../infra/lse-byte-budget.js";
import { getDailyHistory } from "../../providers/alpha-vantage.js";
import { getLseCandles, type LseTimeframe, toLseTimeframe } from "../../providers/lse.js";
import { ProviderCredentialError } from "../../providers/provider-credential-error.js";
import { withFallback } from "../../providers/with-fallback.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import { getHistory, getHistorySeries } from "../../providers/yahoo-finance.js";
import type { ProviderResult, ProviderResultOk } from "../../runtime/evidence.js";
import type { AgentTool } from "../../types/agent-tool.js";
import type { HistorySeries, OHLCV } from "../../types/market.js";

const DAILY_INTERVALS = new Set(["1d", "1wk", "1mo"]);
export const HISTORY_RANGES = [
  "1d",
  "5d",
  "1mo",
  "3mo",
  "6mo",
  "ytd",
  "1y",
  "2y",
  "5y",
  "10y",
  "max",
] as const;
export const HISTORY_INTERVALS = ["1m", "5m", "15m", "1h", "1d", "1wk", "1mo"] as const;

function lseFallbackEligible(interval: (typeof HISTORY_INTERVALS)[number]): boolean {
  return (
    toLseTimeframe(interval) !== undefined && !!getConfig().lseApiKey && !isOverSoftThreshold()
  );
}

export function hasIntradayHistoryFallback(interval: (typeof HISTORY_INTERVALS)[number]): boolean {
  return !DAILY_INTERVALS.has(interval) && lseFallbackEligible(interval);
}

/**
 * The venue a ticker's own exchange suffix names, for providers that report no
 * exchange. An unrecognised suffix is an unknown venue, never New York.
 */
function venueFromSymbol(symbol: string): QuoteVenue {
  const upper = symbol.toUpperCase();
  if (/\.(?:L|UK)$/.test(upper)) return { exchangeTimezone: "Europe/London" };
  if (upper.endsWith(".TO")) return { exchangeTimezone: "America/Toronto" };
  // A dot suffix may be a share class (BRK.B) or an exchange (7203.T): unknown.
  if (/^[A-Z0-9]+(?:-[A-Z])?$/.test(upper)) return US_LISTING;
  return UNKNOWN_VENUE;
}

async function credentialAsFailure<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ProviderCredentialError) {
      throw new Error(`${label} credential ${error.reason}`);
    }
    throw error;
  }
}

interface HistorySourceInfo {
  label: string;
  splitAdjusted: boolean;
}

const HISTORY_SOURCES = {
  // Yahoo chart `close` is split-adjusted.
  yahoo: { label: "Yahoo Finance", splitAdjusted: true },
  // TIME_SERIES_DAILY returns as-traded closes; a split shows up as a price jump.
  alphavantage: { label: "Alpha Vantage", splitAdjusted: false },
  // getLseCandles requests adjusted=1.
  lse: { label: "London Strategic Edge", splitAdjusted: true },
} as const satisfies Record<string, HistorySourceInfo>;

type HistoryProvider = keyof typeof HISTORY_SOURCES;

export interface HistoryFetchOptions {
  /** Use only sources whose closes are split-adjusted, as return math needs. */
  splitAdjusted?: boolean;
}

export async function fetchHistoryWithFallback(
  symbol: string,
  range: (typeof HISTORY_RANGES)[number],
  interval: (typeof HISTORY_INTERVALS)[number],
  options: HistoryFetchOptions = {},
): Promise<ProviderResult<OHLCV[]>> {
  return fetchHistoryChain(
    symbol,
    range,
    interval,
    options,
    () => getHistory(symbol, range, interval),
    (bars) => bars,
  );
}

/** History with the listing's exchange session, for judging how fresh it is. */
export async function fetchHistorySeriesWithFallback(
  symbol: string,
  range: (typeof HISTORY_RANGES)[number],
  interval: (typeof HISTORY_INTERVALS)[number],
  options: HistoryFetchOptions = {},
): Promise<ProviderResult<HistorySeries>> {
  return fetchHistoryChain(
    symbol,
    range,
    interval,
    options,
    () => getHistorySeries(symbol, range, interval),
    (bars, venue) => ({ bars, venue }),
  );
}

async function fetchHistoryChain<T>(
  symbol: string,
  range: (typeof HISTORY_RANGES)[number],
  interval: (typeof HISTORY_INTERVALS)[number],
  options: HistoryFetchOptions,
  yahoo: () => Promise<T>,
  fromBars: (bars: OHLCV[], venue: QuoteVenue) => T,
): Promise<ProviderResult<T>> {
  const apiKey = getConfig().alphaVantageApiKey;
  const lseTimeframe = toLseTimeframe(interval);
  const getLseHistory = async (timeframe: LseTimeframe): Promise<OHLCV[]> => {
    const start = historyRangeToStart(range);
    const rows = await credentialAsFailure("LSE", () =>
      getLseCandles(symbol, timeframe, {
        ...(start === undefined ? {} : { start }),
        order: "asc",
      }),
    );
    return rows.map((row) => {
      // Verified UTC from a live 2026-07-14 1h capture: naive 08:00–23:00 bars
      // match the 04:00–19:00 ET extended session. Treat naive values as UTC.
      const utcTimestamp = /(?:Z|[+-]\d{2}:\d{2})$/i.test(row.ts) ? row.ts : `${row.ts}Z`;
      const timestamp = Date.parse(utcTimestamp) / 1_000;
      return {
        date: row.ts.slice(0, 10),
        ...(Number.isFinite(timestamp) ? { timestamp } : {}),
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      };
    });
  };

  const entries: { provider: HistoryProvider; fn: () => Promise<T> }[] = [
    { provider: "yahoo", fn: yahoo },
  ];
  if (DAILY_INTERVALS.has(interval) && apiKey) {
    entries.push({
      provider: "alphavantage",
      // Alpha Vantage reports no exchange: the ticker's suffix names the venue.
      fn: async () =>
        fromBars(
          await credentialAsFailure("Alpha Vantage", () => getDailyHistory(symbol, apiKey, range)),
          venueFromSymbol(symbol),
        ),
    });
  }
  if (lseTimeframe !== undefined && lseFallbackEligible(interval)) {
    // London Strategic Edge serves US, London and Toronto listings by suffix.
    entries.push({
      provider: "lse",
      fn: async () => fromBars(await getLseHistory(lseTimeframe), venueFromSymbol(symbol)),
    });
  }
  const usable = options.splitAdjusted
    ? entries.filter((entry) => HISTORY_SOURCES[entry.provider].splitAdjusted)
    : entries;
  return usable.length === 1
    ? wrapProvider(usable[0].provider, usable[0].fn)
    : withFallback(usable);
}

export interface HistorySource {
  provider: string;
  label: string;
  caveats: string[];
}

export function describeHistorySource(result: ProviderResultOk<OHLCV[]>): HistorySource {
  const provider = result.provider ?? "unknown";
  const source: HistorySourceInfo | undefined = Object.hasOwn(HISTORY_SOURCES, provider)
    ? HISTORY_SOURCES[provider as HistoryProvider]
    : undefined;
  const caveats = result.stale
    ? [`Stale cache from ${result.timestamp}; live ${provider} history was unavailable.`]
    : [];
  return { provider, label: source?.label ?? provider, caveats };
}

type HistoryRange = (typeof HISTORY_RANGES)[number];

/** Goes back whole months; a day the target month lacks becomes its last day. */
function subtractMonths(date: Date, months: number): void {
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() - months);
  // 31 March minus a month lands on "31 February", which rolls into March.
  if (date.getUTCDate() !== day) date.setUTCDate(0);
}

export function historyRangeToStart(range: HistoryRange, now = new Date()): string | undefined {
  if (range === "max") return undefined;

  const start = new Date(now);
  switch (range) {
    case "1d":
      start.setUTCDate(start.getUTCDate() - 1);
      break;
    case "5d":
      start.setUTCDate(start.getUTCDate() - 5);
      break;
    case "1mo":
      subtractMonths(start, 1);
      break;
    case "3mo":
      subtractMonths(start, 3);
      break;
    case "6mo":
      subtractMonths(start, 6);
      break;
    case "ytd":
      return `${start.getUTCFullYear()}-01-01`;
    case "1y":
      subtractMonths(start, 12);
      break;
    case "2y":
      subtractMonths(start, 24);
      break;
    case "5y":
      subtractMonths(start, 60);
      break;
    case "10y":
      subtractMonths(start, 120);
      break;
  }
  return start.toISOString().slice(0, 10);
}

const params = Type.Object({
  symbol: Type.String({ description: "Stock ticker symbol (e.g. AAPL, MSFT)" }),
  range: Type.Optional(
    Type.Union(
      HISTORY_RANGES.map((range) => Type.Literal(range)),
      {
        description: "Time range: 1d, 5d, 1mo, 3mo, 6mo, ytd, 1y, 2y, 5y, 10y, max. Default: 6mo",
      },
    ),
  ),
  interval: Type.Optional(
    Type.Union(
      HISTORY_INTERVALS.map((interval) => Type.Literal(interval)),
      {
        description: "Data interval: 1m, 5m, 15m, 1h, 1d, 1wk, 1mo. Default: 1d",
      },
    ),
  ),
});

export interface StaleStockHistoryDetails {
  bars: OHLCV[];
  provider?: string;
  providerTimestamp: string;
  stale: true;
  freshness: FreshnessStamp;
}

export const stockHistoryTool: AgentTool<typeof params, OHLCV[] | StaleStockHistoryDetails> = {
  name: "get_stock_history",
  label: "Stock History",
  description: "Get historical OHLCV (open, high, low, close, volume) data for a stock",
  parameters: params,
  async execute(_toolCallId, args) {
    const symbol = args.symbol.toUpperCase();
    const range = args.range ?? "6mo";
    const interval = args.interval ?? "1d";
    const fetched = await fetchHistorySeriesWithFallback(symbol, range, interval);
    const result = fetched.status === "ok" ? { ...fetched, data: fetched.data.bars } : fetched;

    if (result.status === "unavailable") {
      const intradayNote =
        !DAILY_INTERVALS.has(interval) && !hasIntradayHistoryFallback(interval)
          ? ` No alternate source for ${interval} data.`
          : "";
      return {
        content: [
          {
            type: "text",
            text: `⚠ Stock history unavailable for ${symbol} (${result.reason}).${intradayNote}`,
          },
        ],
        details: [],
      };
    }
    const bars = result.data;
    const freshness = buildFreshnessStamp({
      asOf: bars.at(-1)?.timestamp ?? bars.at(-1)?.date,
      stale: result.stale,
      cached: result.cached,
      cachedAt: result.stale ? result.timestamp : undefined,
      venue: fetched.status === "ok" ? fetched.data.venue : UNKNOWN_VENUE,
    });

    const summary = [
      `${symbol} — ${bars.length} bars (${range}, ${interval})`,
      `Period: ${bars[0]?.date} to ${bars[bars.length - 1]?.date}`,
      ...(result.stale ? [`Data status: Stale cache. ${formatAsOfLine(freshness)}`] : []),
    ];

    // Include last 10 bars as sample
    const recent = bars.slice(-10);
    const table = recent
      .map(
        (b) =>
          `${b.date} | O:${b.open.toFixed(2)} H:${b.high.toFixed(2)} L:${b.low.toFixed(2)} C:${b.close.toFixed(2)} V:${b.volume.toLocaleString()}`,
      )
      .join("\n");

    const text = [...summary, "", "Recent bars:", table].join("\n");
    return {
      content: [{ type: "text", text }],
      details: result.stale
        ? {
            bars,
            provider: result.provider,
            providerTimestamp: result.timestamp,
            stale: true,
            freshness,
          }
        : bars,
    };
  },
};
