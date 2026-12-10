import type { StockBondSplit } from "./types.js";

/**
 * Deterministic check on the router's stock/bond split: the split stands only
 * when the user's own words state its numbers, as a ratio ("60/40", "60-40",
 * "sixty/forty"), as one percentage per share ("70% stocks… 30% bonds", "75
 * percent"), or as halves for 50/50. It does not read which class a number
 * belongs to or which portfolio it describes; the router decides that. It only
 * keeps the router from presenting a split nobody stated as user-specified.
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

const NUMBER = String.raw`(\d{1,3}(?:\.\d+)?)`;
const RATIO = new RegExp(
  String.raw`(?<![\d.$])${NUMBER}\s*%?\s*(?:\/|:|-|to)\s*${NUMBER}(?![\d.])`,
  "gi",
);
const PERCENT = new RegExp(String.raw`(?<![\d.$])${NUMBER}\s*(?:%|percent\b|pct\b)`, "gi");
const HALVES = /\bhalf\b[^.;]*\bhalf\b|\b(?:even|equal)\s+split\b|\bsplit\s+(?:evenly|equally)\b/i;

function statesSplit(split: StockBondSplit, text: string): boolean {
  const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const matchesPair = (a: number, b: number) =>
    (same(a, split.stocks) && same(b, split.bonds)) ||
    (same(a, split.bonds) && same(b, split.stocks));

  for (const match of text.matchAll(RATIO)) {
    if (matchesPair(Number(match[1]), Number(match[2]))) return true;
  }
  const percents = [...text.matchAll(PERCENT)].map((match) => Number(match[1]));
  const hasPercent = (value: number) => percents.some((percent) => same(percent, value));
  if (same(split.stocks, split.bonds)) {
    if (HALVES.test(text)) return true;
    return percents.filter((percent) => same(percent, split.stocks)).length >= 2;
  }
  return hasPercent(split.stocks) && hasPercent(split.bonds);
}
