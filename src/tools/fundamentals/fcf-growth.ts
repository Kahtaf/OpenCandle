import type { FinancialStatement } from "../../types/fundamentals.js";
import { formatLargeMoney } from "../formatting.js";

/** Used only when the statements hold no growth history. */
const DEFAULT_GROWTH = 0.1;
const GROWTH_FLOOR = 0.02;
const GROWTH_CAP = 0.15;
const MAX_SPAN_YEARS = 5;
const DAYS_PER_YEAR = 365.25;
/** 52/53-week fiscal years end up to about a week apart; quarters are 90 days apart. */
const FISCAL_YEAR_END_DRIFT_DAYS = 20;

export interface GrowthBasis {
  /** Growth in the first projected year; only a supplied rate also holds for the later ones. */
  rate: number;
  source: "history" | "default" | "supplied";
  /** How the rate was derived, for the reader. */
  note: string;
  warnings: string[];
}

/**
 * Yearly growth rates moving in equal steps from `start` in year 1 to `end` in
 * the last year. A single year keeps `start`, since `end` applies right after it.
 */
export function fadedGrowthPath(start: number, end: number, years: number): number[] {
  return Array.from({ length: years }, (_, index) =>
    index === 0 ? start : start + ((end - start) * index) / (years - 1),
  );
}

/**
 * Starting growth for the forecast from the statement history: the compound annual
 * rate from the oldest year with positive free cash flow to the latest, over at
 * most five years, held between the floor and the cap. A compound rate needs
 * two positive ends, so without them the default is used and flagged.
 *
 * Statements do not say which period they cover, so only those ending a whole
 * number of years before the latest count; quarterly rows fall between.
 */
export function estimateFcfGrowth(statements: readonly FinancialStatement[]): GrowthBasis {
  const [latest, ...earlier] = [...statements].sort((a, b) =>
    b.fiscalDate.localeCompare(a.fiscalDate),
  );
  const latestFcf = latest?.freeCashFlow;
  if (!latest || latestFcf == null || latestFcf <= 0) {
    return defaultGrowth("the latest year has no positive free cash flow");
  }

  const years = new Map<number, FinancialStatement>();
  for (const statement of earlier) {
    if (statement.currency !== latest.currency) continue;
    const age = wholeYearsBetween(statement.fiscalDate, latest.fiscalDate);
    if (age !== undefined && age <= MAX_SPAN_YEARS && !years.has(age)) years.set(age, statement);
  }
  if (years.size === 0) return defaultGrowth("there is no earlier annual statement to compare");

  const span = Math.max(
    0,
    ...[...years].filter(([, { freeCashFlow }]) => (freeCashFlow ?? 0) > 0).map(([age]) => age),
  );
  const start = years.get(span);
  if (!start || start.freeCashFlow == null) {
    return defaultGrowth("no earlier year has positive free cash flow");
  }

  const measured = (latestFcf / start.freeCashFlow) ** (1 / span) - 1;
  const rate = Math.max(GROWTH_FLOOR, Math.min(GROWTH_CAP, measured));
  const limit =
    rate === measured
      ? ""
      : `; the measured ${signedPercent(measured)} a year is replaced by the ${
          measured > GROWTH_CAP ? `${percent(GROWTH_CAP)} cap` : `${percent(GROWTH_FLOOR)} floor`
        }`;
  const end = (statement: FinancialStatement, fcf: number) =>
    `${formatLargeMoney(fcf, statement.currency)} (fiscal year ended ${statement.fiscalDate})`;
  return {
    rate,
    source: "history",
    note: `compound annual rate of free cash flow over ${span} ${span === 1 ? "year" : "years"}, from ${end(start, start.freeCashFlow)} to ${end(latest, latestFcf)}${limit}`,
    warnings: [...declineWarnings(measured), ...historyWarnings(years, span, latest)],
  };
}

function declineWarnings(measured: number): string[] {
  if (measured >= 0) return [];
  return [
    `Free cash flow fell ${(-measured * 100).toFixed(1)}% a year over this history, but the forecast has it growing from year 1. If the decline continues, the company is worth less than this DCF shows; a negative growth_rate tests that case.`,
  ];
}

/** Years the two-ended rate does not show: losses, unreported figures and missing statements. */
function historyWarnings(
  years: ReadonlyMap<number, FinancialStatement>,
  span: number,
  latest: FinancialStatement,
): string[] {
  const losses = [...years.values()]
    .filter(({ freeCashFlow }) => freeCashFlow != null && freeCashFlow <= 0)
    .map(({ fiscalDate }) => fiscalDate)
    .sort();
  const latestYear = Number(latest.fiscalDate.slice(0, 4));
  const unknown: number[] = [];
  for (let age = span - 1; age > 0; age--) {
    if (years.get(age)?.freeCashFlow == null) unknown.push(latestYear - age);
  }
  return [
    ...(losses.length > 0
      ? [
          `Free cash flow for the fiscal year ended ${losses.join(", ")} was zero or negative. A compound rate cannot start from such a year or show it, so past growth was less steady than the growth rate suggests.`,
        ]
      : []),
    ...(unknown.length > 0
      ? [
          `No free cash flow was available for fiscal ${unknown.join(", ")}. The growth rate still spreads the change over all ${span} years.`,
        ]
      : []),
  ];
}

function defaultGrowth(reason: string): GrowthBasis {
  return {
    rate: DEFAULT_GROWTH,
    source: "default",
    note: `default, not measured from this company's history, because ${reason}`,
    warnings: [
      `The default ${percent(DEFAULT_GROWTH)} starting growth rate was used because ${reason}. It is not an estimate for this company; pass growth_rate to replace it.`,
    ],
  };
}

/** Whole years from `earlier` to `later`, or undefined when they do not share a fiscal year end. */
function wholeYearsBetween(earlier: string, later: string): number | undefined {
  const days = (Date.parse(later) - Date.parse(earlier)) / 86_400_000;
  const years = Math.round(days / DAYS_PER_YEAR);
  return years >= 1 && Math.abs(days - years * DAYS_PER_YEAR) <= FISCAL_YEAR_END_DRIFT_DAYS
    ? years
    : undefined;
}

function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(0)}%`;
}

function signedPercent(fraction: number): string {
  return `${fraction >= 0 ? "+" : ""}${(fraction * 100).toFixed(1)}%`;
}
