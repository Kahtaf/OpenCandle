/**
 * Option-expiry horizons as people write them: "6 weeks out", "3-4 weeks",
 * "in 45 days", "two months", "30-45 DTE". One grammar reads the router's hint
 * and the user's own text; in the text a span counts as the expiry only when
 * its words tie it to an option contract or an expiry.
 */

const UNITS = "one two three four five six seven eight nine".split(" ");
const TEENS =
  "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

const COUNT = `\\d{1,4}(?:\\.\\d+)?|(?:${TENS.join("|")})(?:[\\s-](?:${UNITS.join("|")}))?|${[...TEENS, ...UNITS].join("|")}|(?:a\\s+)?couple(?:\\s+of)?|(?:a\\s+)?few`;
const UNIT = "days?|dte|d|weeks?|wks?|w|months?|mos?";
const CAP =
  "within|up\\s+to|no\\s+more\\s+than|at\\s+most|max(?:imum)?(?:\\s+of)?|under|less\\s+than|(?:in|within|during)\\s+the\\s+next";
const FLOOR = "at\\s+least|no\\s+less\\s+than|more\\s+than|over|min(?:imum)?(?:\\s+of)?";

/** Groups: cap, floor, first count, "+", first unit, second count, unit. */
const SPAN = new RegExp(
  `(?<![\\w.$%-])(?:(${CAP})\\s+|(${FLOOR})\\s+)?(${COUNT})(?:(\\+)|(?:[\\s-]*(${UNIT}))?(?:\\s*-\\s*|[\\s-]+(?:to|or|and)[\\s-]+)(${COUNT}))?[\\s-]*(${UNIT})(?![\\w%])`,
  "g",
);

function countValue(raw: string): number {
  if (/couple/.test(raw)) return 2;
  if (/few/.test(raw)) return 3;
  if (/^\d/.test(raw)) return Number(raw);
  return raw
    .split(/[\s-]+/)
    .reduce(
      (sum, word) =>
        sum +
        (UNITS.indexOf(word) + 1 ||
          (TEENS.includes(word) ? TEENS.indexOf(word) + 10 : (TENS.indexOf(word) + 2) * 10)),
      0,
    );
}

function unitDays(unit: string): number {
  if (unit.startsWith("d")) return 1;
  return unit.startsWith("w") ? 7 : 30;
}

/**
 * The days a span covers. A range or a limit is used as stated. A single count
 * gets the distance to the next listed expiry either side: a week, or half a
 * month from two months out, where many symbols list monthly expiries only.
 * One or two weeks and one month keep the windows "weekly" and "monthly" have.
 */
function spanWindow(match: RegExpMatchArray): string {
  const [, cap, floor, first, plus, firstUnit, second, unit] = match;
  const days = unitDays(unit);
  const start = countValue(first) * (firstUnit ? unitDays(firstUnit) : days);
  const end = second === undefined ? start : countValue(second) * days;
  const [low, high] = [Math.min(start, end), Math.max(start, end)];
  if (cap) return `0-${Math.round(high)} days`;
  if (floor || plus) return `${Math.round(low)}+ days`;
  if (low !== high) return `${Math.round(low)}-${Math.round(high)} days`;
  if (days === 7 && low <= 14) return "7-14 days";
  if (days === 30 && low === 30) return "25-45 days";
  const slack = days === 30 || low >= 60 ? 15 : 7;
  return `${Math.max(0, Math.round(low - slack))}-${Math.round(low + slack)} days`;
}

/** Lowercase with one kind of dash; every replacement keeps the length, so indexes still fit. */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[–—]/g, "-").replace(/’/g, "'");
}

/** Whether a hint is a window in days, which only a counted span produces. */
export function isDayWindow(hint: string | undefined): hint is string {
  return hint !== undefined && /^\d+(?:-\d+|\+) days$/.test(hint);
}

/** The window of the first counted span in a router value ("3-4 weeks out", "6_weeks", "6mo"). */
export function countedWindow(value: string): string | undefined {
  const [match] = normalize(value).replace(/_/g, " ").matchAll(SPAN);
  return match && spanWindow(match);
}

const OPTION_WORD =
  /^(?:calls?|puts?|options?|contracts?|leaps?|spreads?|straddles?|strangles?|collars?|condors?|expir\w*|dte|dated|strikes?)$/;
const CONTRACT_ADJECTIVE =
  /^(?:covered|protective|married|cash-secured|naked|bullish|bearish|long|short|atm|otm|itm|cheap|liquid)$/;
/** Words that may stand between an option word and its expiry: "calls on NVDA expiring in about". */
const LINK_WORD =
  /^(?:that|which|are|is|with|at|of|for|in|on|around|about|roughly|approximately|approx|~|the|a|an|to|out|between|from|over|next|coming|lasting|good|,)$/;
const EVENT_WORD =
  /^(?:earnings|reports?|reporting|results|fomc|cpi|meeting|event|catalyst|launch|split|decision|dividend)$/;
