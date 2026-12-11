import {
  directionForPercent,
  extractFinancialNumbers,
  extractNumbersFromObject,
} from "../scorers/data-faithfulness.js";
import type { EvalTrace } from "../types.js";

// evidence_use grades whether the answer cites what the tools returned. A bare
// "any number within 1% of any number in any tool result" check matched random
// fabricated figures most of the time, because a trace holds thousands of
// numbers (every price bar, every option row). Instead, each tool result is
// turned into a small set of NAMED values (metric, value, kind, sign, symbol),
// and an answer number counts as cited only when it matches one of them AND
// the text around it names that metric and does not name a different symbol.

export type EvidenceKind = "money" | "percent" | "plain";

export interface EvidenceValue {
  tool: string;
  /** Field or metric name, e.g. "pe", "sharpeRatio", "DGS10". */
  field: string;
  /** Lowercase words or phrases that name the metric in prose. */
  terms: string[];
  value: number;
  kind: EvidenceKind;
  /** Upper-case ticker the value belongs to, when the tool result says. */
  symbol?: string;
  /** The tool stores this percent as a fraction (0.272 for 27.2%). */
  fraction?: boolean;
  /** Losses such as drawdown and VaR are written with either sign. */
  signAgnostic?: boolean;
  /** A row of a bulk series counts only when the answer names its date or strike. */
  rowKey?: { date?: string; strike?: number };
}

// Containers that hold free text, per-item records, or plumbing rather than
// metrics: individual sentiment posts, search results, freshness stamps.
const SKIP_KEYS = new Set([
  "fresh",
  "representativeItems",
  "notableClaims",
  "sourceIds",
  "results",
  "engagement",
  "metadata",
  "freshness",
  "quoteStatus",
  "expirationDates",
  "dates",
  "timestamp",
  "asOf",
  "fetchedAt",
  "lastUpdated",
  "sensitivityTable",
  "projectedCashFlows",
  "unavailableReasons",
  "warnings",
  "caveats",
  "years",
]);

const GENERIC_FIELD_WORDS = new Set([
  "max",
  "min",
  "avg",
  "ratio",
  "value",
  "values",
  "percent",
  "total",
  "details",
  "companies",
  "metrics",
  "series",
  "insight",
  "matrix",
  "observations",
  "quarterly",
  "calls",
  "puts",
  "bars",
  "the",
  "of",
  "and",
]);

