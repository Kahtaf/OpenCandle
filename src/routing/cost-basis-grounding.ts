import { CURRENCY_CODES, extractEntities } from "./entity-extractor.js";
import type { CostBasisSource } from "./types.js";

/**
 * Cost-basis provenance (#248).
 *
 * The router decides meaning. The check decides provenance.
 *
 * The router reads which amount the user gave as a cost basis and cites the
 * user's words for it (`CostBasisSource`). The check proves three things only:
 * - the words are the user's: the cited turn is a user turn (never assistant
 *   text, which carries tool output) and contains the span, matched without
 *   regard to letter case, whitespace runs or typographic quotes;
 * - the number is in them and is price-like: a per-share figure, a total and
 *   the share count it bought (the span's own count when it has one; quotient
 *   within 0.5%), or lots whose share-weighted average matches (each lot's
 *   count and price adjacent in the turn). Each number is typed by its own
 *   syntax: a number followed by a count unit (shares, contracts, a held
 *   ticker), a percentage, a date or a time unit (days, weeks, DTE), or a bare
 *   year never states a price;
 * - they are about this holding, the one the workflow runs on: the turn names
 *   it, or names no holding and the nearest earlier user turn that names one
 *   names only it. In a turn that names several holdings, the cited span's
 *   clause must name this holding and no other (a span crossing clause breaks,
 *   such as lots joined by "and", is judged by its sentences), or else each
 *   figure used must sit in such a clause.
 * The words are only what the user typed: callers pass turns without the
 * blocks a GUI attachment appends (`typedInput`). A basis the extractor reads
 * when the router gives none is cited by the words it matched and checked the
 * same way.
 * It never decides from the position of numbers which amount the user meant
 * or whether a later amount supersedes it: that is the router's reading.
 *
 * Over the session, the latest statement that passed the check is the
 * holding's basis (see `router.ts`). The one number heuristic left is
 * `carryProblem`: the latest basis stands for a turn that does not cite the
 * user's words for it (the router returns none, or repeats it without a
 * current citation) only while no later user turn states a different
 * price-like number, since a stale basis is the unsafe outcome and a false
 * stop only drops it.
 */
export function costBasisSourceProblem(
  basis: number,
  source: CostBasisSource,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string,
  knownSymbols: readonly string[],
): string | undefined {
  const turn = turns[source.turn];
  if (turn?.role !== "user") return `turn ${source.turn} is not a user turn`;
  const text = normalize(turn.text);
  const span = normalize(source.span);
  const occurrences =
    span.length === 0 ? [] : [...text.matchAll(new RegExp(escapeRegExp(span), "gi"))];
  if (occurrences.length === 0) return `span is not in user turn ${source.turn}`;
  const numbers = typedNumbers(text, [targetSymbol, ...knownSymbols]);
  const owns = ownership(turns, source.turn, text, targetSymbol, knownSymbols);
  if (owns === undefined) return `span is not about ${targetSymbol} alone`;
  const states = occurrences.some((match) => {
    const start = match.index;
    const end = start + match[0].length;
    const ownsSpan = owns.span(start, end);
    const inSpan = numbers.filter(
      (number) => number.start >= start && number.end <= end && (ownsSpan || owns.figure(number)),
    );
    const isCount = (number: TypedNumber) => number.kind === "count" || number.kind === "plain";
    // A total pairs with a share count in its own span; a count elsewhere in
    // the turn only when the span has none.
    const spanCounts = inSpan.filter(isCount);
    const turnCounts = owns.aloneAboutTarget ? numbers.filter(isCount) : spanCounts;
    const counts = source.kind === "total" && spanCounts.length > 0 ? spanCounts : turnCounts;
    return statesBasis(basis, source, inSpan.filter(isPriceLike), counts, numbers);
  });
  return states ? undefined : "span does not state the value";
}

/**
 * Why the latest basis the user stated may not carry into the current (last)
 * turn, when the router returned none: the current turn is not about the
 * holding (by name or by the nearest earlier user turn naming one), or a user turn after the cited one (the current one
 * included) that names the holding or names none states a price-like number
 * other than the basis and the cited span's own figures.
 */
export function carryProblem(
  basis: number,
  source: CostBasisSource,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string,
  knownSymbols: readonly string[],
): string | undefined {
  if (!turnScope(turns, turns.length - 1, knownSymbols, targetSymbol).includes(targetSymbol)) {
    return `the current turn is not about ${targetSymbol}`;
  }
  const holdings = [targetSymbol, ...knownSymbols];
  const stated = [
    basis,
    ...typedNumbers(normalize(source.span), holdings)
      .filter(isPriceLike)
      .map(({ value }) => value),
  ];
  const changed = changedSince(turns, source.turn + 1, targetSymbol, knownSymbols, stated);
  return changed === undefined ? undefined : `user turn ${changed} states another number`;
}