const HELD_WORD =
  /^(?:my|own|owned|hold|holding|have|had|existing|current|bought|sold|expired|roll|rolling|i've)$/;
const NEGATION =
  /\b(?:don't|do\s+not|not|no|never|avoid|exclude|excluding|without|rather\s+than|instead\s+of)\b/;

interface Token {
  text: string;
  /** A ticker, a company name or a strike, which names a contract without describing one. */
  name: boolean;
}

function tokens(original: string): Token[] {
  return [...original.matchAll(/[^\s,()]+|,/g)].map(([raw]) => ({
    text: normalize(raw),
    // A lowercase word is never taken for a ticker: "3-month trend puts MSFT at risk".
    name: /^(?:\$?[A-Z][\w.&-]*|\$?\d[\d.]*[cp]?)$/.test(raw),
  }));
}

/** The option word a run of link words, adjectives and names leads back to, as its index. */
function optionWordBefore(before: Token[]): number | undefined {
  for (let index = before.length - 1; index >= 0; index -= 1) {
    const { text, name } = before[index];
    if (OPTION_WORD.test(text)) {
      // "earnings call in 3 weeks" is an event, not a contract.
      return /^calls?$/.test(text) && EVENT_WORD.test(before[index - 1]?.text ?? "")
        ? undefined
        : index;
    }
    if (!name && !LINK_WORD.test(text) && !CONTRACT_ADJECTIVE.test(text)) return undefined;
  }
  return undefined;
}

/** "3-month MSFT covered calls", "45 day expiry", "6 weeks to expiration". */
function optionWordAfter(after: Token[]): boolean {
  // "6 week nvda calls": a lowercase ticker shows only where the phrase ends there.
  const [ticker, contract, following] = after;
  if (
    /^[a-z]{1,5}$/.test(ticker?.text ?? "") &&
    OPTION_WORD.test(contract?.text ?? "") &&
    (following === undefined || following.text === ",")
  ) {
    return true;
  }
  for (const { text, name } of after) {
    if (OPTION_WORD.test(text)) return true;
    if (!name && !CONTRACT_ADJECTIVE.test(text) && !/^(?:to|until|till)$/.test(text)) return false;
  }
  return false;
}

/** Whether the words just before a contract say the user already has it. */
function isHeld(before: Token[], held: RegExp): boolean {
  for (let index = before.length - 1; index >= 0; index -= 1) {
    const { text, name } = before[index];
    if (held.test(text)) {
      // "I want to own calls", "should I have": a wish, not a holding.
      return !/^(?:to|should|would|could|want)$/.test(before[index - 1]?.text ?? "");
    }
    if (!name && !CONTRACT_ADJECTIVE.test(text) && !/^(?:some|these|those|the|a|an)$/.test(text)) {
      return false;
    }
  }
  return false;
}

/** "earnings are 3 weeks out", "my target is 6 weeks out": the span belongs to that subject. */
function hasOtherSubject(before: Token[]): boolean {
  let copula = false;
  for (let index = before.length - 1; index >= 0; index -= 1) {
    const { text } = before[index];
    if (/^(?:is|are|was|were|comes?)$/.test(text)) copula = true;
    else if (!/^(?:only|just|still|due|scheduled|about|around|in)$/.test(text)) {
      return EVENT_WORD.test(text) || /'s$/.test(text) || (copula && !OPTION_WORD.test(text));
    }
  }
  return copula;
}

type SpanReading = "expiry" | "other" | "unclear";

function readSpan(original: string, lower: string, match: RegExpExecArray): SpanReading {
  const start = match.index;
  const end = start + match[0].length;
  const breaks = [...lower.matchAll(/[;!?]|\.(?=\s|$)/g)].map(({ index }) => index);
  const from = (breaks.filter((index) => index < start).at(-1) ?? -1) + 1;
  const to = breaks.find((index) => index >= end) ?? lower.length;
  const before = tokens(original.slice(from, start));
  const after = tokens(original.slice(end, to));
  const [next] = after;
  const [, cap, , first, , , second, unit] = match;

  const scope =
    lower
      .slice(from, start)
      .split(/,|\b(?:and|but|then)\b/)
      .at(-1) ?? "";
  if (NEGATION.test(scope)) return "other";
  if (/^(?:ago|of|straight|running)$/.test(next?.text ?? "")) return "other";
  if (next?.text === "in" && after[1]?.text === "a" && after[2]?.text === "row") return "other";

  if (optionWordAfter(after)) return isHeld(before, HELD_WORD) ? "other" : "expiry";

  const optionIndex = optionWordBefore(before);
  if (optionIndex !== undefined) {
    // "roll my calls 6 weeks out" states where to roll to; "I own calls 6 weeks out" what is held.
    const contract = before.slice(0, optionIndex);
    const owned = isHeld(contract, /^(?:own|hold|holding|have|had|bought|sold|i've)$/);
    // "calls with a 6-month lookback": a singular unit describes the noun after it.
    const adjectival =
      (countValue(second ?? first) !== 1 && !/s$|^dte$|^[dw]$/.test(unit)) ||
      /\d-(?:day|week|month)/.test(match[0]);
    const describesOther =
      adjectival &&
      next !== undefined &&
      !/^(?:,|out|away|from|to|until|and|or|but|if|for|at|with|on|please)$/.test(next.text);
    if (owned || describesOther) return "other";
    return "expiry";
  }

  const pointsAhead =
    unit === "dte" ||
    /^(?:out|away|hence)$/.test(next?.text ?? "") ||
    (next?.text === "from" && /^(?:now|today)$/.test(after[1]?.text ?? ""));
  if (pointsAhead) return hasOtherSubject(before) ? "other" : "expiry";
  const isOption = ({ text }: Token) => OPTION_WORD.test(text);
  const clause = before.slice(before.map(({ text }) => text).lastIndexOf(",") + 1);
  // A limit in a clause about options, or a clause that is only the span: "covered calls, 2-3 months".
  const alone =
    clause.every(({ text }) => LINK_WORD.test(text)) && (next === undefined || next.text === ",");
  if (cap && clause.some(isOption)) return "expiry";
  if (alone && [...before, ...after].some(isOption)) return "expiry";
  return "unclear";
}

export interface ExpiryReading {
  /** The window the text states for the expiry, as "35-49 days", "0-21 days" or "42+ days". */
  window?: string;
  /** Windows of counted spans the words tie to nothing in particular. */
  unclear: string[];
  /** The text without its counted spans, for reading "weekly" or "next month". */
  rest: string;
}

/** The option expiry a user's text states, whatever the router made of it. */
export function readExpiry(input: string): ExpiryReading {
  // "DTE 30-45" and "DTE of 45" put the unit first.
  const text = input.replace(
    /\bDTE\s*(?:of|:|=)?\s*(\d+(?:\s*[-–]\s*\d+)?)(?![\w%.]|\s*(?:days?|weeks?|months?)\b)/gi,
    "$1 DTE",
  );
  const lower = normalize(text);
  const stated: Array<{ window: string; cap: boolean }> = [];
  const unclear: string[] = [];
  for (const match of lower.matchAll(SPAN)) {
    const reading = readSpan(text, lower, match);
    const window = spanWindow(match);
    if (reading === "expiry") stated.push({ window, cap: match[1] !== undefined });
    if (reading === "unclear") unclear.push(window);
  }
  const window =
    stated.find(({ cap }) => cap)?.window ?? spanning(stated.map((span) => span.window));
  return { ...(window ? { window } : {}), unclear, rest: lower.replace(SPAN, " ") };
}

/** One window holding every stated one: "3 weeks or 2 months out" asks about both. */
function spanning(windows: string[]): string | undefined {
  if (windows.length < 2) return windows[0];
  const lows = windows.map((window) => Number.parseInt(window, 10));
  const highs = windows.map((window) => Number(window.match(/-(\d+)/)?.[1] ?? Infinity));
  const [low, high] = [Math.min(...lows), Math.max(...highs)];
  return Number.isFinite(high) ? `${low}-${high} days` : `${low}+ days`;
}

/** Weekly US option expiries are listed about this many Fridays ahead. */
const LISTED_WEEKLIES = 5;
const FRIDAY = 5;

/**
 * The calendar window for a DTE target, reaching at least one standard US
 * expiry. Past the listed weeklies only the monthlies (third Fridays) exist,
 * so a narrow window there can hold no expiry at all; it is then extended to
 * the nearest monthly, and to the last weekly when that is nearer still.
 */
export function expirationWindow(
  { minDays, maxDays }: { minDays: number; maxDays: number },
  today: Date,
): { start: Date; end: Date } {
  const onDay = (day: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + day);
  const dates = (from: number, to: number) => ({ start: onDay(from), end: onDay(to) });
  const lastWeekly = ((FRIDAY - today.getDay() + 7) % 7) + 7 * (LISTED_WEEKLIES - 1);
  if (minDays <= lastWeekly) return dates(minDays, maxDays);

  const isMonthly = (day: number) => {
    const date = onDay(day);
    return date.getDay() === FRIDAY && date.getDate() >= 15 && date.getDate() <= 21;
  };
  // Monthlies are at most five weeks apart, so one lies within that of any day.
  let before = minDays - 1;
  while (!isMonthly(before)) before -= 1;
  let after = minDays;
  while (!isMonthly(after)) after += 1;
  if (after <= maxDays) return dates(minDays, maxDays);

  const nearest = after - maxDays <= minDays - before ? after : before;
  const gap = nearest === after ? after - maxDays : minDays - before;
  const reached = minDays - lastWeekly < gap ? [nearest, lastWeekly] : [nearest];
  // A monthly whose Friday is a holiday expires the Thursday before it.
  if (nearest === before) reached.push(before - 1);
  return dates(Math.min(minDays, ...reached), Math.max(maxDays, ...reached));
}