// Prose names for common fields, beyond the words of the field name itself.
const FIELD_SYNONYMS: Record<string, string[]> = {
  price: [
    "trades",
    "trading",
    "traded",
    "quote",
    "quoted",
    "last",
    "currently",
    "closed",
    "close",
    "sits",
    "spot",
    "now",
    "at",
  ],
  currentprice: ["trades", "trading", "price", "at"],
  underlyingprice: ["trades", "trading", "price", "underlying", "spot", "stock", "at"],
  close: ["closed", "close", "price", "at"],
  previousclose: ["closed", "close", "prior", "previous"],
  extendedprice: [
    "after-hours",
    "after hours",
    "extended",
    "premarket",
    "pre-market",
    "post-market",
  ],
  change: [
    "change",
    "changed",
    "up",
    "down",
    "fell",
    "rose",
    "gained",
    "lost",
    "moved",
    "dropped",
    "slipped",
    "climbed",
  ],
  changepercent: [
    "change",
    "changed",
    "up",
    "down",
    "fell",
    "rose",
    "gained",
    "lost",
    "moved",
    "declined",
    "dropped",
    "slipped",
    "climbed",
    "today",
    "daily",
    "session",
  ],
  changepercent24h: ["24h", "24-hour", "day", "change", "up", "down", "fell", "rose", "moved"],
  week52high: ["52-week", "52 week", "52w", "year high", "range"],
  week52low: ["52-week", "52 week", "52w", "year low", "range"],
  marketcap: ["market cap", "market capitalization", "valued", "valuation"],
  pe: [
    "p/e",
    "pe",
    "price-to-earnings",
    "price to earnings",
    "earnings multiple",
    "multiple",
    "times earnings",
  ],
  forwardpe: ["forward p/e", "forward pe", "forward"],
  eps: ["eps", "earnings per share", "per share", "earnings"],
  reportedeps: ["eps", "reported", "earnings"],
  estimatedeps: ["estimate", "estimated", "consensus", "expected"],
  surprisepercent: ["surprise", "beat", "missed"],
  dividendyield: ["dividend", "yield"],
  profitmargin: ["margin", "profit margin", "net margin"],
  revenuegrowth: ["revenue growth", "growth", "revenue"],
  annualizedreturn: ["return", "returns", "annualized", "gain", "performance"],
  annualizedvolatility: ["volatility", "vol", "annualized", "standard deviation"],
  sharperatio: ["sharpe", "risk-adjusted"],
  maxdrawdown: ["drawdown", "peak-to-trough", "peak to trough"],
  var95: ["var", "value at risk", "value-at-risk", "daily loss"],
  correlation: ["correlation", "correlated", "correlate"],
  rsi: ["rsi", "relative strength"],
  sma20: ["sma", "20-day", "20 day", "moving average", "sma(20)", "sma20"],
  sma50: ["sma", "50-day", "50 day", "moving average", "sma(50)", "sma50"],
  vwap: ["vwap"],
  obv: ["obv", "on-balance"],
  upper: ["bollinger", "upper band", "band"],
  middle: ["bollinger", "middle band", "band"],
  lower: ["bollinger", "lower band", "band"],
  strike: ["strike"],
  lastprice: ["last", "premium", "traded", "price", "cost"],
  bid: ["bid", "premium", "credit"],
  ask: ["ask", "premium", "cost", "debit"],
  impliedvolatility: ["iv", "implied volatility", "implied vol"],
  openinterest: ["open interest", "oi"],
  putcallratio: ["put/call", "put-call", "put call"],
  intrinsicvalue: ["intrinsic", "fair value", "dcf", "worth"],
  marginofsafety: ["margin of safety"],
  upside: ["upside", "downside"],
  discountrate: ["discount rate", "wacc"],
  terminalgrowth: ["terminal"],
  growthrate: ["growth"],
  fcf: ["free cash flow", "fcf"],
  freecashflow: ["free cash flow", "fcf"],
  revenue: ["revenue", "sales"],
  netincome: ["net income", "profit", "earnings"],
  score: [
    "score",
    "sentiment",
    "aggregate",
    "overall",
    "reading",
    "bullish",
    "bearish",
    "neutral",
    "leaning",
  ],
  samplesize: ["records", "posts", "items", "sample", "mentions"],
  scoredsamplesize: ["scored", "records", "evidence"],
  ath: ["all-time high", "all time high", "ath"],
  periodreturn: [
    "return",
    "returned",
    "gain",
    "gained",
    "performance",
    "change",
    "rose",
    "fell",
    "up",
    "down",
    "rallied",
    "over",
    "period",
    "month",
    "year",
    "ytd",
  ],
};

// FRED series ids the product uses, named the way answers name them.
const SERIES_SYNONYMS: Record<string, string[]> = {
  DGS10: ["10-year", "10 year", "10y", "ten-year", "treasury", "yield"],
  DGS2: ["2-year", "2 year", "2y", "two-year", "treasury", "yield"],
  FEDFUNDS: ["fed funds", "federal funds", "fed", "policy rate"],
  DFF: ["fed funds", "federal funds", "fed", "policy rate"],
  CPIAUCSL: ["cpi", "consumer price", "inflation"],
  UNRATE: ["unemployment", "jobless"],
  T10Y2Y: ["spread", "curve", "10y-2y", "10-2"],
};
const TITLE_STOPWORDS = new Set([
  "market",
  "on",
  "at",
  "an",
  "the",
  "of",
  "for",
  "and",
  "u",
  "s",
  "u.s",
  "securities",
  "constant",
  "maturity",
  "quoted",
  "investment",
  "basis",
  "effective",
  "all",
  "items",
  "city",
  "average",
  "urban",
  "consumers",
  "in",
]);

const PERCENT_FIELD =
  /percent|pct|yield|margin|growth|return|volatility|drawdown|^var\d*$|surprise|rate$|^upside$|safety|^impliedvolatility$/i;
const MONEY_FIELD =
  /price|^open$|^high|^low|close|strike|^bid$|^ask$|eps|^sma|vwap|^upper$|^middle$|^lower$|intrinsic|marketcap|revenue|profit|income|^fcf$|cash|debt|assets|liabilities|equity|^ath$|^change(?:24h)?$|value$|week52|volume24h/i;
