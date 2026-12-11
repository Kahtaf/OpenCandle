import { CURRENCY_CODES, extractEntities } from "./entity-extractor.js";
import type { CostBasisSource } from "./types.js";

/**
 * Deterministic check on the router's cost basis (#248). The router cites the
 * user's words it took the basis from (`CostBasisSource`); the basis stands
 * only when all of these hold:
 * - the cited turn is a user turn (never assistant text, which carries tool
 *   output) and contains the span, matched without regard to letter case,
 *   whitespace runs or typographic quotes;
 * - the span states the value: as a per-share figure, as a total and the share
 *   count it bought (quotient within 0.5%), or as lots whose share-weighted
 *   average matches (within 0.5%), each figure a distinct number written in
 *   digits or words. Each number is typed by its own syntax: a share count
 *   ("150 shares", "150 AAPL"), a percentage, or part of a date or a bare year
 *   never states a price, and a price never counts shares. A total's or lots'
 *   share counts may sit elsewhere in the cited turn when that turn is about
 *   the holding alone;
 * - the cited turn is about the target holding: it names only the target, or
 *   names no holding and the nearest earlier turn that names any names only
 *   the target. When the turn names several holdings, each figure used belongs
 *   to the holding named nearest to it in the turn, and a tie drops it;
 * - no later user turn about the target names a different money amount. A
 *   correction ("Actually, it is $150") wins when the router cites it; when the
 *   router cites the earlier statement instead, the basis is dropped.
 * Whether a cited figure is a purchase price rather than a quote is the
 * router's reading; this check proves the user wrote that figure for that
 * holding. Anything that fails is dropped, so the answer discloses a missing
 * basis.
 */
export function costBasisSourceProblem(
  basis: number,
  source: CostBasisSource,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string | undefined,
  knownSymbols: readonly string[],
): string | undefined {
  const turn = turns[source.turn];
  if (turn?.role !== "user") return `turn ${source.turn} is not a user turn`;
  const text = normalize(turn.text);
  const span = normalize(source.span);
  const occurrences =
    span.length === 0 ? [] : [...text.matchAll(new RegExp(escapeRegExp(span), "gi"))];
  if (occurrences.length === 0) return `span is not in user turn ${source.turn}`;
  const holdings = targetSymbol === undefined ? knownSymbols : [targetSymbol, ...knownSymbols];
  const numbers = typedNumbers(text, holdings);
  const owns = ownership(turns, source.turn, text, targetSymbol, knownSymbols);
  if (owns === undefined) return `span is not about ${targetSymbol} alone`;
  let problem = "span does not state the value";
  // The figures the citation stated: the basis and the amounts it used (a
  // total, the lot prices). Restating one of them later is not a change.
  let stated: number[] | undefined;
  for (const match of occurrences) {
    const start = match.index;
    const end = start + match[0].length;
    const inSpan = numbers.filter(
      (number) => number.start >= start && number.end <= end && owns.figure(number),
    );
    const counts = owns.aloneAboutTarget ? numbers : inSpan;
    const used = pricesStating(
      basis,
      source,
      inSpan.filter((number) => number.kind === "money" || number.kind === "plain"),
      counts.filter((number) => number.kind === "count" || number.kind === "plain"),
      numbers,
    );
    if (used === undefined) continue;
    const figures = [basis, ...used.map(({ value }) => value)];
    // A different amount for the holding after the cited figures, in the
    // same turn, supersedes them ("$100, but actually $150").
    const lastEnd = Math.max(...used.map(({ end: usedEnd }) => usedEnd));
    const superseded = numbers.some(
      (number) =>
        number.kind === "money" &&
        number.start >= lastEnd &&
        owns.figure(number) &&
        !figures.some((figure) => near(figure, number.value, 0.005)),
    );
    if (superseded) {
      problem = `user turn ${source.turn} names a different amount after the cited one`;
      continue;
    }
    stated = figures;
    break;
  }
  if (stated === undefined) return problem;
  const changed = laterAmountTurn(turns, source.turn + 1, targetSymbol, knownSymbols, stated);
  return changed === undefined ? undefined : `later user turn ${changed} names a different amount`;
}

/**
 * Whether a saved-position basis still stands: no user turn about the holding
 * names a different money amount, since the saved value cannot account for
 * what the user says in the conversation.
 */
export function savedBasisStands(
  savedBasis: number,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string,
  knownSymbols: readonly string[],
): boolean {
  return laterAmountTurn(turns, 0, targetSymbol, knownSymbols, [savedBasis]) === undefined;
}

/**
 * Whether a basis the user stated on an earlier turn may carry into the
 * current (last) turn: that turn must be about the holding alone, by naming it
 * or by the nearest earlier turn that names a holding, and the cited source
 * must pass `costBasisSourceProblem` against these turns, so a later user
 * turn naming a different amount stops the carry.
 */
export function carriedCostBasisProblem(
  basis: number,
  source: CostBasisSource,
  turns: ReadonlyArray<Turn>,
  targetSymbol: string,
  knownSymbols: readonly string[],
): string | undefined {
  const scope = turnScope(turns, turns.length - 1, knownSymbols, targetSymbol);
  if (scope.length !== 1 || scope[0] !== targetSymbol) {
    return `the current turn is not about ${targetSymbol} alone`;
  }
  return costBasisSourceProblem(basis, source, turns, targetSymbol, knownSymbols);
}

type Turn = { role: "user" | "assistant"; text: string };

