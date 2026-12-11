import { CURRENCY_CODES, extractEntities } from "./entity-extractor.js";
import type { CostBasisSource } from "./types.js";

/**
 * Deterministic check on the router's cost basis (#248). The router cites the
 * user's words it took the basis from (`CostBasisSource`); the basis stands
 * only when all of these hold:
 * - the cited turn is a user turn (never assistant text, which carries tool
 *   output) and contains the span verbatim, ignoring whitespace runs and
 *   typographic quotes;
 * - the span states the value: as a per-share figure, as a total and the share
 *   count it bought (quotient within 0.5%), or as lots whose share-weighted
 *   average matches (within 0.5%), each figure a distinct number in the span,
 *   written in digits or words;
 * - the span names the target holding and no other, or names no holding and
 *   sits in a turn about the target alone (its own symbols, or else those of
 *   the nearest earlier turn that names any);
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
  turns: ReadonlyArray<{ role: "user" | "assistant"; text: string }>,
  targetSymbol: string | undefined,
  knownSymbols: readonly string[],
): string | undefined {
  const turn = turns[source.turn];
  if (turn?.role !== "user") return `turn ${source.turn} is not a user turn`;
  const span = normalize(source.span);
  if (span.length === 0 || !normalize(turn.text).includes(span)) {
    return `span is not in user turn ${source.turn}`;
  }
  if (!statesBasis(basis, source, numbersIn(span))) return "span does not state the value";
  const isAboutTarget = (index: number) =>
    targetSymbol === undefined ||
    turnScope(turns, index, knownSymbols, targetSymbol).includes(targetSymbol);
  if (targetSymbol !== undefined) {
    const spanSymbols = namedSymbols(span, knownSymbols, targetSymbol);
    const scope =
      spanSymbols.length > 0
        ? spanSymbols
        : turnScope(turns, source.turn, knownSymbols, targetSymbol);
    if (scope.length !== 1 || scope[0] !== targetSymbol) {
      return `span is not about ${targetSymbol} alone`;
    }
  }
  // Restating the basis or a money figure of the cited span (a total, a lot
  // price) is not a change.
  const holdings = targetSymbol === undefined ? knownSymbols : [targetSymbol, ...knownSymbols];
  const stated = [basis, ...moneyAmounts(span, holdings)];
  for (let index = source.turn + 1; index < turns.length; index += 1) {
    if (turns[index].role !== "user" || !isAboutTarget(index)) continue;
    const changed = moneyAmounts(turns[index].text, holdings).some(
      (amount) => !stated.some((figure) => near(figure, amount, 0.005)),
    );
    if (changed) return `later user turn ${index} names a different amount`;
  }
  return undefined;
}

const DERIVED_TOLERANCE = 0.005;

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= tolerance;
}

function statesBasis(basis: number, source: CostBasisSource, numbers: StatedNumber[]): boolean {
  if (source.kind === "per_share") {
    return numbers.some((number) => near(number.value, basis, 0.005));
  }
  const used = new Set<number>();
  const take = (value: number, tolerance: number): number | undefined => {
    const found = numbers.find(
      (number) => !used.has(number.start) && near(number.value, value, tolerance),
    );
    if (found) used.add(found.start);
    return found?.value;
  };
  const derivedTolerance = basis * DERIVED_TOLERANCE;
  if (source.kind === "total") {
    const quantity = take(source.quantity, 0);
    return (
      quantity !== undefined &&
      numbers.some(
        (number) =>
          !used.has(number.start) && near(number.value / quantity, basis, derivedTolerance),
      )
    );
  }
  let shares = 0;
  let cost = 0;
  for (const lot of source.lots) {
    const quantity = take(lot.quantity, 0);
    const price = take(lot.price, 0.005);
    if (quantity === undefined || price === undefined) return false;
    shares += quantity;
    cost += quantity * price;
  }
  return near(cost / shares, basis, derivedTolerance);
}

function normalize(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

/** The symbols a turn is about: its own, or those of the nearest earlier turn naming any. */
function turnScope(
  turns: ReadonlyArray<{ text: string }>,
  index: number,
  knownSymbols: readonly string[],
  target: string,
): string[] {
  for (let at = index; at >= 0; at -= 1) {
    const named = namedSymbols(turns[at].text, knownSymbols, target);
    if (named.length > 0) return named;
  }
  return [];
}

const ISO_CURRENCY_CODES: ReadonlySet<string> = new Set([
  ...CURRENCY_CODES,
  ...Intl.supportedValuesOf("currency"),
]);

function namedSymbols(text: string, knownSymbols: readonly string[], target: string): string[] {
  const candidates = new Set([target, ...knownSymbols, ...extractEntities(text).symbols]);
  return [...candidates].filter((symbol) => {
    const mentions = [
      ...text.matchAll(
        new RegExp(`(?<![A-Za-z0-9])\\$?${escapeRegExp(symbol)}(?![A-Za-z0-9])`, "gi"),
      ),
    ];
    if (mentions.length === 0) return false;
    // A currency code after a number ("150 INR") is a currency, not a holding,
    // unless it is a holding the router resolved ("100 AMD").
    if (symbol === target || knownSymbols.includes(symbol) || !ISO_CURRENCY_CODES.has(symbol)) {
      return true;
    }
    return !mentions.every((match) => /\d\s*$/.test(text.slice(0, match.index)));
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
  return [...numbers, ...spelledNumbers(text)];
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

/**
 * Numbers marked as money: "$150", "150 dollars", "150 USD", "a hundred and
 * fifty dollars". A holding whose ticker is a currency code ("100 AMD") is a
 * share count.
 */
function moneyAmounts(text: string, holdings: readonly string[]): number[] {
  return numbersIn(text)
    .filter(({ start, end }) => {
      const before = text.slice(0, start);
      const after = text.slice(end);
      const code = after.match(/^\s*([A-Z]{3})\b/)?.[1];
      return (
        /[$€£¥]\s*$/.test(before) ||
        /^\s*(?:dollars?|bucks|euros?|pounds?)\b/i.test(after) ||
        (code !== undefined && ISO_CURRENCY_CODES.has(code) && !holdings.includes(code))
      );
    })
    .map(({ value }) => value);
}
