import type { StockBondSplit } from "./types.js";

/**
 * Deterministic check on the router's stock/bond split: the split stands only
 * when the user's own words tie its numbers to stocks and bonds in the order
 * the router assigned them:
 * - a ratio next to the two classes, either side: "60/40 stocks/bonds",
 *   "60/40 portfolio of stocks and bonds", "bond/stock portfolio, 40/60";
 * - one percentage before each class: "70% stocks and 30% bonds";
 * - halves for 50/50: "half stocks and half bonds", or "split evenly" in a
 *   sentence naming both classes.
 * Anything else ("a 60/40 put spread", "60% stocks" alone, numbers without
 * classes) cannot be attributed, so the split is dropped (fail safe).
 */
export function isSplitStatedInText(split: StockBondSplit, texts: readonly string[]): boolean {
  return texts.some((text) => statesSplit(split, normalizeNumberWords(text)));
}

const UNITS: Record<string, number> = {
  ten: 10,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
const NUMBER_WORD = new RegExp(
  String.raw`\b(${Object.keys(UNITS).join("|")})(?:[\s-](${Object.keys(ONES).join("|")}))?\b|\b(fifteen|hundred)\b`,
  "gi",
);

/** "sixty/forty" → "60/40", "twenty-five percent" → "25 percent". */
function normalizeNumberWords(text: string): string {
  return text.replace(NUMBER_WORD, (_match, tens: string, ones: string, other: string) => {
    if (other) return other.toLowerCase() === "fifteen" ? "15" : "100";
    return String(UNITS[tens.toLowerCase()] + (ones ? ONES[ones.toLowerCase()] : 0));
  });
}

const NUMBER = String.raw`(?<![\d.$])(\d{1,3}(?:\.\d+)?)`;
const STOCK = String.raw`stocks?|equit(?:y|ies)`;
const BOND = String.raw`bonds?|fixed[\s-]income`;
const CLASS = String.raw`(${STOCK}|${BOND})`;
const CLASS_PAIR = String.raw`${CLASS}\s*(?:\/|-|&|\band\b)\s*${CLASS}`;
const RATIO = String.raw`${NUMBER}\s*%?\s*(?:\/|:|-|\bto\b)\s*${NUMBER}\s*%?(?![\d.])`;
/** Up to three plain words between a ratio and its classes: "portfolio of", "split between". */
const GAP = String.raw`(?:[\s,:]+[a-z]+){0,3}?[\s,:]+`;
const RATIO_THEN_CLASSES = new RegExp(`${RATIO}${GAP}${CLASS_PAIR}\\b`, "gi");
const CLASSES_THEN_RATIO = new RegExp(`\\b${CLASS_PAIR}${GAP}${RATIO}`, "gi");
const SHARE_OF_CLASS = new RegExp(
  String.raw`(?:${NUMBER}\s*(?:%|percent\b|pct\b)|\b(half))\s+(?:(?:in|into)\s+)?${CLASS}\b`,
  "gi",
);
const EVEN_SPLIT = /\b(?:even|equal)\s+split\b|\bsplit\s+(?:evenly|equally)\b/i;
const NAMES_STOCKS = new RegExp(String.raw`\b(?:${STOCK})\b`, "i");
const NAMES_BONDS = new RegExp(String.raw`\b(?:${BOND})\b`, "i");

const isStock = (word: string) => /^(?:stock|equit)/i.test(word);

function statesSplit(split: StockBondSplit, text: string): boolean {
  const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const matches = (stocks: number, bonds: number) =>
    same(stocks, split.stocks) && same(bonds, split.bonds);
  /** The ratio's numbers in the order of its classes, if one class is stocks and one bonds. */
  const ratioFits = (first: string, second: string, class1: string, class2: string) => {
    if (isStock(class1) === isStock(class2)) return false;
    const [a, b] = [Number(first), Number(second)];
    return isStock(class1) ? matches(a, b) : matches(b, a);
  };

  for (const m of text.matchAll(RATIO_THEN_CLASSES)) {
    if (ratioFits(m[1], m[2], m[3], m[4])) return true;
  }
  for (const m of text.matchAll(CLASSES_THEN_RATIO)) {
    if (ratioFits(m[3], m[4], m[1], m[2])) return true;
  }
  const stockShares: number[] = [];
  const bondShares: number[] = [];
  for (const m of text.matchAll(SHARE_OF_CLASS)) {
    const share = m[2] ? 50 : Number(m[1]);
    (isStock(m[3]) ? stockShares : bondShares).push(share);
  }
  if (
    stockShares.some((share) => same(share, split.stocks)) &&
    bondShares.some((share) => same(share, split.bonds))
  )
    return true;
  return (
    same(split.stocks, 50) &&
    same(split.bonds, 50) &&
    text
      .split(/[.;!?]/)
      .some(
        (sentence) =>
          EVEN_SPLIT.test(sentence) && NAMES_STOCKS.test(sentence) && NAMES_BONDS.test(sentence),
      )
  );
}