/**
 * Whether a saved-position basis may stand in for an absent one: no user turn
 * that names the holding or names none states a different price-like number,
 * since the saved value cannot account for what the user says.
 */
export function savedBasisStands(
  savedBasis: number,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string,
  knownSymbols: readonly string[],
): boolean {
  return changedSince(turns, 0, targetSymbol, knownSymbols, [savedBasis]) === undefined;
}

/**
 * The one holding a turn is about when the router named none: the holding the
 * turn itself names, or else the nearest earlier user turn naming any, when
 * that is exactly one.
 */
export function scopedHolding(
  turns: ReadonlyArray<Turn>,
  index: number,
  knownSymbols: readonly string[],
): string | undefined {
  const scope = turnScope(turns, index, knownSymbols);
  return scope.length === 1 ? scope[0] : undefined;
}

type Turn = { role: "user" | "assistant"; text: string };

/**
 * The first user turn from `from` on that names the target or names no
 * holding and states a price-like number not in `stated`.
 */
function changedSince(
  turns: ReadonlyArray<Turn>,
  from: number,
  targetSymbol: string,
  knownSymbols: readonly string[],
  stated: readonly number[],
): number | undefined {
  const holdings = [targetSymbol, ...knownSymbols];
  for (let index = from; index < turns.length; index += 1) {
    if (turns[index].role !== "user") continue;
    const text = normalize(turns[index].text);
    const named = new Set(symbolMentions(text, knownSymbols).map(({ symbol }) => symbol));
    if (named.size > 0 && !named.has(targetSymbol)) continue;
    const changed = typedNumbers(text, holdings).some(
      (number) =>
        isPriceLike(number) && !stated.some((figure) => near(figure, number.value, 0.005)),
    );
    if (changed) return index;
  }
  return undefined;
}

function isPriceLike(number: TypedNumber): boolean {
  return number.kind === "money" || number.kind === "plain";
}

/**
 * Whether a cited span, or a figure, of the turn is about the target, or
 * undefined when the turn is not. In a turn naming several holdings, a span is
 * the target's when its clause names the target and no other holding (a span
 * crossing clause breaks, such as lots joined by "and", by the sentences it
 * covers); a figure is the target's when its own clause does.
 */
function ownership(
  turns: ReadonlyArray<Turn>,
  index: number,
  text: string,
  target: string,
  knownSymbols: readonly string[],
):
  | {
      span: (start: number, end: number) => boolean;
      figure: (number: TypedNumber) => boolean;
      aloneAboutTarget: boolean;
    }
  | undefined {
  const scope = turnScope(turns, index, knownSymbols, target);
  if (!scope.includes(target)) return undefined;
  if (scope.length === 1) return { span: () => true, figure: () => true, aloneAboutTarget: true };
  const mentions = symbolMentions(text, knownSymbols, target);
  // Several holdings inherited from an earlier turn cannot be told apart.
  if (mentions.length === 0) return undefined;
  const clauses = breakRanges(text, CLAUSE_BREAK);
  const sentences = breakRanges(text, SENTENCE_BREAK);
  const namesTargetAlone = (start: number, end: number) => {
    const named = new Set(
      mentions
        .filter((mention) => mention.start >= start && mention.start < end)
        .map(({ symbol }) => symbol),
    );
    return named.size === 1 && named.has(target);
  };
  return {
    aloneAboutTarget: false,
    span: (start, end) => {
      const clause = clauses.find((range) => start >= range.start && end <= range.end);
      if (clause !== undefined) return namesTargetAlone(clause.start, clause.end);
      return namesTargetAlone(
        sentences.find((range) => start < range.end)?.start ?? 0,
        sentences.find((range) => end <= range.end)?.end ?? text.length,
      );
    },
    figure: (number) => {
      const clause = clauses.find(
        (range) => number.start >= range.start && number.start < range.end,
      );
      return clause !== undefined && namesTargetAlone(clause.start, clause.end);
    },
  };
}

// Sentence breaks: line breaks, semicolons, and a sentence end (a period not
// inside a number). Clause breaks add commas (not a thousands separator) and
// the conjunctions that join holdings.
const SENTENCE_BREAK = /[;\n]|[.!?](?=\s|$)/g;
const CLAUSE_BREAK = /[;\n]|[.!?](?=\s|$)|,(?!\d{3}(?!\d))|\b(?:and|plus|but|while)\b/gi;

function breakRanges(text: string, breaks: RegExp): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (const match of text.matchAll(breaks)) {
    ranges.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  ranges.push({ start, end: text.length });
  return ranges;
}

