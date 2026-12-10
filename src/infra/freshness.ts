import {
  classifyMarketStatusAt,
  lastTradingDay,
  localDateTimeParts,
  type MarketSession,
} from "./market-calendar.js";

interface FreshnessFields {
  fetchedAt: string;
  cacheStatus: "live" | "cached" | "stale";
  cachedAt?: string;
  marketSession: MarketSession;
  dataDelayMs?: number;
  isStaleForSession: boolean;
}

/** The provider reported when its price was set. */
interface KnownMarketTimeStamp extends FreshnessFields {
  marketTime: "known";
  providerDataAt: string;
  providerDataDate?: string;
}

/** The provider reported no market time, so the price's age is unknown. */
interface UnknownMarketTimeStamp extends FreshnessFields {
  marketTime: "unknown";
  providerDataAt?: never;
  providerDataDate?: never;
}

export type FreshnessStamp = KnownMarketTimeStamp | UnknownMarketTimeStamp;

const NEW_YORK = "America/New_York";

/**
 * The listing exchange's own session data, as the provider reported it. With no
 * venue, or a New York one, the US calendar applies. A venue with no timezone
 * is a listing outside New York whose session data is unknown.
 */
export interface QuoteVenue {
  /** IANA timezone of the listing exchange, e.g. Europe/London. */
  exchangeTimezone?: string;
  /** The exchange's regular session for its current trading day, as ISO times. */
  regularSession?: { start: string; end: string };
  /** The provider's market state when the quote was fetched. */
  marketState?: "PRE" | "REGULAR" | "POST" | "CLOSED";
}

/** The venue a quote reports for itself; undefined when it reports no exchange timezone. */
export function quoteVenue(quote: {
  exchangeTimezone?: string;
  regularSession?: { start: string; end: string };
  marketState?: QuoteVenue["marketState"];
}): QuoteVenue | undefined {
  if (!quote.exchangeTimezone) return undefined;
  return {
    exchangeTimezone: quote.exchangeTimezone,
    regularSession: quote.regularSession,
    marketState: quote.marketState,
  };
}

interface VenueSession {
  session: MarketSession;
  /** True when the venue's data shows that today is a trading day there. */
  tradingToday: boolean;
}

export function buildFreshnessStamp(input: {
  asOf?: string | number | Date;
  cached?: boolean;
  stale?: boolean;
  cachedAt?: string;
  dataDelayMs?: number;
  now?: Date;
  assetClass?: "equity" | "crypto";
  venue?: QuoteVenue;
}): FreshnessStamp {
  const now = input.now ?? new Date();
  const parsedAsOf = normalizeAsOf(input.asOf);
  const cacheStatus = input.stale ? "stale" : input.cached ? "cached" : "live";
  const cachedAt = input.cachedAt ? normalizeDate(input.cachedAt)?.toISOString() : undefined;
  const timezone = input.venue?.exchangeTimezone;
  // Without the venue's timezone its local dates are unknown; UTC stands in for
  // date arithmetic only, never for session hours.
  const venueTimezone = input.venue ? (timezone ?? "UTC") : undefined;
  const venue =
    input.assetClass !== "crypto" && input.venue && venueTimezone && timezone !== NEW_YORK
      ? classifyVenueSession(now, venueTimezone, input.venue, cacheStatus)
      : undefined;
  const fields: FreshnessFields = {
    fetchedAt: now.toISOString(),
    cacheStatus,
    cachedAt,
    marketSession:
      input.assetClass === "crypto"
        ? "always_open"
        : (venue?.session ?? classifyMarketStatusAt(now)),
    dataDelayMs: input.dataDelayMs,
    isStaleForSession:
      input.assetClass === "crypto"
        ? isCryptoStale(parsedAsOf?.date, cachedAt, now, cacheStatus)
        : venue && venueTimezone
          ? isVenueStale(parsedAsOf, cacheStatus, now, venueTimezone, venue)
          : isEquityStale(parsedAsOf, cacheStatus, now),
  };
  if (!parsedAsOf) return { ...fields, marketTime: "unknown" };
  return {
    ...fields,
    marketTime: "known",
    providerDataAt: parsedAsOf.date.toISOString(),
    providerDataDate: parsedAsOf.dateOnly,
  };
}

export function formatAsOfLine(stamp: FreshnessStamp): string {
  if (stamp.marketTime === "known" && stamp.isStaleForSession) {
    const date = stamp.providerDataDate ?? formatEtDate(new Date(stamp.providerDataAt));
    const parenthetical = staleSessionParenthetical(stamp.marketSession);
    const cached = stamp.cachedAt
      ? ` Cached from ${formatEtDateTime(new Date(stamp.cachedAt))} ET.`
      : "";
    return `Last available price as of ${date}${parenthetical}. This is not a live quote.${cached}`;
  }

  if (stamp.cacheStatus === "stale" && stamp.cachedAt) {
    const notLive = stamp.isStaleForSession ? " This is not a live quote." : "";
    return `Using cached data from ${formatEtDateTime(new Date(stamp.cachedAt))} ET (provider unavailable).${notLive}`;
  }

  const delay =
    stamp.dataDelayMs === undefined
      ? undefined
      : `~${Math.round(stamp.dataDelayMs / 60_000)}m delayed`;
  if (stamp.marketTime === "unknown") {
    const typicalDelay = delay ? ` (typically ${delay})` : "";
    return `Price time unknown: the provider reported no market time${typicalDelay}, so this may not be a live price.`;
  }

  const asOf = stamp.providerDataDate ?? formatEtDateTime(new Date(stamp.providerDataAt));
  return `As of ${asOf} ET (${delay ?? marketSessionLabel(stamp.marketSession)}).`;
}

