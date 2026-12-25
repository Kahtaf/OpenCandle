import { FINANCE_ACRONYM_DICTIONARY } from "./symbol-disambiguator.js";
import type { ExtractedEntities } from "./types.js";

const COMMON_WORDS = new Set([
  "I",
  "A",
  "AN",
  "AM",
  "AS",
  "AT",
  "BE",
  "BY",
  "DO",
  "GO",
  "IF",
  "IN",
  "IS",
  "IT",
  "ME",
  "MY",
  "NO",
  "OF",
  "ON",
  "OR",
  "SO",
  "TO",
  "UP",
  "US",
  "WE",
  "THE",
  "AND",
  "BUT",
  "FOR",
  "NOT",
  "ALL",
  "ARE",
  "CAN",
  "HAD",
  "HAS",
  "HER",
  "HIM",
  "HIS",
  "HOW",
  "ITS",
  "LET",
  "MAY",
  "NEW",
  "NOW",
  "OLD",
  "OUR",
  "OWN",
  "SAY",
  "SHE",
  "TOO",
  "USE",
  "WAY",
  "WHO",
  "BOY",
  "DID",
  "GET",
  "HAS",
  "HIM",
  "OUT",
  "PUT",
  "RUN",
  "SET",
  "TOP",
  "WHY",
  "BIG",
  "END",
  "FAR",
  "FEW",
  "GOT",
  "LOW",
  "MAN",
  "OFF",
  "PAY",
  "TRY",
  "TWO",
  "BUY",
  "DOES",
  "ETF",
  "ETFS",
  // Technical analysis acronyms
  "SMA",
  "EMA",
  "RSI",
  "MACD",
  "OBV",
  "ATR",
  "ADX",
  "VWAP",
  // Fundamental analysis acronyms
  "DCF",
  "FCF",
  "ROE",
  "ROA",
  "ROI",
  "EPS",
  "NAV",
  "WACC",
  "EBIT",
  // Regulatory / source / finance acronyms that are not tickers in natural language
  "IV",
  "HV",
  "ITM",
  "OTM",
  "ATM",
  "IPO",
  "SEC",
  "FED",
  "FOMC",
  "IRS",
  "ECB",
  "BOE",
  "BOJ",
  "GDP",
  "CPI",
  "PPI",
  "FX",
  "NDA",
  "YTD",
  "BEST",
  "WHAT",
  "WITH",
  "THAT",
  "THIS",
  "FROM",
  "HAVE",
  "BEEN",
  "SOME",
  "THEM",
  "THAN",
  "LIKE",
  "JUST",
  "OVER",
  "ALSO",
  "BACK",
  "MUCH",
  "MOST",
  "ONLY",
  "VERY",
  "WHEN",
  "COME",
  "MAKE",
  "FIND",
  "HERE",
  "KNOW",
  "TAKE",
  "WANT",
  "GIVE",
  "GOOD",
  "CALL",
  "PUTS",
  "SAFE",
  "RISK",
  "LONG",
  "TERM",
  "NEXT",
  "SHOW",
  "LAST",
]);

const AMBIGUOUS_CONCEPT_TICKERS = new Set(["AI", "CPI", "FRED", "GUI", "MA"]);
export const CURRENCY_CODES = new Set(["USD", "CAD", "EUR", "GBP", "AUD", "JPY", "CHF"]);
const LOWERCASE_FINANCE_TERMS = new Set([
  "bond",
  "bonds",
  "cash",
  "rate",
  "rates",
  "cuts",
  // Trading verbs written in lowercase are actions, not tickers — "sell
  // calls" must not mint a SELL symbol. Uppercase ticker extraction is
  // unaffected, so a genuine $SELL / "SELL" ticker still resolves.
  "sell",
  "buy",
  "hold",
  "write",
  "roll",
  "trim",
  "gold",
  "oil",
  "stock",
  "stocks",
  "fund",
  "funds",
  "etf",
  "etfs",
  "puts",
  "calls",
  "option",
  "options",
  // Per-share wording ("$150 per share", "each share") is not a ticker.
  "per",
  "each",
]);

/** An English or finance word that names a ticker only when the user marks it as one. */
export function isOrdinaryWord(word: string): boolean {
  return COMMON_WORDS.has(word.toUpperCase()) || LOWERCASE_FINANCE_TERMS.has(word.toLowerCase());
}

