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
 * The terms a text uses as words of their own, in any plural or verb form
 * ("squeezed", "selling"). A term inside another word ("rug" in "drug") does
 * not count.
 */
export function matchTerms<T extends string>(text: string, terms: readonly T[]): T[] {
  return terms.filter((term) => termPattern(term).test(text));
}

const patterns = new Map<string, RegExp>();

function termPattern(term: string): RegExp {
  let pattern = patterns.get(term);
  if (!pattern) {
    // "squeeze" drops its e before -ing; "rip" may double its last letter.
    const inflected = term.endsWith("e")
      ? `${term.slice(0, -1)}(?:e|es|ed|ing)`
      : `${term}(?:s|es|${term.at(-1)}?(?:ed|ing))?`;
    pattern = new RegExp(`\\b${inflected}\\b`, "i");
    patterns.set(term, pattern);
  }
  return pattern;
}
