import { localDateTimeParts } from "../infra/market-calendar.js";
import { normalizeCurrencyUnit } from "./currency-unit.js";

export interface FxLeg {
  provider: string;
  requestedSymbol: string;
  returnedSymbol: string;
  rawUnit: string;
  source: string;
  target: string;
  rate: number;
  observedAt: number;
  fetchedAt: number;
  cacheStatus: "fresh" | "cached" | "stale";
  marketState: string | null;
}
export type FxResult =
  | { status: "unavailable"; source: string; target: string; provider?: string; reason: string }
  | {
      status: "ok";
      source: string;
      target: string;
      rate: number;
      method: "identity" | "direct" | "inverse" | "usd_cross";
      legs: readonly FxLeg[];
      observedAt: number | null;
      lastSession: boolean;
    };

/** Canonical USD legs, with conservative observation eligibility. */
export function resolveFx(
  source: string,
  target: string,
  observations: FxLeg | readonly FxLeg[] | null,
  now: number,
): FxResult {
  const unavailable = (reason: string): FxResult => ({
    status: "unavailable",
    source,
    target,
    reason,
  });
  if (!Number.isFinite(now)) return unavailable("invalid_clock");
  if (source === target && normalizeCurrencyUnit(source)?.scale === 1) {
    return {
      status: "ok",
      source,
      target,
      rate: 1,
      method: "identity",
      legs: [],
      observedAt: null,
      lastSession: false,
    };
  }
  if (!["USD", "EUR", "GBP"].includes(source) || !["USD", "EUR", "GBP"].includes(target))
    return unavailable("unsupported_currency");
  const supplied =
    observations === null
      ? []
      : Array.isArray(observations)
        ? observations
        : [observations as FxLeg];
  const required = [source, target].filter((currency) => currency !== "USD");
  const weekendClose = fxWeekendCloseAt(now);
  // Yahoo FX states no market state; the FX calendar decides when its last close stands.
  const closed = (leg: FxLeg) =>
    leg.marketState === "CLOSED" || (leg.marketState === null && weekendClose !== null);
  const legs: FxLeg[] = [];
  for (const currency of required) {
    const leg = supplied.find((item) => item.source === currency);
    if (!leg) return unavailable("missing_fx");
    const symbol = `${currency}USD=X`;
    if (
      leg.provider !== "yahoo" ||
      leg.requestedSymbol !== symbol ||
      leg.returnedSymbol !== symbol ||
      leg.rawUnit !== "USD" ||
      leg.target !== "USD"
    )
      return unavailable("invalid_fx_metadata");
    if (!Number.isFinite(leg.rate) || leg.rate <= 0) return unavailable("invalid_fx_rate");
    if (leg.cacheStatus === "stale") return unavailable("stale_fx_cache");
    if (!Number.isFinite(leg.observedAt) || !Number.isFinite(leg.fetchedAt))
      return unavailable("missing_fx_timestamp");
    const oldest =
      leg.marketState === "CLOSED"
        ? now - 72 * 3600000
        : closed(leg) && weekendClose !== null
          ? weekendClose - 15 * 60000
          : now - 15 * 60000;
    if (leg.observedAt - now > 60000 || leg.observedAt < oldest)
      return unavailable("stale_fx_observation");
    legs.push(leg);
  }
  if (legs.length === 2) {
    if (Math.abs(legs[0]!.observedAt - legs[1]!.observedAt) > 300000)
      return unavailable("inconsistent_fx_times");
    if (closed(legs[0]!) !== closed(legs[1]!)) return unavailable("inconsistent_fx_sessions");
  }
  const usdRate = (currency: string) =>
    currency === "USD" ? 1 : legs.find((leg) => leg.source === currency)!.rate;
  const rate = usdRate(source) / usdRate(target);
  if (!Number.isFinite(rate) || rate <= 0) return unavailable("invalid_fx_rate");
  return {
    status: "ok",
    source,
    target,
    rate,
    method: legs.length === 2 ? "usd_cross" : source === "USD" ? "inverse" : "direct",
    legs,
    observedAt: Math.min(...legs.map((leg) => leg.observedAt)),
    lastSession: legs.every(closed),
  };
}

const FX_CLOSE_MINUTES = 17 * 60;

/**
 * FX trades from Sunday 17:00 to Friday 17:00 New York time. While it is shut,
 * returns that Friday's close time; otherwise null.
 */
export function fxWeekendCloseAt(now: number): number | null {
  const local = localDateTimeParts(new Date(now), "America/New_York");
  const minute = local.minutesSinceMidnight;
  let sinceClose: number;
  if (local.weekday === "Fri" && minute >= FX_CLOSE_MINUTES) sinceClose = minute - FX_CLOSE_MINUTES;
  else if (local.weekday === "Sat") sinceClose = 1440 - FX_CLOSE_MINUTES + minute;
  else if (local.weekday === "Sun" && minute < FX_CLOSE_MINUTES)
    sinceClose = 2 * 1440 - FX_CLOSE_MINUTES + minute;
  else return null;
  const close = Math.floor(now / 60000) * 60000 - sinceClose * 60000;
  // A Sunday DST change shifts wall-clock minutes by an hour; re-anchor on Friday 17:00.
  const drift =
    FX_CLOSE_MINUTES - localDateTimeParts(new Date(close), "America/New_York").minutesSinceMidnight;
  return close + drift * 60000;
}
