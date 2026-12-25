export function topCashtagMentions(
  texts: Iterable<string>,
  options: { exclude?: string; limit?: number } = {},
): string[] {
  const mentionCounts = new Map<string, number>();
  const tickerRegex = /\$([A-Z]{1,5})\b/g;

  for (const text of texts) {
    for (const match of text.matchAll(tickerRegex)) {
      const ticker = match[1];
      if (ticker === options.exclude) continue;
      mentionCounts.set(ticker, (mentionCounts.get(ticker) ?? 0) + 1);
    }
  }

  return [...mentionCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, options.limit ?? 10)
    .map(([ticker]) => ticker);
}

/**
 * Market words built on a sentiment term. Listed one by one because a general
 * rule would also accept "longer", "shorter", "tanker" and "dumpster".
 */
const MARKET_FORMS: Readonly<Record<string, readonly string[]>> = {
  bearish: ["bearishness"],
  bullish: ["bullishness"],
  buy: ["buyer", "buyback", "buyout", "buythedip"],
  "dip buy": ["dip buyer"],
  moon: ["moonshot", "tothemoon"],
  rocket: ["rocketship", "skyrocket"],
  rug: ["rugpull"],
  sell: ["seller", "selloff", "shortseller", "shortselling"],
  short: ["shortseller", "shortselling", "shortsqueeze"],
  squeeze: ["shortsqueeze"],
};

/**
 * How many of the terms appear in the text as words. Plurals, verb endings and
 * the market forms above count ("shorts", "ripping", "selloff"); a term inside
 * an unrelated word ("rug" in "drug", "rip" in "trip") does not.
 */
export function countTermsMentioned(text: string, terms: readonly string[]): number {
  return terms.filter((term) =>
    [term, ...(MARKET_FORMS[term] ?? [])].some((form) =>
      new RegExp(`\\b${form}(?:${form.at(-1)}?(?:ed|ing)|e?s|d)?\\b`, "i").test(text),
    ),
  ).length;
}