export function extractEntities(input: string): ExtractedEntities {
  const symbols = extractSymbols(input);
  const heldSymbol = extractHeldSymbol(input, symbols);
  const catalystSymbols = heldSymbol ? symbols.filter((symbol) => symbol !== heldSymbol) : [];
  return {
    symbols,
    budget: extractBudget(input),
    maxPremium: extractMaxPremium(input),
    costBasis: extractCostBasis(input),
    shareQuantity: extractShareQuantity(input),
    direction: extractDirection(input),
    riskProfile: extractRiskProfile(input),
    dteHint: extractDteHint(input, symbols),
    optionStrategy: extractOptionStrategy(input),
    heldSymbol,
    catalystSymbols: catalystSymbols.length > 0 ? catalystSymbols : undefined,
    timeHorizon: extractTimeHorizon(input),
    assetScope: extractAssetScope(input),
    positionCount: extractPositionCount(input),
    maxSinglePositionPct: extractMaxSinglePositionPct(input),
    compareMetrics: extractCompareMetrics(input),
  };
}

/** The scales an amount may be written in. "$5 M&A" and "$5 b/c" name none. */
const SCALE = `(?:k|thou(?:sands?)?|grand|mm|mil(?:l|lions?)?|mln|mio|bn|bil(?:lions?)?|bln|[mb](?!&|/c\\b))`;
/** Any word for a scale, read above or not: "trillion", "hundred", "milion". */
const SCALE_WORD = String.raw`(?:(?:mil|bil|tril|thou)\w*|mln|mio|bln|trn|tn|bn|mm|grand|hundreds?|dozen|lakhs?|crores?)\b`;
/**
 * More of the number after its first digits: "$1.5 [trillion]", "$1 [to 2
 * million]", "$5[-10k]", "$1 [and a half million]".
 */
const UNREAD_SCALE = String.raw`(?:(?:[\s\d,/$–-]|\.(?!\s)|(?:and|a|half|to|or)\b)*${SCALE_WORD}|\s*(?:(?:[-–]|to|or)\s*\$?\s*\d[\d.,]*\s*)?[kmbtg]\b(?!&|\/c\b))`;
/**
 * A whole amount and its scale, as two capture groups. It never ends inside a
 * longer number or word, and never drops a scale it cannot read: "$1.5xyz" and
 * "$1.5 trillion" are no amount rather than "$1" and "$1.5".
 */
const AMOUNT = String.raw`(\d+(?:,\d+)*(?:\.\d+)?)(?:[\s-]*(${SCALE})|(?!${UNREAD_SCALE}))(?!\w|[.,]\d)`;
const DOLLAR_AMOUNT = new RegExp(String.raw`^\$\s*${AMOUNT}`, "i");
/** "$1.5 MIL": an amount whose spaced scale word would read as a ticker. */
const DOLLAR_SCALE_WORD = new RegExp(String.raw`\$\s*\d[\d.,]*[\s-]*(?![a-z]\b)${SCALE}\b`, "gi");
const DOLLAR_WORD_AMOUNT = new RegExp(String.raw`(?<![\w.,])${AMOUNT}\s+dollars?\b`, "i");
const K_AMOUNT = /(?<![\w.,])(\d+(?:,\d+)*(?:\.\d+)?)\s*(k)\b/i;
/** A word such as "$1.5M" or "10K," whose letters scale a number. */
const SCALED_NUMBER_WORD = /\d(?:K|M|MM|B|BN)\W*$/;

function amountValue(digits: string, scale: string | undefined): number {
  const base = parseFloat(digits.replace(/,/g, ""));
  const letter = scale?.[0].toLowerCase();
  if (letter === "k" || letter === "t" || letter === "g") return base * 1_000;
  if (letter === "m") return base * 1_000_000;
  if (letter === "b") return base * 1_000_000_000;
  return base;
}

export function extractBudget(input: string): number | undefined {
  if (
    /\b(?:at|above|below|under|over|near)\s+\$\s*[\d,]+(?:\.\d+)?\s*([kK])?\b/i.test(input) &&
    !hasBudgetContext(input)
  ) {
    return undefined;
  }

  // "$10,000", "$10k", "$1.5M"; then "10k"; then "10,000 dollars". Where the
  // first dollar amount cannot be read whole, no other number stands in for it.
  const dollarAt = input.search(/\$\s*\d/);
  const match =
    dollarAt >= 0
      ? input.slice(dollarAt).match(DOLLAR_AMOUNT)
      : (input.match(K_AMOUNT) ?? input.match(DOLLAR_WORD_AMOUNT));
  const start = dollarAt >= 0 ? dollarAt : (match?.index ?? 0);
  if (!match || isNonBudgetDollarAmount(input, start, match[0].length)) {
    return undefined;
  }
  return amountValue(match[1], match[2]);
}

function hasBudgetContext(input: string): boolean {
  return /\b(?:budget|invest|allocate|portfolio|cash|capital|with|have|spend|put\s+to\s+work)\b/i.test(
    input,
  );
}