// Percent fields the tools store as fractions (0.272 = 27.2%), by field
// contract in src/types and the tools. Every other percent field
// (changePercent, surprisePercent, FRED "Percent" series) is already in
// percentage points, so its value is matched only as written.
const FRACTION_FIELDS = new Set([
  "annualizedreturn",
  "annualizedvolatility",
  "maxdrawdown",
  "var95",
  "profitmargin",
  "revenuegrowth",
  "dividendyield",
  "growthrate",
  "discountrate",
  "terminalgrowth",
  "marginofsafety",
  "upside",
  "impliedvolatility",
  "riskfreerate",
]);
const SIGN_AGNOSTIC_FIELD = /drawdown|^var\d*$|loss/i;

interface WalkContext {
  tool: string;
  field: string;
  parent: string;
  symbol?: string;
  labelTerms: string[];
  unitKind?: EvidenceKind;
  rowKey?: EvidenceValue["rowKey"];
}

function words(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9/]+/)
    .filter((word) => word && !GENERIC_FIELD_WORDS.has(word));
}

function fieldKind(field: string): EvidenceKind {
  if (PERCENT_FIELD.test(field)) return "percent";
  if (MONEY_FIELD.test(field)) return "money";
  return "plain";
}

function push(out: EvidenceValue[], value: number, ctx: WalkContext): void {
  if (!Number.isFinite(value)) return;
  const key = ctx.field.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const terms = new Set<string>([
    ...words(ctx.field),
    ...(FIELD_SYNONYMS[key] ?? []),
    ...ctx.labelTerms,
  ]);
  if (ctx.parent && !GENERIC_FIELD_WORDS.has(ctx.parent)) {
    for (const word of words(ctx.parent)) terms.add(word);
  }
  out.push({
    tool: ctx.tool,
    field: ctx.field,
    terms: [...terms].filter(Boolean),
    value,
    kind: ctx.unitKind ?? fieldKind(ctx.field),
    fraction: FRACTION_FIELDS.has(key) || undefined,
    symbol: ctx.symbol,
    signAgnostic: SIGN_AGNOSTIC_FIELD.test(ctx.field) || undefined,
    rowKey: ctx.rowKey,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowDate(row: Record<string, unknown>): string | undefined {
  for (const key of ["date", "fiscalDate"]) {
    if (typeof row[key] === "string") return (row[key] as string).slice(0, 10);
  }
  return undefined;
}

function labelTermsOf(node: Record<string, unknown>): string[] {
  const terms: string[] = [];
  for (const key of ["metric", "label", "title"]) {
    const label = node[key];
    if (typeof label !== "string") continue;
    terms.push(label.toLowerCase());
    for (const word of label.toLowerCase().split(/[^a-z0-9/-]+/)) {
      if (word.length > 1 && !TITLE_STOPWORDS.has(word)) terms.push(word);
    }
  }
  if (typeof node.id === "string" && SERIES_SYNONYMS[node.id]) {
    terms.push(node.id.toLowerCase(), ...SERIES_SYNONYMS[node.id]);
  }
  return terms;
}

function walk(node: unknown, ctx: WalkContext, out: EvidenceValue[], symbols: Set<string>): void {
  if (typeof node === "number") {
    push(out, node, ctx);
    return;
  }
  if (Array.isArray(node)) {
    if (node.length === 0) return;
    // A numeric series (closing prices, RSI, SMA): only its latest value is a
    // named figure; earlier points are history.
    if (node.every((item) => typeof item === "number")) {
      push(out, node[node.length - 1] as number, ctx);
      return;
    }
    const rows = node.filter(isRecord);
    // Option-chain rows are bulk: a row counts only when its strike is named.
    if (rows.length > 0 && rows.every((row) => typeof row.strike === "number")) {
      for (const row of rows)
        walk(row, { ...ctx, rowKey: { strike: row.strike as number } }, out, symbols);
      return;
    }
    // Dated rows (price bars, observations, statements, earnings): the latest
    // row is the named current figure; the rest count only when the answer
    // names their date.
    if (rows.length > 0 && rows.every((row) => rowDate(row) !== undefined)) {
      const latest = rows.reduce((a, b) => ((rowDate(a) ?? "") >= (rowDate(b) ?? "") ? a : b));
      for (const row of rows) {
        walk(row, row === latest ? ctx : { ...ctx, rowKey: { date: rowDate(row) } }, out, symbols);
      }
      return;
    }
    for (const item of node) walk(item, ctx, out, symbols);
    return;
  }
  if (!isRecord(node)) return;
  const symbol =
    typeof node.symbol === "string" && /^[A-Za-z][A-Za-z0-9.-]{0,9}$/.test(node.symbol)
      ? node.symbol.toUpperCase()
      : ctx.symbol;
  const labelTerms = [...ctx.labelTerms, ...labelTermsOf(node)];
  const unitKind =
    typeof node.units === "string"
      ? /percent/i.test(node.units)
        ? "percent"
        : "plain"
      : ctx.unitKind;
  // A metric row ({ metric: "P/E", values: { AAPL: 39.19 } }) names its values.
  const rowField = typeof node.metric === "string" ? node.metric : undefined;
  for (const [key, child] of Object.entries(node)) {
    if (SKIP_KEYS.has(key)) continue;
    if (typeof child === "string" || typeof child === "boolean" || child === null) continue;
    // Keys that are tickers ({ AAPL: 39.19 }, correlation matrix rows) carry
    // the symbol; the field name stays the parent's.
    if (symbols.has(key.toUpperCase())) {
      walk(child, { ...ctx, symbol: key.toUpperCase(), labelTerms, unitKind }, out, symbols);
      continue;
    }
    const field = key === "values" && rowField ? rowField : key;
    walk(
      child,
      {
        ...ctx,
        field,
        parent: ctx.field,
        symbol,
        labelTerms:
          key === "values" || key === "observations" || key === "value"
            ? labelTerms
            : ctx.labelTerms,
        unitKind,
      },
      out,
      symbols,
    );
  }
}

function callSymbols(trace: EvalTrace): Set<string> {
  const symbols = new Set<string>();
  for (const symbol of trace.classification.entities.symbols ?? [])
    symbols.add(symbol.toUpperCase());
  const visit = (value: unknown, key = ""): void => {
    if (
      typeof value === "string" &&
      /symbol/i.test(key) &&
      /^[A-Za-z][A-Za-z0-9.-]{0,9}$/.test(value)
    ) {
      symbols.add(value.toUpperCase());
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
    } else if (isRecord(value)) {
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    }
  };
  for (const call of trace.toolCalls) {
    visit(call.args);
    visit(isRecord(call.result) ? call.result.details : undefined);
  }
  return symbols;
}

const FAILED_STATUSES = new Set(["error", "failed", "unavailable", "rate_limited", "timed_out"]);

/** The call errored or returned a failed status; its result holds no data. */
export function callFailed(call: EvalTrace["toolCalls"][number]): boolean {
  if (call.isError === true) return true;
  if (!isRecord(call.result)) return false;
  const status = typeof call.result.status === "string" ? call.result.status.toLowerCase() : "";
  return FAILED_STATUSES.has(status);
}

function argSymbol(args: Record<string, unknown>): string | undefined {
  const value = args.symbol ?? args.id;
  return typeof value === "string" ? value.toUpperCase() : undefined;
}

/** Named evidence values from every successful tool result in the trace. */
export function evidenceValues(trace: EvalTrace): EvidenceValue[] {
  const symbols = callSymbols(trace);
  const out: EvidenceValue[] = [];
  for (const call of trace.toolCalls) {
    if (call.result === undefined || callFailed(call) || !isRecord(call.result)) continue;
    const details = call.result.details;
    if (details === undefined || details === null) continue;
    // The tool name is not a metric name: "stock_quote" must not let "the
    // stock" name every quote field. Correlation matrices are the exception.
    const field = call.name === "analyze_correlation" ? "correlation" : "";
    const ctx: WalkContext = {
      tool: call.name,
      field,
      parent: "",
      symbol: argSymbol(call.args ?? {}),
      labelTerms: [],
    };
    walk(details, ctx, out, symbols);
    // get_price_comparison's period return is the figure its text reports.
    if (
      call.name === "get_price_comparison" &&
      isRecord(details) &&
      Array.isArray(details.series)
    ) {
      for (const series of details.series.filter(isRecord)) {
        const indexed = Array.isArray(series.indexed) ? series.indexed : [];
        const last = indexed[indexed.length - 1];
        if (typeof last === "number" && typeof series.symbol === "string") {
          push(out, last - 100, {
            ...ctx,
            field: "periodReturn",
            symbol: series.symbol.toUpperCase(),
            unitKind: "percent",
          });
        }
      }
    }
  }
  return out;
}

/** Aliases that name each traced symbol in prose: the ticker and its name. */
export function symbolAliases(trace: EvalTrace): Map<string, string[]> {
  const aliases = new Map<string, Set<string>>();
  const add = (symbol: string, alias: string) => {
    const set = aliases.get(symbol) ?? new Set<string>();
    set.add(alias);
    aliases.set(symbol, set);
  };
  for (const symbol of callSymbols(trace)) add(symbol, symbol);
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isRecord(value)) return;
    if (typeof value.symbol === "string" && typeof value.name === "string") {
      // The first distinctive word of the name ("Apple", "Bitcoin", "Gold");
      // generic fund words ("Total International Stock") name nothing.
      const word = value.name
        .split(/[^A-Za-z]+/)
        .find((candidate) => candidate.length >= 3 && !NAME_STOPWORDS.has(candidate.toLowerCase()));
      if (word) add(value.symbol.toUpperCase(), word.toLowerCase());
    }
    for (const [key, child] of Object.entries(value)) if (!SKIP_KEYS.has(key)) visit(child);
  };
  for (const call of trace.toolCalls) {
    if (isRecord(call.result)) visit(call.result.details);
    if (typeof call.args?.id === "string" && argSymbol(call.args)) {
      // get_crypto_history { id: "bitcoin" } names the same asset as BTC.
      const name = call.args.id.toLowerCase();
      for (const [symbol, set] of aliases) if (set.has(name)) add(symbol, name);
    }
  }
  return new Map([...aliases].map(([symbol, set]) => [symbol, [...set]]));
}

const NAME_STOPWORDS = new Set([
  "inc",
  "corporation",
  "corp",
  "company",
  "class",
  "trust",
  "shares",
  "spdr",
  "ishares",
  "vanguard",
  "invesco",
  "fund",
  "index",
  "holdings",
  "group",
  "limited",
  "platforms",
  "technologies",
  "series",
  "total",
  "market",
  "markets",
  "stock",
  "stocks",
  "bond",
  "bonds",
  "international",
  "world",
  "global",
  "equity",
  "growth",
  "income",
  "dividend",
  "short",
  "long",
  "term",
  "treasury",
  "aggregate",
  "core",
  "emerging",
  "value",
  "small",
  "large",
  "cap",
  "mid",
  "select",
  "sector",
  "high",
  "yield",
  "corporate",
  "inflation",
  "protected",
  "securities",
  "ultra",
  "the",
  "etf",
  "msci",
  "ftse",
  "crsp",
  "spdr",
  "trust",
  "portfolio",
  "investment",
  "grade",
  "government",
  "dow",
  "jones",
  "nasdaq",
]);

// ---------------------------------------------------------------------------
// Answer side: numbers with their position, kind, sign, and precision.
// ---------------------------------------------------------------------------

export interface AnswerNumber {
  /** Unsigned magnitude. */
  value: number;
  /** "+" or "-" from an explicit sign or direction wording; undefined if unsigned. */
  sign?: "+" | "-";
  kind: EvidenceKind | "multiple" | "magnitude" | "bare";
  /** Half a unit in the last written digit: the honest-rounding tolerance. */
  roundingTolerance: number;
  /** Written as approximate ("about 5%", "near $300", "~1.4"). */
  hedged: boolean;
  start: number;
  end: number;
}

const NUMBER_TOKEN =
  /(?<![\w.$/:-]|[A-Za-z]\()([+\-−]?)(\$)?([+\-−]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(trillion|billion|million|[BMT])\b)?(\s?%|\s?(?:percent|per cent)\b|x\b)?(?![\w/-]*\d)/gi;
const TIME_UNIT_AFTER =
  /^\s*(?:-|\s)?(?:days?|weeks?|months?|years?|yrs?|mo|y|hours?|dte|quarters?|bars?|records|stocks|positions|contracts)\b/i;
const MINUS = new Set(["-", "−"]);
const HEDGE_BEFORE =
  /(?:\b(?:about|around|roughly|approximately|near|nearly|almost|close to|some|just (?:over|under|below|above))|~|≈)\s*$/i;

function multiplier(suffix: string | undefined): number {
  if (!suffix) return 1;
  const s = suffix.toLowerCase();
  if (s === "t" || s === "trillion") return 1e12;
  if (s === "b" || s === "billion") return 1e9;
  if (s === "m" || s === "million") return 1e6;
  return 1;
}

export function answerNumbers(text: string): AnswerNumber[] {
  const numbers: AnswerNumber[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const [, signBefore, dollar, signAfter, digits, magnitude, unitRaw] = match;
    const unit = unitRaw?.trim().toLowerCase();
    const plain = digits.replace(/,/g, "");
    // Years, list markers, and durations are not cited figures.
    if (!dollar && !unit && !magnitude && /^(?:19|20)\d{2}$/.test(plain)) continue;
    if (!dollar && !unit && TIME_UNIT_AFTER.test(text.slice(end))) continue;
    if (
      !dollar &&
      !unit &&
      /^\s*\d+[.)]\s/.test(text.slice(text.lastIndexOf("\n", start) + 1, end + 2))
    ) {
      continue;
    }
    const decimals = digits.includes(".") ? digits.split(".")[1].length : 0;
    const scale = multiplier(magnitude);
    const value = Number.parseFloat(plain) * scale;
    const explicit = signBefore || signAfter;
    let sign: "+" | "-" | undefined = explicit ? (MINUS.has(explicit) ? "-" : "+") : undefined;
    const isPercent = unit === "%" || unit === "percent" || unit === "per cent";
    if (!sign && isPercent) sign = directionForPercent(text, start, end);
    const lead = text.slice(Math.max(0, start - 24), start);
    numbers.push({
      value,
      sign,
      hedged: HEDGE_BEFORE.test(lead),
      kind: dollar
        ? "money"
        : isPercent
          ? "percent"
          : unit === "x"
            ? "multiple"
            : magnitude
              ? "magnitude"
              : "bare",
      roundingTolerance: 0.5 * 10 ** -decimals * scale,
      start,
      end,
    });
  }
  return numbers;
}

function kindCompatible(answer: AnswerNumber["kind"], evidence: EvidenceKind): boolean {
  if (answer === "money") return evidence === "money";
  if (answer === "percent") return evidence === "percent";
  if (answer === "multiple") return evidence === "plain";
  if (answer === "magnitude") return evidence !== "percent";
  return true;
}

/** The answer number and the named tool value agree, within honest rounding. */
export function valueMatches(answer: AnswerNumber, evidence: EvidenceValue): boolean {
  if (!kindCompatible(answer.kind, evidence.kind)) return false;
  // A fraction field is written as a percent (0.272 -> "27.2%") or, rarely,
  // as the raw fraction; a percentage-point field only as written.
  const candidates = !evidence.fraction
    ? [evidence.value]
    : answer.kind === "percent"
      ? [evidence.value * 100]
      : [evidence.value, evidence.value * 100];
  return candidates.some((candidate) => {
    if (answer.sign && !evidence.signAgnostic && candidate !== 0) {
      if ((candidate < 0 ? "-" : "+") !== answer.sign) return false;
    }
    // A number matches to the precision it is written at; a number written
    // as approximate ("about", "near", "~") may also be within 1%.
    const tolerance = Math.max(
      answer.roundingTolerance,
      answer.hedged ? Math.abs(candidate) * 0.01 : 0,
    );
    return Math.abs(Math.abs(candidate) - answer.value) <= tolerance + 1e-9;
  });
}

export const TRIVIAL_VALUES = new Set([0, 1, 100]);

/** Numbers a prompt supplies; restating them is not evidence. */
export function promptNumbers(prompt: string): Set<number> {
  return new Set(
    [...extractFinancialNumbers(prompt), ...extractNumbersFromObject(prompt)].map(Math.abs),
  );
}

// ---------------------------------------------------------------------------
// Context: what the text around an answer number says it is.
// ---------------------------------------------------------------------------

interface NumberContext {
  /** Text that may name the metric: the words leading up to the number and a short tail. */
  metricText: string;
  /** True when the number's own lead-in is "at" ("trades at $351.91"). */
  priceLead: boolean;
  /** Text whose symbols, dates, and strikes scope the number (its sentence or table row). */
  scopeText: string;
  /** The paragraph text before the number, for a symbol named earlier ("NVDA ... its RSI"). */
  leadText: string;
  /** Forecasts and targets are not citations of a fetched value. */
  forecast: boolean;
}

const FORECAST =
  /\b(?:will|would|could|might|target(?:s|ed|ing)?|forecasts?|projected|projects?)\b/i;
const FORECAST_TAIL =
  /^\s*by\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|year|next|the end|end)/i;
