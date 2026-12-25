export const BULLISH_TERMS = [
  "moon",
  "buy",
  "undervalued",
  "breakout",
  "calls",
  "bullish",
  "rocket",
  "diamond hands",
  "accumulate",
  "dip buy",
  "long",
  "rip",
  "squeeze",
] as const;

export const BEARISH_TERMS = [
  "crash",
  "overvalued",
  "sell",
  "selloff",
  "puts",
  "bearish",
  "bubble",
  "dump",
  "short",
  "bagholding",
  "exit",
  "drill",
  "tank",
  "rug",
  "rugpull",
] as const;

/**
 * Market words built on a term, counted as that term. Listed one by one because
 * a general rule would also accept "longer", "shorter", "tanker" and "dumpster".
 */
const MARKET_FORMS: Readonly<Record<string, readonly string[]>> = {
  bearish: ["bearishness"],
  bullish: ["bullishness"],
  buy: ["buyer", "buyback", "buyout", "buythedip"],
  "dip buy": ["dip buyer"],
  moon: ["moonshot", "tothemoon"],
  rocket: ["rocketship", "skyrocket"],
  sell: ["seller", "shortseller", "shortselling"],
  short: ["shortseller", "shortselling", "shortsqueeze"],
  squeeze: ["shortsqueeze"],
};

/**
 * The terms a text uses as words of their own, in any plural or verb form
 * ("squeezed", "selling") or a market form above ("sellers"). A term inside
 * another word ("rug" in "drug") does not count.
 */
export function matchTerms<T extends string>(text: string, terms: readonly T[]): T[] {
  return terms.filter((term) => termPattern(term).test(text));
}

const patterns = new Map<string, RegExp>();

function termPattern(term: string): RegExp {
  let pattern = patterns.get(term);
  if (!pattern) {
    const forms = [term, ...(MARKET_FORMS[term] ?? [])].map(inflected);
    pattern = new RegExp(`\\b(?:${forms.join("|")})\\b`, "i");
    patterns.set(term, pattern);
  }
  return pattern;
}

function inflected(word: string): string {
  // "squeeze" drops its e before -ing; "rip" may double its last letter.
  return word.endsWith("e")
    ? `${word.slice(0, -1)}(?:e|es|ed|ing)`
    : `${word}(?:s|es|${word.at(-1)}?(?:ed|ing))?`;
}