/** "AAPL at $150": a price, unless the amount is what a budget is set at. */
const PRICE_LEAD = /(?:\bat|@)\s*(?:about|around|roughly)?\s*$/i;
const BUDGET_LEAD =
  /\b(?:budget|capital|cash|funds|spending|limit)\s+(?:\w+\s+){0,2}at\s+(?:about\s+|around\s+|roughly\s+)?$/i;

function isNonBudgetDollarAmount(input: string, start: number, length: number): boolean {
  const before = input.slice(Math.max(0, start - 32), start);
  const after = input.slice(start + length, start + length + 24);
  return (
    (PRICE_LEAD.test(before) && !BUDGET_LEAD.test(before)) ||
    /\b(?:average\s+cost|avg\s+cost|cost\s*basis|basis|entry(?:\s*price)?|worth|valued?\s+at|pays?|dividends?\s+of|gained|lost|received|made|profit\s+of|up|down|trading\s+(?:at|around|near))\s*(?:is|at|of|:)?\s*$/i.test(
      before,
    ) ||
    /^\s*(?:total\s+)?(?:premium|max\s+premium|average\s+cost|avg\s+cost|cost\s*basis|basis|entry(?:\s*price)?|per\s+share|in\s+dividends?|profit|gain|loss)\b/i.test(
      after,
    )
  );
}

function extractSymbols(input: string): string[] {
  const symbols: string[] = [];
  const addSymbol = (
    raw: string | undefined,
    options: { lowercaseContext?: boolean; explicitTicker?: boolean } = {},
  ) => {
    const symbol = raw?.toUpperCase();
    if (options.lowercaseContext && LOWERCASE_FINANCE_TERMS.has(String(raw || "").toLowerCase())) {
      return;
    }
    if (
      symbol &&
      !options.explicitTicker &&
      CURRENCY_CODES.has(symbol) &&
      isCurrencyCodeUsage(input, symbol)
    ) {
      return;
    }
    if (
      symbol &&
      symbol.length >= 1 &&
      symbol.length <= 5 &&
      /^[A-Z]+$/.test(symbol) &&
      (!COMMON_WORDS.has(symbol) ||
        (options.explicitTicker && FINANCE_ACRONYM_DICTIONARY.has(symbol))) &&
      !isAmbiguousConceptUsage(input, symbol) &&
      !symbols.includes(symbol)
    ) {
      symbols.push(symbol);
    }
  };

  // Match $TICKER patterns
  const dollarTickers = input.matchAll(/\$([A-Za-z]{1,5})\b/g);
  for (const match of dollarTickers) {
    addSymbol(match[1], { explicitTicker: true });
  }

  // Match explicit lowercase ticker contexts without treating arbitrary short
  // words as symbols.
  const lowercaseCompare = input.match(
    /\bcompare\s+([a-z]{1,5})\s+(?:and|vs\.?|versus)\s+([a-z]{1,5})\b/i,
  );
  if (lowercaseCompare) {
    addSymbol(lowercaseCompare[1], { lowercaseContext: true });
    addSymbol(lowercaseCompare[2], { lowercaseContext: true });
  }
  const lowercaseTickerContext = input.matchAll(
    /\b(?:analy[sz]e|quote|ticker)\s+\$?([a-z]{1,5})\b|\b\$?([a-z]{1,5})\s+(?:ticker|stock|shares?|quote|options?|calls?|puts?)\b/gi,
  );
  for (const match of lowercaseTickerContext) {
    addSymbol(match[1] ?? match[2], { lowercaseContext: true, explicitTicker: true });
  }
  const lowercaseHeldPosition = input.matchAll(
    /\b(?:own|hold|holding|long|protect|hedge|have)\s+\d+(?:,\d{3})*\s+shares?\s+(?:of\s+)?\$?([a-z]{1,5})\b|\b\d+(?:,\d{3})*\s+shares?\s+of\s+\$?([a-z]{1,5})\b/gi,
  );
  for (const match of lowercaseHeldPosition) {
    const raw = match[1] ?? match[2];
    if (raw && raw !== raw.toUpperCase()) {
      addSymbol(raw, { lowercaseContext: true });
    }
  }

  // Match standalone uppercase tickers (1-5 chars, all caps)
  const words = input.replace(DOLLAR_SCALE_WORD, " ").split(/[\s,]+/);
  for (const word of words) {
    if (SCALED_NUMBER_WORD.test(word)) continue;
    const cleaned = word.replace(/[^A-Za-z]/g, "");
    if (cleaned === cleaned.toUpperCase()) {
      addSymbol(cleaned);
    }
  }

  return symbols;
}