const DERIVED_TOLERANCE = 0.005;

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= tolerance;
}

/**
 * Whether the figures state the basis. `prices` are the span's amounts; `counts` are the share counts available to
 * a total or lots; `numbers` is every number of the turn in order. Each lot's
 * count and price must sit next to each other in the turn ("100 at $140",
 * "$140 for 100"), in the same order for every lot, so a citation cannot pair
 * one purchase's count with another's price.
 */
function statesBasis(
  basis: number,
  source: CostBasisSource,
  prices: TypedNumber[],
  counts: TypedNumber[],
  numbers: TypedNumber[],
): boolean {
  if (source.kind === "per_share") {
    return prices.some((number) => near(number.value, basis, 0.005));
  }
  const derivedTolerance = basis * DERIVED_TOLERANCE;
  if (source.kind === "total") {
    return counts.some(
      (quantity) =>
        quantity.value === source.quantity &&
        prices.some(
          (number) =>
            number.start !== quantity.start &&
            near(number.value / quantity.value, basis, derivedTolerance),
        ),
    );
  }
  const position = new Map(numbers.map((number, index) => [number.start, index]));
  for (const countFirst of [true, false]) {
    const used = new Set<number>();
    let paired = 0;
    let shares = 0;
    let cost = 0;
    for (const lot of source.lots) {
      const pair = counts.flatMap((quantity) => {
        if (used.has(quantity.start) || quantity.value !== lot.quantity) return [];
        const at = position.get(quantity.start) ?? -1;
        const price = numbers[countFirst ? at + 1 : at - 1];
        const isPrice =
          price !== undefined &&
          !used.has(price.start) &&
          prices.includes(price) &&
          near(price.value, lot.price, 0.005);
        return isPrice ? [{ quantity, price }] : [];
      })[0];
      if (pair === undefined) break;
      used.add(pair.quantity.start);
      used.add(pair.price.start);
      paired += 1;
      shares += lot.quantity;
      cost += lot.quantity * lot.price;
    }
    if (paired === source.lots.length && near(cost / shares, basis, derivedTolerance)) return true;
  }
  return false;
}

function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

/**
 * The symbols a turn is about: its own, or those of the nearest earlier user
 * turn naming any. Assistant text (quotes, tables, "ATM", "DTE") never sets
 * what the user's turn is about.
 */
function turnScope(
  turns: ReadonlyArray<Turn>,
  index: number,
  knownSymbols: readonly string[],
  target?: string,
): string[] {
  for (let at = index; at >= 0; at -= 1) {
    if (at !== index && turns[at].role !== "user") continue;
    const named = new Set(
      symbolMentions(turns[at].text, knownSymbols, target).map(({ symbol }) => symbol),
    );
    if (named.size > 0) return [...named];
  }
  return [];
}

const ISO_CURRENCY_CODES: ReadonlySet<string> = new Set([
  ...CURRENCY_CODES,
  ...Intl.supportedValuesOf("currency"),
]);