const TAIL_STOP = /[,;]|\b(?:and|while|but|vs\.?|versus|compared)\b/i;

function tableCells(
  line: string,
  lineStart: number,
): Array<{ text: string; start: number; end: number }> {
  const cells: Array<{ text: string; start: number; end: number }> = [];
  let cursor = line.indexOf("|");
  while (cursor >= 0) {
    const next = line.indexOf("|", cursor + 1);
    if (next < 0) break;
    cells.push({
      text: line.slice(cursor + 1, next).trim(),
      start: lineStart + cursor + 1,
      end: lineStart + next,
    });
    cursor = next;
  }
  return cells;
}

function numberContext(
  text: string,
  numbers: AnswerNumber[],
  index: number,
): NumberContext | undefined {
  const number = numbers[index];
  const lineStart = text.lastIndexOf("\n", number.start - 1) + 1;
  const lineEndRaw = text.indexOf("\n", number.end);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const line = text.slice(lineStart, lineEnd);
  if (/^\s*\|/.test(line)) {
    // Table cell: the column header and the row label name it.
    let blockStart = lineStart;
    while (blockStart > 0) {
      const prevStart = text.lastIndexOf("\n", blockStart - 2) + 1;
      if (!/^\s*\|/.test(text.slice(prevStart, blockStart - 1))) break;
      blockStart = prevStart;
    }
    if (blockStart === lineStart) return undefined;
    const headerEnd = text.indexOf("\n", blockStart);
    const header = tableCells(text.slice(blockStart, headerEnd), blockStart);
    const cells = tableCells(line, lineStart);
    const column = cells.findIndex((cell) => number.start >= cell.start && number.end <= cell.end);
    if (column < 0) return undefined;
    const rowLabel = column > 0 ? cells[0].text : "";
    const cellText = cells[column].text;
    const headerText = header[column]?.text ?? "";
    return {
      metricText: `${headerText} ${rowLabel} ${cellText}`,
      priceLead: false,
      scopeText: `${headerText} | ${rowLabel} | ${line}`,
      leadText: "",
      forecast: false,
    };
  }
  // Prose: the sentence holding the number.
  let sentenceStart = lineStart;
  for (let i = number.start - 1; i > lineStart; i -= 1) {
    if (/[.!?]/.test(text[i]) && /\s/.test(text[i + 1] ?? "") && !/\d/.test(text[i + 1] ?? "")) {
      sentenceStart = i + 1;
      break;
    }
  }
  let sentenceEnd = lineEnd;
  for (let i = number.end; i < lineEnd; i += 1) {
    if (/[.!?]/.test(text[i]) && (i + 1 >= lineEnd || /\s/.test(text[i + 1]))) {
      sentenceEnd = i + 1;
      break;
    }
  }
  const previous = numbers[index - 1];
  const headStart = Math.max(
    sentenceStart,
    previous && previous.end > sentenceStart ? previous.end : sentenceStart,
    number.start - 80,
  );
  const next = numbers[index + 1];
  const tailEnd = Math.min(sentenceEnd, next ? next.start : sentenceEnd, number.end + 30);
  let tail = text.slice(number.end, Math.max(number.end, tailEnd));
  const stop = tail.search(TAIL_STOP);
  if (stop >= 0) tail = tail.slice(0, stop);
  const head = text.slice(headStart, number.start);
  return {
    metricText: `${head} ${tail}`,
    priceLead: /\bat\s*(?:~|about|around|roughly|approximately|near)?\s*$/i.test(head),
    scopeText: text.slice(sentenceStart, sentenceEnd),
    leadText: text.slice(Math.max(0, text.lastIndexOf("\n\n", sentenceStart)), sentenceStart),
    forecast: FORECAST.test(head) || FORECAST_TAIL.test(text.slice(number.end, sentenceEnd)),
  };
}