export function isCurrencyCodeUsage(input: string, symbol: string): boolean {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `\\b(?:average\\s+cost|avg\\s+cost|cost\\s+basis|entry\\s+price|currency|denominated|dollars?|per\\s+share|base\\s+currency|cash)\\b[^.?!]{0,80}\\b${escaped}\\b|\\b${escaped}\\b[^.?!]{0,40}\\b(?:currency|dollars?|cash|base\\s+currency)\\b`,
    "i",
  ).test(input);
}

export function isAmbiguousConceptUsage(input: string, symbol: string): boolean {
  if (!AMBIGUOUS_CONCEPT_TICKERS.has(symbol)) return false;
  if (new RegExp(`\\$${symbol}\\b`).test(input)) return false;
  if (symbol === "MA") {
    return isMovingAverageUsage(input);
  }
  if (
    new RegExp(
      `\\b(?:analyze|quote|ticker|stock|shares?|options?|calls?|puts?)\\s+${symbol}\\b|\\b${symbol}\\s+(?:ticker|stock|shares?|quote|options?|calls?|puts?)\\b`,
      "i",
    ).test(input)
  ) {
    return false;
  }
  return true;
}

function isMovingAverageUsage(input: string): boolean {
  return (
    /\bmoving\s+averages?\b/i.test(input) ||
    /\b(?:simple|exponential|weighted|day|daily|week|weekly|month|monthly|\d+\s*(?:d|day|days|w|week|weeks)?)\s+MA\b/i.test(
      input,
    ) ||
    /\bMA\s+(?:crossover|cross|signal|signals|strategy|trend|trends|line|lines)\b/i.test(input) ||
    /\bM&A\b/.test(input)
  );
}

function extractMaxPremium(input: string): number | undefined {
  const lower = input.toLowerCase();
  if (!/\bpremium\b/.test(lower)) return undefined;

  const match = input.match(PREMIUM_LIMIT) ?? input.match(LEADING_PREMIUM);
  return match ? amountValue(match[1], match[2]) : undefined;
}

/** What makes a limit a time, count or level rather than a premium: "30 days", "30-45 DTE", "20%". */
const NOT_A_PREMIUM = String.raw`(?!\s*(?:(?:-|–|to)\s*\d+\s*)?-?\s*(?:%|(?:percent|pct|dte|days?|weeks?|months?|years?|contracts?|shares?|delta|strikes?)\b))`;
const PREMIUM_LIMIT = new RegExp(
  String.raw`\b(?:under|below|less\s+than|max(?:imum)?|up\s+to)\s+\$?\s*${AMOUNT}${NOT_A_PREMIUM}`,
  "i",
);
const LEADING_PREMIUM = new RegExp(String.raw`\$\s*${AMOUNT}\s*(?:premium|max\s*premium)\b`, "i");

function extractHeldSymbol(input: string, symbols: string[]): string | undefined {
  const patterns = [
    /\b(?:i\s+)?(?:have|own|hold|holding|long)\s+\d+(?:,\d{3})*\s+shares?\s+(?:of\s+)?\$?([A-Za-z]{1,5})\b/i,
    /\b(?:my\s+)?\d+(?:,\d{3})*\s+\$?([A-Za-z]{1,5})\s+shares?\b/i,
    /\b(?:i\s+)?(?:have|own|hold|holding|long)\s+\$?([A-Za-z]{1,5})\b/i,
    /\bmy\s+\$?([A-Za-z]{1,5})\s+(?:position|shares?|stock)\b/i,
  ];
  for (const pattern of patterns) {
    const match = input.match(pattern);
    const symbol = match?.[1]?.toUpperCase();
    if (symbol && symbols.includes(symbol)) return symbol;
  }
  return undefined;
}

function extractShareQuantity(input: string): number | undefined {
  const match = input.match(/\b(\d{1,3}(?:,\d{3})*|\d{1,6})\s+shares?\b/i);
  if (!match) return undefined;
  const value = parseInt(match[1].replace(/,/g, ""), 10);
  return Number.isFinite(value) ? value : undefined;
}

function extractCostBasis(input: string): number | undefined {
  return extractCostBasisStatement(input)?.value;
}