function normalizeAsOf(
  asOf: string | number | Date | undefined,
): { date: Date; dateOnly?: string } | undefined {
  if (asOf === undefined) return undefined;
  if (asOf instanceof Date) return Number.isNaN(asOf.getTime()) ? undefined : { date: asOf };
  if (typeof asOf === "number") {
    const milliseconds = asOf < 10_000_000_000 ? asOf * 1000 : asOf;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? undefined : { date };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    const date = new Date(`${asOf}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? undefined : { date, dateOnly: asOf };
  }
  const date = new Date(asOf);
  return Number.isNaN(date.getTime()) ? undefined : { date };
}

function normalizeDate(value: string): Date | undefined {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function isEquityStale(
  parsedAsOf: { date: Date; dateOnly?: string } | undefined,
  cacheStatus: FreshnessStamp["cacheStatus"],
  now: Date,
): boolean {
  if (!parsedAsOf) return cacheStatus === "stale";
  const localNow = localDateTimeParts(now, "America/New_York");
  const providerTradingDate =
    parsedAsOf.dateOnly ?? localDateTimeParts(parsedAsOf.date, "America/New_York").date;
  const marketSession = classifyMarketStatusAt(now);
  const requiredTradingDate =
    marketSession === "open" ||
    marketSession === "after_close" ||
    marketSession === "closed_after_hours"
      ? localNow.date
      : lastTradingDay(localNow.date);
  return providerTradingDate < requiredTradingDate;
}

/**
 * Classify a non-New York listing from its own exchange data. Without that
 * data the session is unknown: New York hours never stand in for it.
 */
function classifyVenueSession(
  now: Date,
  timezone: string,
  venue: QuoteVenue,
  cacheStatus: FreshnessStamp["cacheStatus"],
): VenueSession {
  // A stale cache's market state describes some earlier moment, not now.
  const marketState = cacheStatus === "stale" ? undefined : venue.marketState;
  const today = localDateTimeParts(now, timezone).date;
  const start = venue.regularSession ? normalizeDate(venue.regularSession.start) : undefined;
  const end = venue.regularSession ? normalizeDate(venue.regularSession.end) : undefined;
  if (start && end && localDateTimeParts(start, timezone).date === today) {
    if (marketState === "CLOSED" && now >= start && now < end) {
      return { session: "closed_after_hours", tradingToday: false };
    }
    if (now < start) return { session: "pre_market", tradingToday: true };
    if (now < end) return { session: "open", tradingToday: true };
    return { session: "closed_after_hours", tradingToday: true };
  }
  switch (marketState) {
    case "REGULAR":
      return { session: "open", tradingToday: true };
    case "POST":
      return { session: "after_close", tradingToday: true };
    case "PRE":
      return { session: "pre_market", tradingToday: true };
    case "CLOSED":
      return { session: "closed_after_hours", tradingToday: false };
    default:
      return { session: "unknown", tradingToday: false };
  }
}

/**
 * Once the venue's own session has opened today, an earlier day's price is
 * stale. Otherwise the last weekday's close is the latest price expected; the
 * venue's holidays are not modelled.
 */
function isVenueStale(
  parsedAsOf: { date: Date; dateOnly?: string } | undefined,
  cacheStatus: FreshnessStamp["cacheStatus"],
  now: Date,
  timezone: string,
  venue: VenueSession,
): boolean {
  if (!parsedAsOf) return cacheStatus === "stale";
  const today = localDateTimeParts(now, timezone).date;
  const providerDate = parsedAsOf.dateOnly ?? localDateTimeParts(parsedAsOf.date, timezone).date;
  const sessionStarted =
    venue.tradingToday &&
    (venue.session === "open" ||
      venue.session === "after_close" ||
      venue.session === "closed_after_hours");
  return providerDate < (sessionStarted ? today : previousWeekday(today));
}

function previousWeekday(localDate: string): string {
  const cursor = new Date(`${localDate}T00:00:00.000Z`);
  do {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  } while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6);
  return cursor.toISOString().slice(0, 10);
}

function isCryptoStale(
  providerDate: Date | undefined,
  cachedAt: string | undefined,
  now: Date,
  cacheStatus: FreshnessStamp["cacheStatus"],
): boolean {
  const reference =
    providerDate ?? (cacheStatus === "stale" && cachedAt ? new Date(cachedAt) : undefined);
  if (!reference) return cacheStatus === "stale";
  return now.getTime() - reference.getTime() > 15 * 60_000;
}

function formatEtDate(date: Date): string {
  return localDateTimeParts(date, "America/New_York").date;
}

function formatEtDateTime(date: Date): string {
  const parts = localDateTimeParts(date, "America/New_York");
  return `${parts.date} ${parts.time}`;
}

function staleSessionParenthetical(marketSession: MarketSession): string {
  if (marketSession === "closed_weekend") return " (market closed — weekend)";
  if (marketSession === "closed_holiday") return " (market closed — holiday)";
  return "";
}

function marketSessionLabel(marketSession: MarketSession): string {
  switch (marketSession) {
    case "open":
      return "market open";
    case "pre_market":
      return "pre-market";
    case "closed_weekend":
      return "market closed — weekend";
    case "closed_holiday":
      return "market closed — holiday";
    case "after_close":
      return "after close";
    case "closed_after_hours":
      return "market closed";
    case "always_open":
      return "24/7 market";
    case "unknown":
      return "market session unknown";
  }
}