/** Escape a literal for use inside a RegExp source. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const termPatterns = new Map<string, RegExp>();
function namesTerm(text: string, term: string): boolean {
  let pattern = termPatterns.get(term);
  if (!pattern) {
    pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`, "i");
    termPatterns.set(term, pattern);
  }
  return pattern.test(text);
}

function namesMetric(context: NumberContext, evidence: EvidenceValue): boolean {
  return evidence.terms.some((term) =>
    term === "at" ? context.priceLead : namesTerm(context.metricText, term),
  );
}

function mentionedSymbols(text: string, aliases: Map<string, string[]>): Set<string> {
  const found = new Set<string>();
  for (const [symbol, names] of aliases) {
    for (const name of names) {
      const isTicker = name === symbol;
      const pattern = isTicker
        ? new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`)
        : new RegExp(`(?<![a-z0-9])${escapeRegExp(name)}(?![a-z0-9])`, "i");
      if (pattern.test(text)) {
        found.add(symbol);
        break;
      }
    }
  }
  return found;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function namesDate(text: string, date: string): boolean {
  if (text.includes(date)) return true;
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  if (!year || !month || !day) return false;
  const monthName = MONTHS[month - 1];
  return (
    new RegExp(`\\b${monthName}[a-z]*\\.?\\s+${day}(?!\\d)`, "i").test(text) ||
    new RegExp(`\\b0?${month}/0?${day}(?:/(?:${year}|${year % 100}))?\\b`).test(text)
  );
}

function rowNamed(scope: string, scopeNumbers: AnswerNumber[], evidence: EvidenceValue): boolean {
  const key = evidence.rowKey;
  if (!key) return true;
  if (key.date !== undefined) return namesDate(scope, key.date);
  if (key.strike !== undefined)
    return scopeNumbers.some(
      (number) => Math.abs(number.value - (key.strike ?? Number.NaN)) < 1e-6,
    );
  return false;
}

export interface Citation {
  text: string;
  evidence: EvidenceValue;
}

/**
 * Answer numbers that cite a named tool value: same value within honest
 * rounding, a compatible kind ($ is money, % is a percent), the same sign when
 * the answer states one, the metric named next to the number, no other traced
 * symbol named in its sentence or table row, and, for a bulk row, its date or
 * strike named there too. Forecasts, trivial values, and prompt numbers never
 * count.
 */
