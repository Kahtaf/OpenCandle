import { escapeRegExp } from "../infra/escape-regexp.js";
import { readExpiry } from "./expiry-horizon.js";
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
    costBasis: extractCostBasisStatement(input)?.value,
    shareQuantity: extractShareQuantity(input),
    direction: extractDirection(input),
    riskProfile: extractRiskProfile(input),
    dteHint: extractDteHint(input),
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

export function extractBudget(input: string): number | undefined {
  if (
    /\b(?:at|above|below|under|over|near)\s+\$\s*[\d,]+(?:\.\d+)?\s*([kK])?\b/i.test(input) &&
    !hasBudgetContext(input)
  ) {
    return undefined;
  }

  // "$10,000", "$10k"; then "10k"; then "10,000 dollars". The first one decides:
  // where it is only part of a longer amount, no other number stands in for it.
  const match =
    input.match(/\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i) ??
    input.match(/\b(\d+(?:\.\d+)?)\s*(k)\b/i) ??
    input.match(/\b([\d,]+(?:\.\d+)?)\s+dollars?\b/i);
  if (!match) return undefined;
  const start = match.index ?? 0;
  if (
    isPartOfLongerAmount(input, start, match[0].trimEnd().length) ||
    isNonBudgetDollarAmount(input, start, match[0].length)
  ) {
    return undefined;
  }
  const base = parseFloat(match[1].replace(/,/g, ""));
  return match[2] ? base * 1000 : base;
}

/**
 * "$1" in "$1.5M", "$1.5" in "$1.5 million", "$5" in "$5-10k", "500k" in
 * "1,500k": what was read is not the whole amount, so it is no budget at all and
 * the router's value stands. Any other wording reads as if this check were not
 * here, so a word missing from it is safe and a word that can also follow a
 * whole amount ("$10,000 grand total", "grow $10,000 to 1 million") is not.
 */
function isPartOfLongerAmount(input: string, start: number, length: number): boolean {
  const before = input.slice(0, start);
  const after = input.slice(start + length);
  return (
    /^(?:[.,]?\d[\d.,]*[a-z]|[–-]\$?\d|(?:\s*|-)(?:thousand|million|billion|trillion|mil|mm|bn)s?\b)/i.test(
      after,
    ) ||
    (/\d[–-]$/.test(before) && /^\d/.test(input.slice(start))) ||
    (/\d,$/.test(before) && /^\d{3}\b|^\d{3}\s*k\b/i.test(input.slice(start)))
  );
}

function hasBudgetContext(input: string): boolean {
  return /\b(?:budget|invest|allocate|portfolio|cash|capital|with|have|spend|put\s+to\s+work)\b/i.test(
    input,
  );
}

/** "100 shares of AAPL at $150": a stated share count makes the amount a price. */
const SHARE_PRICE_LEAD =
  /\b\d[\d,]*\s+(?:shares?(?:\s+of\s+\$?[a-z.]+)?|\$?[a-z.]+\s+shares?)\s+(?:at|@)\s*$/i;

/** "on AAPL", "in the MSFT position": the holding named between a basis and its amount. */
const NAMED_HOLDING = String.raw`(?:\s+(?:on|of|for|in)\s+(?:(?:my|the)\s+)?\$?[a-z][\w.-]*(?:\s+(?:shares?|stock|position))?)?`;
const NON_BUDGET_LEAD = new RegExp(
  String.raw`\b(?:(?:average\s+cost|avg\s+cost|cost\s*basis|basis|entry(?:\s*price)?)${NAMED_HOLDING}(?:\s+was)?|worth|valued?\s+at|pays?|dividends?\s+of|gained|lost|received|made|profit\s+of|up|down|trading\s+(?:at|around|near))\s*(?:is|at|of|:)?\s*$`,
  "i",
);

