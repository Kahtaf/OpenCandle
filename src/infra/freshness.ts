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
  /**
   * Set for a listing outside New York: its exchange timezone, or null when
   * that is unknown. A market date is then the listing's own date, not ET's.
   */
  exchangeTimezone?: string | null;
  /** The listing's market has just opened and its delayed feed still shows the last close. */
  awaitingFirstTrade?: true;
}

/** The provider reported when its price was set. */
interface KnownMarketTimeStamp extends FreshnessFields {
  marketTime: "known";
  providerDataAt: string;
  providerDataDate?: string;
}

/**
 * The price's age is unknown: the provider reported no market time, or one in
 * the future (`futureMarketTime`), which cannot be the time of a real trade.
 */
interface UnknownMarketTimeStamp extends FreshnessFields {
  marketTime: "unknown";
  futureMarketTime?: true;
  providerDataAt?: never;
  providerDataDate?: never;
}

export type FreshnessStamp = KnownMarketTimeStamp | UnknownMarketTimeStamp;

const NEW_YORK = "America/New_York";
/** Exchanges on the US holiday calendar and regular hours; Cboe indices such as ^VIX state Chicago. */
const US_TIMEZONES = new Set([NEW_YORK, "America/Chicago"]);
/** Clock skew allowed before a market time counts as in the future. */
const FUTURE_TOLERANCE_MS = 60_000;
/** How long after a foreign open a 15-20 minute delayed feed may still show the last close. */
const OPENING_DELAY_MINUTES = 30;
/** No major exchange stays shut longer: a Lunar New Year or Golden Week close is 11 days old. */
const LONGEST_CLOSURE_DAYS = 11;
/**
 * Weekdays the last close may skip once Yahoo reports today's session and no
 * longer dates the one before it: Christmas, Easter and New Year skip two.
 */
const MAX_SKIPPED_WEEKDAYS = 2;

/**
 * The listing exchange's own session data, as the provider reported it. A New
 * York or Chicago timezone applies the US calendar. A venue with no timezone is a listing
 * outside New York whose session data is unknown: New York hours never stand
 * in for it.
 */
export interface QuoteVenue {
  /** IANA timezone of the listing exchange, e.g. Europe/London. */
  exchangeTimezone?: string;
  /** The exchange's regular session for its current trading day, as ISO times. */
  regularSession?: { start: string; end: string };
  /** The provider's market state when the quote was fetched. */
  marketState?: "PRE" | "REGULAR" | "POST" | "CLOSED";
}

/** A New York listing: the US calendar applies. */
export const US_LISTING: QuoteVenue = Object.freeze({ exchangeTimezone: NEW_YORK });

/** A listing whose exchange and session are unknown. */
export const UNKNOWN_VENUE: QuoteVenue = Object.freeze({});

/**
 * The venue a quote reports for itself. With no exchange timezone, a quote in a
 * currency other than dollars is a listing of unknown session; a dollar quote,
 * or one with no currency, keeps the US calendar.
 */
export function quoteVenue(quote: {
  exchangeTimezone?: string;
  regularSession?: { start: string; end: string };
  marketState?: QuoteVenue["marketState"];
  currency?: string | null;
}): QuoteVenue {
  if (quote.exchangeTimezone) {
    return {
      exchangeTimezone: quote.exchangeTimezone,
      regularSession: quote.regularSession,
      marketState: quote.marketState,
    };
  }
  if (quote.currency && quote.currency.toUpperCase() !== "USD") {
    return quote.marketState ? { marketState: quote.marketState } : UNKNOWN_VENUE;
  }
  return US_LISTING;
}

interface VenueSession {
  session: MarketSession;
  /** True when the venue's data shows that today is a trading day there. */
  tradingToday: boolean;
  /** The regular session the provider last reported, which may be an earlier day's. */
  reported?: { date: string; openMinutes: number };
}

interface FreshnessInputBase {
  asOf?: string | number | Date;
  cached?: boolean;
  stale?: boolean;
  cachedAt?: string;
  dataDelayMs?: number;
  now?: Date;
}

/**
 * An equity's session is its listing exchange's, so every equity stamp names
 * its venue: `US_LISTING`, the quote's own (`quoteVenue`), or `UNKNOWN_VENUE`.
 * Crypto trades around the clock, so any venue is ignored.
 */
export type FreshnessInput =
  | (FreshnessInputBase & { assetClass?: "equity"; venue: QuoteVenue })
  | (FreshnessInputBase & { assetClass: "crypto"; venue?: QuoteVenue });