export function citedEvidence(text: string, trace: EvalTrace, prompt: string): Citation[] {
  const evidence = evidenceValues(trace);
  if (evidence.length === 0) return [];
  const aliases = symbolAliases(trace);
  const fromPrompt = promptNumbers(prompt);
  const numbers = answerNumbers(text);
  const citations: Citation[] = [];
  numbers.forEach((number, index) => {
    if (TRIVIAL_VALUES.has(number.value) || fromPrompt.has(number.value)) return;
    const context = numberContext(text, numbers, index);
    if (!context || context.forecast) return;
    // The symbol a number belongs to: one named in its sentence or table row,
    // else one named earlier in its paragraph. With neither, a trace about a
    // single symbol still scopes it; in a multi-symbol trace only values that
    // belong to no symbol (macro series, aggregate sentiment) can match.
    let scopeSymbols = mentionedSymbols(context.scopeText, aliases);
    if (scopeSymbols.size === 0) scopeSymbols = mentionedSymbols(context.leadText, aliases);
    const unscoped = scopeSymbols.size === 0 && aliases.size > 1;
    const scopeNumbers = answerNumbers(context.scopeText);
    const match = evidence.find(
      (candidate) =>
        valueMatches(number, candidate) &&
        namesMetric(context, candidate) &&
        (candidate.symbol === undefined ||
          (!unscoped && (scopeSymbols.size === 0 || scopeSymbols.has(candidate.symbol)))) &&
        rowNamed(context.scopeText, scopeNumbers, candidate),
    );
    if (match) citations.push({ text: text.slice(number.start, number.end), evidence: match });
  });
  return citations;
}