/** The first user turn from `from` on, about the target, naming a money amount not in `stated`. */
function laterAmountTurn(
  turns: ReadonlyArray<Turn>,
  from: number,
  targetSymbol: string | undefined,
  knownSymbols: readonly string[],
  stated: readonly number[],
): number | undefined {
  const holdings = targetSymbol === undefined ? knownSymbols : [targetSymbol, ...knownSymbols];
  for (let index = from; index < turns.length; index += 1) {
    if (turns[index].role !== "user") continue;
    if (
      targetSymbol !== undefined &&
      !turnScope(turns, index, knownSymbols, targetSymbol).includes(targetSymbol)
    ) {
      continue;
    }
    const changed = moneyAmounts(turns[index].text, holdings).some(
      (amount) => !stated.some((figure) => near(figure, amount, 0.005)),
    );
    if (changed) return index;
  }
  return undefined;
}

/**
 * Which figures of the cited turn belong to the target, or undefined when the
 * turn is not about it. With no target there is nothing to attribute.
 */
function ownership(
  turns: ReadonlyArray<Turn>,
  index: number,
  text: string,
  target: string | undefined,
  knownSymbols: readonly string[],
): { figure: (number: TypedNumber) => boolean; aloneAboutTarget: boolean } | undefined {
  if (target === undefined) return { figure: () => true, aloneAboutTarget: true };
  const scope = turnScope(turns, index, knownSymbols, target);
  if (!scope.includes(target)) return undefined;
  if (scope.length === 1) return { figure: () => true, aloneAboutTarget: true };
  const mentions = symbolMentions(text, knownSymbols, target);
  // Several holdings inherited from an earlier turn cannot be told apart.
  if (mentions.length === 0) return undefined;
  const gap = (number: TypedNumber, mention: { start: number; end: number }) =>
    mention.start >= number.end
      ? mention.start - number.end
      : number.start >= mention.end
        ? number.start - mention.end
        : 0;
  return {
    aloneAboutTarget: false,
    figure: (number) => {
      const nearest = Math.min(...mentions.map((mention) => gap(number, mention)));
      const owners = new Set(
        mentions.filter((mention) => gap(number, mention) === nearest).map(({ symbol }) => symbol),
      );
      return owners.size === 1 && owners.has(target);
    },
  };
}

const DERIVED_TOLERANCE = 0.005;

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= tolerance;
}

/**
 * The price figures that state the basis, or undefined when they do not.
 * `prices` are the span's amounts; `counts` are the share counts available to
 * a total or lots; `numbers` is every number of the turn in order. Each lot's
 * count and price must sit next to each other in the turn ("100 at $140",
 * "$140 for 100"), in the same order for every lot, so a citation cannot pair
 * one purchase's count with another's price.
 */
function pricesStating(
  basis: number,
  source: CostBasisSource,
  prices: TypedNumber[],
  counts: TypedNumber[],
  numbers: TypedNumber[],
): TypedNumber[] | undefined {
  if (source.kind === "per_share") {
    const price = prices.find((number) => near(number.value, basis, 0.005));
    return price ? [price] : undefined;
  }
  const derivedTolerance = basis * DERIVED_TOLERANCE;
  if (source.kind === "total") {
    for (const quantity of counts.filter(({ value }) => value === source.quantity)) {
      const total = prices.find(
        (number) =>
          number.start !== quantity.start &&
          near(number.value / quantity.value, basis, derivedTolerance),
      );
      if (total) return [total];
    }
    return undefined;
  }
  const position = new Map(numbers.map((number, index) => [number.start, index]));
  for (const countFirst of [true, false]) {
    const used = new Set<number>();
    const lotPrices: TypedNumber[] = [];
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
      lotPrices.push(pair.price);
      shares += lot.quantity;
      cost += lot.quantity * lot.price;
    }
    if (lotPrices.length === source.lots.length && near(cost / shares, basis, derivedTolerance)) {
      return lotPrices;
    }
  }
  return undefined;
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
  target: string,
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
  target: string,
): Array<{ symbol: string; start: number; end: number }> {
  const candidates = new Set([target, ...knownSymbols, ...extractEntities(text).symbols]);
  return [...candidates].flatMap((symbol) => {
    const mentions = [
      ...text.matchAll(
        new RegExp(`(?<![A-Za-z0-9])\\$?${escapeRegExp(symbol)}(?![A-Za-z0-9])`, "gi"),
      ),
    ];
    // A currency code after a number ("150 INR") is a currency, not a holding,
    // unless it is a holding the router resolved ("100 AMD").
    const isCurrency =
      symbol !== target &&
      !knownSymbols.includes(symbol) &&
      ISO_CURRENCY_CODES.has(symbol) &&
      mentions.every((match) => /\d\s*$/.test(text.slice(0, match.index)));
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
 * it: a share count ("150 shares", "150 AAPL"), a percentage ("12%"), money
 * ("$150", "150 dollars", "150 USD"), part of a date ("1/15", "2025-01-15") or
 * a bare year ("2020"), else plain.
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
      /^\s*-?\s*(?:shares?|sh)\b/i.test(after) ||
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
      /\d\s*[/-]\s*$/.test(before) ||
      /^\s*[/-]\s*\d/.test(after) ||
      (/^(?:19|20)\d\d$/.test(digits) && /^\d/.test(digits))
    ) {
      kind = "date";
    }
    return { ...number, kind };
  });
}

/** Amounts marked as money: "$150", "150 dollars", "150 USD", "a hundred and fifty dollars". */
function moneyAmounts(text: string, holdings: readonly string[]): number[] {
  return typedNumbers(text, holdings)
    .filter((number) => number.kind === "money")
    .map(({ value }) => value);
}