/** Where the text names a holding: the target, a resolved symbol, or a ticker the extractor sees. */
function symbolMentions(
  text: string,
  knownSymbols: readonly string[],
  target?: string,
): Array<{ symbol: string; start: number; end: number }> {
  const candidates = new Set([
    ...(target === undefined ? [] : [target]),
    ...knownSymbols,
    ...extractEntities(text).symbols,
  ]);
  return [...candidates].flatMap((symbol) => {
    const mentions = [
      ...text.matchAll(
        new RegExp(`(?<![A-Za-z0-9])\\$?${escapeRegExp(symbol)}(?![A-Za-z0-9])`, "gi"),
      ),
    ];
    // A currency code after a number ("150 INR") is a currency, not a holding,
    // unless it is a holding the router resolved or counts shares ("100 AMD
    // shares").
    const isCurrency =
      symbol !== target &&
      !knownSymbols.includes(symbol) &&
      ISO_CURRENCY_CODES.has(symbol) &&
      mentions.every(
        (match) =>
          /\d\s*$/.test(text.slice(0, match.index)) &&
          !/^\s*(?:shares?|sh)\b/i.test(text.slice(match.index + match[0].length)),
      );
    if (isCurrency) return [];
    return mentions.map((match) => ({
      symbol,
      start: match.index,
      end: match.index + match[0].length,
    }));
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface StatedNumber {
  value: number;
  start: number;
  end: number;
}

const DIGITS = /(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*([kKmM])(?![A-Za-z]))?/g;
// Number words and their values; scale words multiply what precedes them.
const UNIT_WORDS = new Map<string, number>([
  ...[
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
  ].map((word, index): [string, number] => [word, index]),
  ...["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"].map(
    (word, index): [string, number] => [word, (index + 2) * 10],
  ),
]);
const SCALE_WORDS = new Map<string, number>([
  ["hundred", 100],
  ["thousand", 1_000],
  ["million", 1_000_000],
]);

/** Every number in the text, in digits ("$15,000", "15k", "150.25") or words ("a hundred and fifty"). */
function numbersIn(text: string): StatedNumber[] {
  const numbers: StatedNumber[] = [];
  for (const match of text.matchAll(DIGITS)) {
    const [whole, integer, fraction, scale] = match;
    const base = Number.parseFloat(`${integer.replace(/,/g, "")}${fraction ?? ""}`);
    const multiplier = scale ? (scale.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
    const start = match.index;
    numbers.push({ value: base * multiplier, start, end: start + whole.length });
  }
  return [...numbers, ...spelledNumbers(text)].sort((a, b) => a.start - b.start);
}

function spelledNumbers(text: string): StatedNumber[] {
  const words = [...text.matchAll(/[A-Za-z]+/g)].map((match) => ({
    word: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
  const isScale = (word: string | undefined) => word !== undefined && SCALE_WORDS.has(word);
  const isNumberWord = (word: string | undefined) =>
    word !== undefined && (UNIT_WORDS.has(word) || SCALE_WORDS.has(word));
  const numbers: StatedNumber[] = [];
  let index = 0;
  while (index < words.length) {
    const first = words[index];
    // "a"/"an" counts as one only before a scale word ("a hundred").
    const leadsScale = /^an?$/.test(first.word) && isScale(words[index + 1]?.word);
    if (!isNumberWord(first.word) && !leadsScale) {
      index += 1;
      continue;
    }
    let total = 0;
    let current = leadsScale ? 1 : 0;
    let end = first.end;
    if (leadsScale) index += 1;
    for (; index < words.length; index += 1) {
      const { word, start } = words[index];
      // Number words join only across spaces or hyphens ("fifty-one").
      if (start !== first.start && !/^[\s-]+$/.test(text.slice(end, start))) break;
      const unit = UNIT_WORDS.get(word);
      const scale = SCALE_WORDS.get(word);
      if (unit !== undefined) current += unit;
      else if (scale === 100) current = (current || 1) * 100;
      else if (scale !== undefined) {
        total += (current || 1) * scale;
        current = 0;
      } else if (word !== "and" || current + total === 0 || !isNumberWord(words[index + 1]?.word)) {
        break;
      }
      end = words[index].end;
    }
    numbers.push({ value: total + current, start: first.start, end });
  }
  return numbers;
}

type NumberKind = "money" | "count" | "percent" | "date" | "plain";
type TypedNumber = StatedNumber & { kind: NumberKind };

/**
 * Every number in the text typed by its own syntax and the unit right after
 * it: a count ("150 shares", "150 AAPL", "3 contracts"), a percentage ("12%"), money
 * ("$150", "150 dollars", "150 USD"), a duration ("45 days", "35 DTE"), part
 * of a date ("1/15", "2025-01-15") or a bare year ("2020"), else plain.
 */
function typedNumbers(text: string, holdings: readonly string[]): TypedNumber[] {
  return numbersIn(text).map((number) => {
    const before = text.slice(0, number.start);
    const after = text.slice(number.end);
    const unit = after.match(/^\s*\$?([A-Za-z]{1,5})\b/)?.[1]?.toUpperCase();
    const code = after.match(/^\s*([A-Z]{3})\b/)?.[1];
    const digits = text.slice(number.start, number.end);
    let kind: NumberKind = "plain";
    if (/^\s*(?:%|percent\b|pct\b)/i.test(after)) kind = "percent";
    else if (
      /^\s*-?\s*(?:shares?|sh|contracts?)\b/i.test(after) ||
      (unit !== undefined && holdings.includes(unit))
    ) {
      kind = "count";
    } else if (
      /[$€£¥]\s*$/.test(before) ||
      /^\s*(?:dollars?|bucks|euros?|pounds?)\b/i.test(after) ||
      (code !== undefined && ISO_CURRENCY_CODES.has(code))
    ) {
      kind = "money";
    } else if (
      /^\s*-?\s*(?:days?|weeks?|wks?|months?|mos?|years?|yrs?|dte)\b/i.test(after) ||
      /\d\s*[/-]\s*$/.test(before) ||
      /^\s*[/-]\s*\d/.test(after) ||
      (/^(?:19|20)\d\d$/.test(digits) && /^\d/.test(digits))
    ) {
      kind = "date";
    }
    return { ...number, kind };
  });
}