function isNonBudgetDollarAmount(input: string, start: number, length: number): boolean {
  const before = input.slice(Math.max(0, start - 64), start);
  const after = input.slice(start + length, start + length + 24);
  return (
    SHARE_PRICE_LEAD.test(input.slice(0, start)) ||
    NON_BUDGET_LEAD.test(before) ||
    (/\bpaid\s*$/i.test(before) && /^\s*(?:for|each|apiece|a\s+share)\b/i.test(after)) ||
    /^\s*(?:total\s+)?(?:premium|max\s+premium|average\s+cost|avg\s+cost|cost\s*basis|basis|entry(?:\s*price)?|per\s+share|in\s+dividends?|profit|gain|loss)\b/i.test(
      after,
    )
  );
}

/** A ticker as typed, with its share class or exchange suffix: "BRK.B", "BRK-B", "RY.TO". */
const TICKER = String.raw`[A-Za-z]{1,5}(?:\.[A-Za-z]{1,2}|-[A-Za-z])?`;
/** The same, uppercase; "U.S" and "J.P" are abbreviations, not tickers. */
const TICKER_SHAPE =
  /^(?:[A-Z]{1,5}|(?:[A-Z]{2,5}|\d{4,6})\.[A-Z]{1,2}|[A-Z]\.[A-Z]{2}|[A-Z]{2,5}-[A-Z])$/;

const CASHTAG = new RegExp(String.raw`\$(${TICKER})\b`, "g");
const COMPARE_PAIR = new RegExp(
  String.raw`\bcompare\s+(${TICKER})\s+(?:and|vs\.?|versus)\s+(${TICKER})\b`,
  "i",
);
const TICKER_CONTEXT = new RegExp(
  String.raw`\b(?:analy[sz]e|quote|ticker)\s+\$?(${TICKER})\b|(?<![\w.-])\$?(${TICKER})\s+(?:ticker|stock|shares?|quote|options?|calls?|puts?)\b`,
  "gi",
);
const HELD_LOT = new RegExp(
  String.raw`\b(?:own|hold|holding|long|protect|hedge|have)\s+\d+(?:,\d{3})*\s+shares?\s+(?:of\s+)?\$?(${TICKER})\b|\b\d+(?:,\d{3})*\s+shares?\s+of\s+\$?(${TICKER})\b`,
  "gi",
);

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
      TICKER_SHAPE.test(symbol) &&
      (!COMMON_WORDS.has(symbol) ||
        (options.explicitTicker && FINANCE_ACRONYM_DICTIONARY.has(symbol))) &&
      !isAmbiguousConceptUsage(input, symbol) &&
      !symbols.includes(symbol)
    ) {
      symbols.push(symbol);
    }
  };

  // Match $TICKER patterns
  const dollarTickers = input.matchAll(CASHTAG);
  for (const match of dollarTickers) {
    addSymbol(match[1], { explicitTicker: true });
  }

  // Match explicit lowercase ticker contexts without treating arbitrary short
  // words as symbols.
  const lowercaseCompare = input.match(COMPARE_PAIR);
  if (lowercaseCompare) {
    addSymbol(lowercaseCompare[1], { lowercaseContext: true });
    addSymbol(lowercaseCompare[2], { lowercaseContext: true });
  }
  const lowercaseTickerContext = input.matchAll(TICKER_CONTEXT);
  for (const match of lowercaseTickerContext) {
    addSymbol(match[1] ?? match[2], { lowercaseContext: true, explicitTicker: true });
  }
  const lowercaseHeldPosition = input.matchAll(HELD_LOT);
  for (const match of lowercaseHeldPosition) {
    const raw = match[1] ?? match[2];
    if (raw && raw !== raw.toUpperCase()) {
      addSymbol(raw, { lowercaseContext: true });
    }
  }

  // Match standalone uppercase tickers (1-5 chars, all caps)
  const words = input.split(/[\s,]+/);
  for (const word of words) {
    // The letters of "$1.5M" or "10K," scale a number.
    if (/^\W*\d[\d.,$–-]*(?:K|M|MM|B|BN)\W*$/.test(word)) continue;
    const trimmed = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    // A dot or dash inside a word belongs to the ticker ("BRK.B") or makes the
    // word none ("J.P. Morgan"); dropping it would name another company.
    if (/^\d+\.[A-Z]|[A-Z][.-][A-Z]/.test(trimmed)) {
      if (trimmed === trimmed.toUpperCase()) addSymbol(trimmed);
      continue;
    }
    const cleaned = word.replace(/[^A-Za-z]/g, "");
    if (cleaned === cleaned.toUpperCase()) {
      addSymbol(cleaned);
    }
  }

  return symbols;
}