export function buildFreshnessStamp(input: FreshnessInput): FreshnessStamp {
  const now = input.now ?? new Date();
  const cacheStatus = input.stale ? "stale" : input.cached ? "cached" : "live";
  const cachedAt = input.cachedAt ? normalizeDate(input.cachedAt)?.toISOString() : undefined;
  // An untyped caller with no venue gets an unknown session, never New York's.
  const equityVenue = input.assetClass === "crypto" ? undefined : (input.venue ?? UNKNOWN_VENUE);
  const outsideNewYork =
    equityVenue && !US_TIMEZONES.has(equityVenue.exchangeTimezone ?? "") ? equityVenue : undefined;
  const timezone = outsideNewYork ? (outsideNewYork.exchangeTimezone ?? null) : undefined;
  // Without the venue's timezone its local dates are unknown; UTC stands in for
  // date arithmetic only, never for session hours.
  const localTimezone = timezone === undefined ? NEW_YORK : (timezone ?? "UTC");
  const rawAsOf = normalizeAsOf(input.asOf);
  const futureMarketTime =
    rawAsOf !== undefined && isFutureMarketTime(rawAsOf, now, localTimezone, timezone === null);
  const parsedAsOf = futureMarketTime ? undefined : rawAsOf;
  const venue = outsideNewYork
    ? classifyVenueSession(now, localTimezone, outsideNewYork, cacheStatus)
    : undefined;
  const venueAge = venue ? venuePriceAge(parsedAsOf, cacheStatus, now, localTimezone, venue) : null;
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
        : venueAge
          ? venueAge === "stale"
          : isEquityStale(parsedAsOf, cacheStatus, now),
    ...(timezone === undefined ? {} : { exchangeTimezone: timezone }),
    ...(venueAge === "awaiting_first_trade" ? { awaitingFirstTrade: true as const } : {}),
  };
  if (!parsedAsOf) {
    return {
      ...fields,
      marketTime: "unknown",
      ...(futureMarketTime ? { futureMarketTime: true as const } : {}),
    };
  }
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
    if (stamp.futureMarketTime) {
      return "Price time unknown: the provider reported a market time in the future, so this may not be a live price.";
    }
    const typicalDelay = delay ? ` (typically ${delay})` : "";
    return `Price time unknown: the provider reported no market time${typicalDelay}, so this may not be a live price.`;
  }

  // A market date outside New York is the listing's own date, not an ET date.
  const asOf = stamp.providerDataDate
    ? stamp.exchangeTimezone === undefined
      ? `${stamp.providerDataDate} ET`
      : stamp.providerDataDate
    : `${formatEtDateTime(new Date(stamp.providerDataAt))} ET`;
  if (stamp.awaitingFirstTrade) {
    return `As of ${asOf} (last close; the market has just opened and today's delayed price is not in yet).`;
  }
  return `As of ${asOf} (${delay ?? marketSessionLabel(stamp.marketSession)}).`;
}

/**
 * A market time later than now cannot be when a real trade happened. A market
 * date is in the future once it passes the listing's own date; with that
 * date unknown, one day past UTC is allowed, since UTC+14 is a day ahead.
 */
function isFutureMarketTime(
  asOf: { date: Date; dateOnly?: string },
  now: Date,
  timezone: string,
  timezoneUnknown: boolean,
): boolean {
  if (!asOf.dateOnly) return asOf.date.getTime() > now.getTime() + FUTURE_TOLERANCE_MS;
  const today = localDateTimeParts(now, timezone).date;
  const latest = timezoneUnknown ? nextDay(today) : today;
  return asOf.dateOnly > latest;
}

function nextDay(localDate: string): string {
  const cursor = new Date(`${localDate}T00:00:00.000Z`);
  cursor.setUTCDate(cursor.getUTCDate() + 1);
  return cursor.toISOString().slice(0, 10);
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
  const opening = start ? localDateTimeParts(start, timezone) : undefined;
  const reported = opening
    ? { date: opening.date, openMinutes: opening.minutesSinceMidnight }
    : undefined;
  if (start && end && reported?.date === today) {
    if (marketState === "CLOSED" && now >= start && now < end) {
      return { session: "closed_after_hours", tradingToday: false, reported };
    }
    if (now < start) return { session: "pre_market", tradingToday: true, reported };
    if (now < end) return { session: "open", tradingToday: true, reported };
    return { session: "closed_after_hours", tradingToday: true, reported };
  }
  switch (marketState) {
    case "REGULAR":
      return { session: "open", tradingToday: true, reported };
    case "POST":
      return { session: "after_close", tradingToday: true, reported };
    case "PRE":
      return { session: "pre_market", tradingToday: true, reported };
    case "CLOSED":
      return { session: "closed_after_hours", tradingToday: false, reported };
    default:
      return { session: "unknown", tradingToday: false, reported };
  }
}

/**
 * Once the venue's own session has opened today, an earlier day's price is
 * stale, after a short allowance for a delayed feed. While it is shut, its last
 * close is the latest price there is. That close is dated by the exchange, not
 * by a calendar: Yahoo keeps reporting the last real session through a holiday,
 * so a price older than that session is stale however few days have passed.
 */
function venuePriceAge(
  parsedAsOf: { date: Date; dateOnly?: string } | undefined,
  cacheStatus: FreshnessStamp["cacheStatus"],
  now: Date,
  timezone: string,
  { session, tradingToday, reported }: VenueSession,
): "current" | "awaiting_first_trade" | "stale" {
  if (!parsedAsOf) return cacheStatus === "stale" ? "stale" : "current";
  const local = localDateTimeParts(now, timezone);
  const providerDate = parsedAsOf.dateOnly ?? localDateTimeParts(parsedAsOf.date, timezone).date;
  if (providerDate >= local.date) return "current";
  // A dead quote can freeze its own session data with it.
  const ageDays = (Date.parse(local.date) - Date.parse(providerDate)) / 86_400_000;
  if (ageDays > LONGEST_CLOSURE_DAYS) return "stale";
  // With no session reported, the last weekday's close is the latest price expected.
  const lastSession = reported?.date ?? previousWeekday(local.date);
  if (lastSession < local.date && providerDate < lastSession) return "stale";
  if (tradingToday && weekdaysBetween(providerDate, local.date) > MAX_SKIPPED_WEEKDAYS) {
    return "stale";
  }
  if (!tradingToday || session === "pre_market") return "current";
  const sinceOpen = reported ? local.minutesSinceMidnight - reported.openMinutes : Infinity;
  return session === "open" && sinceOpen >= 0 && sinceOpen < OPENING_DELAY_MINUTES
    ? "awaiting_first_trade"
    : "stale";
}

/** Weekdays strictly between two local dates. */
function weekdaysBetween(from: string, to: string): number {
  let count = 0;
  for (let date = previousWeekday(to); date > from; date = previousWeekday(date)) count++;
  return count;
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