const TOTAL_BEFORE = /\b(?:total|overall|combined|aggregate)\s+$/i;
const TOTAL_AFTER = /^\s*\(?\s*(?:(?:in|as\s+a)\s+)?(?:total|overall|altogether|combined)\b/i;

/**
 * The per-share cost basis the text states, with the words it was read from
 * (`span`). An amount called a total is none: only the router reads which
 * shares it paid for.
 */
export function extractCostBasisStatement(
  input: string,
): { value: number; span: string } | undefined {
  const match =
    input.match(
      /\b(?:cost\s*basis|basis|entry(?:\s*price)?)\s*(?:is|at|of|:)?\s*\$?\s*([\d,]+(?:\.\d+)?)\b/i,
    ) ?? input.match(/\$\s*([\d,]+(?:\.\d+)?)\s*(?:cost\s*basis|basis|entry(?:\s*price)?)\b/i);
  if (!match) return undefined;
  const start = match.index ?? 0;
  if (
    TOTAL_BEFORE.test(input.slice(0, start)) ||
    TOTAL_AFTER.test(input.slice(start + match[0].length))
  ) {
    return undefined;
  }
  const value = parseFloat(match[1].replace(/,/g, ""));
  return Number.isFinite(value) ? { value, span: match[0] } : undefined;
}

function extractDirection(input: string): "bullish" | "bearish" | undefined {
  const lower = input.toLowerCase();
  if (/\bcalls?\b(?!\s+out\b)/.test(lower) || /\bbullish\b/.test(lower)) return "bullish";
  if (/\bputs?\b/.test(lower) || /\bbearish\b/.test(lower)) return "bearish";
  return undefined;
}

function extractRiskProfile(input: string): string | undefined {
  const lower = input.toLowerCase();
  if (
    /\bconservative\b/.test(lower) ||
    /\brisk\s*averse\b/.test(lower) ||
    /\bsafe[r]?\b/.test(lower)
  ) {
    return "conservative";
  }
  if (
    /\baggressive\b/.test(lower) ||
    /\bhigh\s*risk\b/.test(lower) ||
    /\b(?:can|could|willing to)\s+(?:tolerate|accept|handle)\s+(?:large|major|substantial|significant)\s+(?:drawdowns?|volatility|losses?)\b/.test(
      lower,
    )
  ) {
    return "aggressive";
  }
  if (/\bbalanced\b/.test(lower) || /\bmoderate\b/.test(lower)) {
    return "balanced";
  }
  return undefined;
}

function isNegatedDteQualifier(input: string, qualifierIndex: number): boolean {
  const clauseBoundary = Math.max(
    input.lastIndexOf(";", qualifierIndex - 1),
    input.lastIndexOf(",", qualifierIndex - 1),
    input.lastIndexOf(".", qualifierIndex - 1),
    input.lastIndexOf("!", qualifierIndex - 1),
    input.lastIndexOf("?", qualifierIndex - 1),
  );
  const prefix = input.slice(clauseBoundary + 1, qualifierIndex);
  const qualifierScope = prefix.split(/\b(?:and|but|then)\b/).at(-1) ?? prefix;
  return /\b(?:don't|don’t|do\s+not|not|never|avoid|exclude|excluding|without)\b/.test(
    qualifierScope,
  );
}

function isLookbackQualifier(input: string, qualifierEnd: number): boolean {
  const suffix = input.slice(qualifierEnd);
  return /^\s+of\s+(?:price|market|trading|historical|return|volatility|volume|data|history)\b/.test(
    suffix,
  );
}

const NUMBER_WORDS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const COUNT = String.raw`(?:\d+|${NUMBER_WORDS.join("|")})`;

/**
 * "6 weeks", "3-4 weeks", "within 3 months": an optional upper-bound phrase, a
 * count, an optional second count, and the unit, as four capture groups.
 */
const EXPIRY_SPAN = String.raw`\b(?:(within|up\s+to|no\s+more\s+than|at\s+most|max(?:imum)?|less\s+than|under)\s+)?(${COUNT})(?:\s*(?:[-–]|to|or)\s*(${COUNT}))?[\s-]*(week|month)(s?)\b`;

export interface ExpirySpan {
  /** The upper-bound phrase before the count ("within", "less than"). */
  bound?: string;
  low: number;
  high: number;
  unit: "week" | "month";
}

/** The first span of weeks or months an expiry hint states with a number. */
export function parseExpirySpan(hint: string): ExpirySpan | undefined {
  const match = new RegExp(EXPIRY_SPAN).exec(hint.toLowerCase());
  if (!match) return undefined;
  const count = (raw: string) => NUMBER_WORDS.indexOf(raw) + 1 || Number(raw);
  const first = count(match[2]);
  const second = match[3] === undefined ? first : count(match[3]);
  return {
    bound: match[1],
    low: Math.min(first, second),
    high: Math.max(first, second),
    unit: match[4] as ExpirySpan["unit"],
  };
}

/** Words that may stand between "3-month" and "calls", besides a ticker. */
const OPTION_MODIFIER = String.raw`(?:dated|covered|cash[\s-]+secured|protective|naked|long|short|otm|itm|atm|(?:out[\s-]+of|at|in)[\s-]+the[\s-]+money|iron|stock|equity|index)`;
/** A traded option, not a market statistic such as "put/call ratio" or "call volume". */
const OPTION_WORD = String.raw`(?:calls?|puts?|options?|straddles?|strangles?|condors?)\b(?!\s*\/|\s+(?:ratio|skew|volume|open\s+interest|iv|implied)\b)`;
/** "3 weeks out", "3 weeks to expiry", "3-month expiration"; not "3 weeks out of 4". */
const EXPIRY_AFTER_SPAN =
  /^[\s-]+(?:out\b(?!\s+of\b(?!\s+the[\s-]+money))|dte\b|(?:(?:to|until|till)\s+)?expir(?:y|ies|ation|ations|ing)\b)/;
/** "expiring in", "expiration around", "expiry:". */
const EXPIRY_BEFORE_SPAN =
  /\b(?:expir(?:y|ies|e|es|ing|ation|ations)|dte)(?:\s+(?:date|window|of|is|in|at|about|around|roughly))*\s*:?\s*$/;
/** "earnings are [3 weeks out]": when an event falls, not when an option expires. */
const EVENT_BEFORE_SPAN =
  /\b(?:earnings|reports?|results|meeting|event|launch|split|dividend)(?:\s+(?:date|call))?(?:\s+(?:is|are|still|only|just|about|around|roughly))*\s*$/;

/** "3 weeks ago", "3-4 weeks in a row": time that has passed. */
const ELAPSED_AFTER_SPAN = /^\s+(?:ago|earlier|straight|running|in\s+a\s+row)\b/;

/** Whether the words around a numbered span say it is an option's expiry. */
function spanNamesExpiry(before: string, after: string, singular: boolean, tickers: string[]) {
  if (ELAPSED_AFTER_SPAN.test(after)) return false;
  if (EXPIRY_BEFORE_SPAN.test(before)) return true;
  if (EXPIRY_AFTER_SPAN.test(after)) return !EVENT_BEFORE_SPAN.test(before);
  // "3-month MSFT calls"; the plural in "down for 3 months, calls" is not one.
  // In "3-month trend puts MSFT at risk" and "12-month PT calls for a gain" the
  // option word is a verb.
  const ticker = String.raw`\$?(?:${tickers.join("|")})`;
  const verb = String.raw`puts\s+(?:${ticker}|it|the)|calls\s+for\s+(?:an?|the|\$?\d+)`;
  const between = [OPTION_MODIFIER];
  if (tickers.length > 0) between.push(String.raw`${ticker}(?!\s+(?:${verb})\b)`);
  return (
    singular &&
    new RegExp(String.raw`^(?:[\s-]+(?:${between.join("|")}))*[\s-]+${OPTION_WORD}`).test(after)
  );
}

/** An expiry stated some other way than by a numbered span. */
const OTHER_EXPIRY =
  /\b(?:month(?:ly|lies|s)?|week(?:ly|lies|s)?|days?|dte|leaps?|long[\s-]*dated)\b/;
/** "earnings this week": when an event falls, so no rival to a stated expiry. */
const EVENT_DATE = /\bearnings?\s+(?:\w+\s+){0,2}(?:this|next)\s+(?:week|month)\b/g;
/**
 * One mention of options, with paired forms ("call options", "calls or puts")
 * taken together. "put $500 into" is the verb.
 */
const OPTION_MENTION = new RegExp(
  String.raw`\b(?!put\s+(?:\$|\d|(?:my|some|it|money)\b))${OPTION_WORD}(?:\s+(?:(?:and|or|vs\.?|versus)\s+)?${OPTION_WORD})*`,
  "g",
);

/**
 * The user's numbered expiry, in the words `parseExpirySpan` reads back. None
 * when the text also states another expiry or mentions options again: the span
 * may then describe a contract already held, sold or ruled out.
 */
function extractExpirySpan(lower: string, symbols: string[]): string | undefined {
  const tickers = symbols.map((symbol) => symbol.toLowerCase());
  const hints = new Set<string>();
  let rest = lower.replace(EVENT_DATE, " ");
  for (const match of lower.matchAll(new RegExp(EXPIRY_SPAN, "g"))) {
    const [span, bound, low, high, unit, plural] = match;
    const before = lower.slice(0, match.index);
    const after = lower.slice(match.index + span.length);
    rest = rest.replace(span, " ");
    if (isLookbackQualifier(lower, match.index + span.length)) continue;
    if (bound !== undefined && isNegatedDteQualifier(lower, match.index)) continue;
    const range = high === undefined ? low : `${low}-${high}`;
    // A range of weeks is taken as the expiry, whatever else the text states,
    // unless it reads as elapsed time ("fell in 3-4 weeks").
    if (
      bound === undefined &&
      unit === "week" &&
      high !== undefined &&
      !ELAPSED_AFTER_SPAN.test(after) &&
      !EVENT_BEFORE_SPAN.test(before) &&
      (EXPIRY_BEFORE_SPAN.test(before) ||
        !/\b(?:in|over|for|after|since|during)\s+(?:the\s+)?$/.test(before))
    ) {
      return `${range} weeks`;
    }
    // "calls under 6 weeks" can only limit the expiry.
    const namesExpiry =
      spanNamesExpiry(before, after, plural === "", tickers) ||
      (bound !== undefined && /\b(?:calls?|puts?|options?)\s+$/.test(before));
    if (!namesExpiry) continue;
    const units = /^(?:1|one)$/.test(range) ? unit : `${unit}s`;
    hints.add(`${bound === undefined ? "" : `${bound} `}${range} ${units}`);
  }
  const contested =
    hints.size > 1 || OTHER_EXPIRY.test(rest) || [...rest.matchAll(OPTION_MENTION)].length > 1;
  return contested ? undefined : [...hints][0];
}

/** "52-week high", "50 day moving average", "the last 6 weeks": price history, not an expiry. */
const PRICE_HISTORY_SPAN = new RegExp(
  String.raw`\b${COUNT}[\s-]*(?:day|week|month)s?\s+(?:highs?|lows?|range|sma|ema|ma|average|moving\s+average)\b|\b(?:last|past|previous|trailing)\s+${COUNT}[\s-]*(?:day|week|month)s?\b`,
  "g",
);

function extractDteHint(input: string, symbols: string[]): string | undefined {
  const lower = input.toLowerCase().replace(PRICE_HISTORY_SPAN, " ");
  const withinDaysMatches = lower.matchAll(
    /\b(?:within|up\s+to|no\s+more\s+than|at\s+most|max(?:imum)?)\s+(\d+)\s*(?:dte|days?)\b/g,
  );
  for (const withinDays of withinDaysMatches) {
    if (
      !isNegatedDteQualifier(lower, withinDays.index) &&
      !isLookbackQualifier(lower, withinDays.index + withinDays[0].length)
    ) {
      return `0-${withinDays[1]} days`;
    }
  }
  const withinWeeksMatches = lower.matchAll(
    /\b(?:within|up\s+to|no\s+more\s+than|at\s+most|max(?:imum)?)\s+(\d+|one|two|three|four)\s*weeks?\b/g,
  );
  for (const withinWeeks of withinWeeksMatches) {
    if (
      !isNegatedDteQualifier(lower, withinWeeks.index) &&
      !isLookbackQualifier(lower, withinWeeks.index + withinWeeks[0].length)
    ) {
      const namedWeekCounts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
      const weekCount = namedWeekCounts[withinWeeks[1]] ?? Number(withinWeeks[1]);
      return `0-${weekCount * 7} days`;
    }
  }
  const explicitDays = lower.match(/\b(\d+)\s*(?:-|to|or)\s*(\d+)\s*(?:dte|days?)\b/);
  if (explicitDays) return `${explicitDays[1]}-${explicitDays[2]} days`;
  // An explicit user span ("1-2 weeks out") must outrank the
  // catalyst-derived event_week inference below; a same-day earnings
  // mention otherwise collapses the requested horizon to 0-7 days
  // (historical "1-2 weeks DTE preservation" loss class).
  const explicitSpan = extractExpirySpan(lower, symbols);
  if (explicitSpan) return explicitSpan;
  if (/\bmonth(?:ly)?\b/.test(lower)) return "month";
  if (
    /\bearnings?\b.*\b(?:today|tonight|this\s+week)\b|\b(?:today|tonight|this\s+week)\b.*\bearnings?\b/.test(
      lower,
    )
  )
    return "event_week";
  if (/\bleaps?\b/i.test(lower) || /\blong[\s-]*dated\b/.test(lower)) return "leaps";
  if (/\bweek(?:ly|s?)?\b/.test(lower)) return "week";
  return undefined;
}

function extractOptionStrategy(input: string): ExtractedEntities["optionStrategy"] | undefined {
  const lower = input.toLowerCase();
  if (/\bcovered\s+calls?\b/.test(lower)) return "covered_call";
  if (
    /\bsell(?:ing)?\s+calls?\s+against\b/.test(lower) &&
    /\b(?:my|owned?|hold(?:ing)?|shares?|position)\b/.test(lower)
  ) {
    return "covered_call";
  }
  if (/\b(?:protective|married)\s+puts?\b/.test(lower)) return "protective_put";
  if (
    /\b(?:hedge|protect|protection|insurance)\b/.test(lower) &&
    /\bputs?\b/.test(lower) &&
    /\b(?:own|hold|holding|long|shares?|position)\b/.test(lower)
  ) {
    return "protective_put";
  }
  return undefined;
}

function extractTimeHorizon(input: string): string | undefined {
  const lower = input.toLowerCase();
  const explicitMonths = lower.match(/\b(\d+)\s*[- ]?\s*(?:month|months|mo|mos)\b/);
  if (explicitMonths) return `${explicitMonths[1]}mo`;
  const explicitYears = lower.match(/\b(\d+)\s*[- ]?\s*(?:year|years|yr|yrs)\b/);
  if (explicitYears) return `${explicitYears[1]}_years`;
  if (/\bshort[\s-]*term\b/.test(lower) || /\bday[\s-]*trad/i.test(lower)) return "short";
  if (/\blong[\s-]*term\b/.test(lower) || /\bbuy[\s-]*and[\s-]*hold\b/.test(lower)) return "long";
  return undefined;
}

function extractAssetScope(input: string): string | undefined {
  const lower = input.toLowerCase();
  if (/\bstocks?\s*(?:\+|and)\s*etfs?\b/.test(lower)) return "stocks_and_etfs";
  if (/\bstocks?\s*(?:\+|and)\s*crypto(?:currencies)?\b/.test(lower)) {
    return "stocks_and_crypto";
  }
  if (
    /\betfs?\s*(?:\+|and)\s*crypto(?:currencies)?\b/.test(lower) ||
    /\bcrypto(?:currencies)?\s*(?:\+|and)\s*etfs?\b/.test(lower)
  ) {
    return "etfs_and_crypto";
  }
  if (/\bstocks?\s+only\b/.test(lower)) return "stocks_only";
  if (/\b(?:u\.?s\.?\s+stocks?|individual\s+stocks?)\b/.test(lower)) return "stocks_only";
  if (/\betfs?\b/.test(lower)) return "etf_focused";
  if (/\bfunds?\b/.test(lower)) return "fund_focused";
  if (/\bindex\s+(?:funds?|products?)\b/.test(lower)) return "index_focused";
  return undefined;
}

function extractPositionCount(input: string): number | undefined {
  const match = input.match(/\b(\d{1,2})\s+positions?\b/i);
  if (!match) return undefined;
  const count = Number(match[1]);
  return count >= 1 && count <= 50 ? count : undefined;
}

function extractMaxSinglePositionPct(input: string): number | undefined {
  const match = input.match(
    /\bmax(?:imum)?\s+(\d{1,3}(?:\.\d+)?)\s*%\s+(?:per|for (?:any|each))\s+(?:position|holding)\b/i,
  );
  if (!match) return undefined;
  const percent = Number(match[1]);
  return percent > 0 && percent <= 100 ? percent : undefined;
}

const STOCK_WORD = "(?:stocks?|equit(?:y|ies))";
const BOND_WORD = String.raw`(?:bonds?|fixed[\s-]income)`;
const PAIR_JOIN = String.raw`\s*(?:\/|-|&|and)\s*`;
/** "stock and bond" or "bond/stock". */
const NAMES_CLASS_PAIR = new RegExp(
  `(?:${STOCK_WORD}${PAIR_JOIN}${BOND_WORD}|${BOND_WORD}${PAIR_JOIN}${STOCK_WORD})`,
  "i",
);

/** Whether the text names stocks and bonds as a pair ("stock and bond", "bonds/equities"). */
export function namesStockBondClasses(input: string): boolean {
  return NAMES_CLASS_PAIR.test(input);
}

function extractCompareMetrics(input: string): string[] | undefined {
  const lower = input.toLowerCase();
  const metrics: string[] = [];
  if (/\bsentiment\b/.test(lower)) metrics.push("sentiment");
  if (/\b(?:macro\s*)?hedg(?:e|ing)\b/.test(lower)) metrics.push("macro_hedge");
  if (/\b(?:rates?|rate\s*cuts?|fed|federal\s+funds?|interest\s+rates?)\b/.test(lower))
    metrics.push("interest_rates");
  if (
    /\b(?:overlap|same\s+stuff|same\s+holdings|concentration|too\s+much\s+of\s+the\s+same)\b/.test(
      lower,
    )
  )
    metrics.push("overlap");
  return metrics.length > 0 ? metrics : undefined;
}