export function isCurrencyCodeUsage(input: string, symbol: string): boolean {
  const escaped = escapeRegExp(symbol);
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

  // A bare number followed by a unit limits a time, count or level: "max 30
  // days", "under 30-45 DTE", "up to 20%".
  const under = input.match(
    /\b(?:under|below|less\s+than|max(?:imum)?|up\s+to)\s+(?:\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b|([\d,]+(?:\.\d+)?)\s*(k)?\b(?![.,]?\d)(?!\s*(?:(?:-|–|to)\s*\d+\s*)?-?\s*(?:%|(?:percent|pct|dte|days?|weeks?|months?|years?|contracts|shares|delta|strikes?)\b)))/i,
  );
  if (under) {
    const base = parseFloat((under[1] ?? under[3]).replace(/,/g, ""));
    if (Number.isNaN(base)) return undefined;
    return (under[2] ?? under[4]) ? base * 1000 : base;
  }

  const trailing = input.match(/\$\s*([\d,]+(?:\.\d+)?)\s*([kK])?\s*(?:premium|max\s*premium)\b/i);
  if (trailing) {
    const base = parseFloat(trailing[1].replace(/,/g, ""));
    if (Number.isNaN(base)) return undefined;
    return trailing[2] ? base * 1000 : base;
  }

  return undefined;
}

const HELD_PATTERNS = [
  String.raw`\b(?:i\s+)?(?:have|own|hold|holding|long)\s+\d+(?:,\d{3})*\s+shares?\s+(?:of\s+)?\$?(${TICKER})\b`,
  String.raw`\b(?:my\s+)?\d+(?:,\d{3})*\s+\$?(${TICKER})\s+shares?\b`,
  // "long AMD calls" is an option position, not held shares.
  String.raw`\b(?:i\s+)?(?:have|own|hold|holding|long)\s+\$?(${TICKER})\b(?!\s+(?:calls?|puts?|options?)\b)`,
  String.raw`\bmy\s+\$?(${TICKER})\s+(?:position|shares?|stock)\b`,
].map((pattern) => new RegExp(pattern, "i"));

function extractHeldSymbol(input: string, symbols: string[]): string | undefined {
  for (const pattern of HELD_PATTERNS) {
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

/** A past week or month ("last month", "a week ago") is not a time to expiry. */
const PAST_PERIOD =
  /\b(?:last|past|previous)\s+(?:few\s+|couple\s+(?:of\s+)?)?(?:weeks?|months?)\b|\b(?:weeks?|months?)\s+ago\b/g;

function extractDteHint(input: string): string | undefined {
  // An expiry the user counted out ("1-2 weeks out") outranks the
  // catalyst-derived event_week below: a same-day earnings mention otherwise
  // collapses the requested horizon to 0-7 days.
  const { window, rest } = readExpiry(input);
  if (window) return window;
  const uncounted = rest.replace(PAST_PERIOD, " ");
  if (/\bmonth(?:ly)?\b/.test(uncounted)) return "month";
  if (
    /\bearnings?\b.*\b(?:today|tonight|this\s+week)\b|\b(?:today|tonight|this\s+week)\b.*\bearnings?\b/.test(
      uncounted,
    )
  )
    return "event_week";
  if (/\bleaps?\b/i.test(uncounted) || /\blong[\s-]*dated\b/.test(uncounted)) return "leaps";
  if (/\bweek(?:ly|s?)?\b/.test(uncounted)) return "week";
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
