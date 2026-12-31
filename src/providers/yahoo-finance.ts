import YahooFinance from "yahoo-finance2";
import type { OptionsResult as YahooFinance2OptionsResult } from "yahoo-finance2/modules/options";
import { withCurrentAbortSignal } from "../infra/abort-context.js";
import { cache, runWithStaleMetadata, STALE_LIMIT, TTL } from "../infra/cache.js";
import { quoteVenue } from "../infra/freshness.js";
import { HttpError, httpGet } from "../infra/http-client.js";
import { classifyMarketStatusAt, localDateTimeParts } from "../infra/market-calendar.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import {
  type CurrencyUnit,
  normalizeCurrencyUnit,
  parseReportingCurrency,
} from "../portfolio/currency-unit.js";
import { computeGreeks } from "../tools/options/greeks.js";
import type { CompanyOverview, FinancialStatement } from "../types/fundamentals.js";
import type { AssetMix, HistorySeries, OHLCV, StockQuote } from "../types/market.js";
import type {
  OptionContract,
  OptionsChain,
  OptionsGreeksModel,
  OptionsMarketSession,
  OptionsQuoteStatus,
} from "../types/options.js";
import type { FundHoldings } from "../types/portfolio.js";
import { InvalidSymbolError, SymbolDataError, shareClassHint } from "./errors.js";
import { type ListingFigure, withheldFigures, withheldNote } from "./yahoo-listing-figures.js";

const BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
const QUOTE_SUMMARY_URL = "https://query1.finance.yahoo.com/v10/finance/quoteSummary";
const TIMESERIES_URL =
  "https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries";
const STALE_QUOTE_MAX_RETRY_AFTER_MS = 1_000;
const EXTENDED_QUOTE_TIMEOUT_MS = 3_000;

let yahooFinance2Client: InstanceType<typeof YahooFinance> | undefined;

function getYahooFinance2Client(): InstanceType<typeof YahooFinance> {
  yahooFinance2Client ??= new YahooFinance({
    suppressNotices: ["yahooSurvey", "ripHistorical"],
  });
  return yahooFinance2Client;
}

type YahooNumber = number | { raw?: number; fmt?: string };

interface YahooChartResponse {
  chart: {
    result: Array<{
      meta: Record<string, any>;
      timestamp: number[];
      indicators: {
        quote: Array<{
          open: number[];
          high: number[];
          low: number[];
          close: number[];
          volume: number[];
        }>;
        adjclose?: Array<{ adjclose: Array<number | null> }>;
      };
    }>;
    error?: { code: string; description: string } | null;
  };
}

interface YahooQuoteSummaryResponse {
  quoteSummary: {
    result?: Array<YahooQuoteSummaryResult>;
    error?: { code?: string; description?: string } | null;
  };
}

interface YahooQuoteSummaryResult {
  price?: {
    symbol?: string;
    shortName?: string;
    longName?: string;
    exchangeName?: string;
    exchange?: string;
    quoteType?: string;
    marketCap?: YahooNumber;
    currency?: string;
  };
  assetProfile?: {
    country?: string;
    longBusinessSummary?: string;
    sector?: string;
    industry?: string;
  };
  summaryProfile?: {
    country?: string;
    longBusinessSummary?: string;
    sector?: string;
    industry?: string;
  };
  summaryDetail?: {
    trailingPE?: YahooNumber;
    forwardPE?: YahooNumber;
    dividendYield?: YahooNumber;
    /** A fund's distribution yield; funds have no `dividendYield`. */
    yield?: YahooNumber;
    beta?: YahooNumber;
    fiftyTwoWeekHigh?: YahooNumber;
    fiftyTwoWeekLow?: YahooNumber;
    averageVolume?: YahooNumber;
  };
  defaultKeyStatistics?: {
    trailingEps?: YahooNumber;
    beta?: YahooNumber;
  };
  financialData?: {
    financialCurrency?: string;
    profitMargins?: YahooNumber;
    revenueGrowth?: YahooNumber;
    totalRevenue?: YahooNumber;
  };
  topHoldings?: {
    stockPosition?: YahooNumber;
    bondPosition?: YahooNumber;
    cashPosition?: YahooNumber;
    otherPosition?: YahooNumber;
    preferredPosition?: YahooNumber;
    convertiblePosition?: YahooNumber;
    holdings?: Array<{
      symbol?: string;
      holdingName?: string;
      holdingPercent?: YahooNumber;
    }>;
    sectorWeightings?: Array<Record<string, YahooNumber>>;
    equityHoldings?: {
      sectorWeightings?: Array<Record<string, YahooNumber>>;
    };
  };
}

interface YahooFinance2Quote {
  shortName?: string;
  exchange?: string;
  currency?: string;
  financialCurrency?: string;
  marketCap?: number;
  marketState?: string;
  extendedMarketPrice?: number;
  extendedMarketChange?: number;
  extendedMarketChangePercent?: number;
  extendedMarketTime?: Date | string | number;
  preMarketPrice?: number;
  preMarketChange?: number;
  preMarketChangePercent?: number;
  preMarketTime?: Date | string | number;
  postMarketPrice?: number;
  postMarketChange?: number;
  postMarketChangePercent?: number;
  postMarketTime?: Date | string | number;
}

export async function getYahooCompanyOverview(symbol: string): Promise<CompanyOverview> {
  const normalizedSymbol = symbol.toUpperCase();
  const cacheKey = `yahoo:overview:${normalizedSymbol}`;
  const cached = cache.get<CompanyOverview>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("yahoo");
    const result = await getYahooCompanySummary(normalizedSymbol);
    if (!result?.price?.symbol) {
      throw new Error(`Yahoo Finance: no company fundamentals returned for ${normalizedSymbol}`);
    }

    const profile = result.assetProfile ?? result.summaryProfile;
    // Market cap arrives in the major trading currency; the 52-week range in the
    // quoted unit (pence for GBp), so it scales to match.
    const unit = normalizeCurrencyUnit(result.price.currency?.trim());
    const scale = unit?.scale ?? 1;
    const currency = unit?.currency ?? null;
    const inMajorUnit = (value: YahooNumber | undefined) => {
      const quoted = yahooNullableNumber(value);
      return quoted === null ? null : quoted * scale;
    };
    // Yahoo writes a market cap it could not work out as 0.
    const marketCap = yahooNullableNumber(result.price.marketCap) || null;
    // Yahoo answers an unknown symbol, such as BRK.B, with an empty company.
    if (currency === null && marketCap === null) {
      throw new InvalidSymbolError(normalizedSymbol, "yahoo");
    }
    const isFund = ["ETF", "MUTUALFUND"].includes(result.price.quoteType ?? "");
    const figures: Record<ListingFigure, number | null> = {
      // A fund has net assets, not the market value of a company.
      marketCap: isFund ? null : marketCap,
      pe: yahooNullableNumber(result.summaryDetail?.trailingPE),
      forwardPe: yahooNullableNumber(result.summaryDetail?.forwardPE),
      eps: yahooNullableNumber(result.defaultKeyStatistics?.trailingEps),
      dividendYield:
        yahooNullableNumber(result.summaryDetail?.dividendYield) ??
        yahooNullableNumber(result.summaryDetail?.yield),
    };
    const withheld = withheldFigures({
      exchange: result.price.exchange,
      currency: result.price.currency,
      reportingCurrency: parseReportingCurrency(result.financialData?.financialCurrency),
      shortName: result.price.shortName,
      country: profile?.country,
      isFund,
      pe: figures.pe,
      forwardPe: figures.forwardPe,
    });
    const reported = [...(withheld?.figures ?? [])].filter((figure) => figures[figure] !== null);
    for (const figure of reported) figures[figure] = null;
    const overview: CompanyOverview = {
      symbol: result.price.symbol.toUpperCase(),
      name: result.price.longName ?? result.price.shortName ?? result.price.symbol,
      description: profile?.longBusinessSummary ?? "",
      exchange: result.price.exchangeName ?? "",
      sector: profile?.sector ?? "",
      industry: profile?.industry ?? "",
      ...figures,
      beta:
        yahooNullableNumber(result.summaryDetail?.beta) ??
        yahooNullableNumber(result.defaultKeyStatistics?.beta),
      week52High: inMajorUnit(result.summaryDetail?.fiftyTwoWeekHigh),
      week52Low: inMajorUnit(result.summaryDetail?.fiftyTwoWeekLow),
      avgVolume: yahooNullableNumber(result.summaryDetail?.averageVolume),
      profitMargin: yahooNullableNumber(result.financialData?.profitMargins),
      revenueGrowth: yahooNullableNumber(result.financialData?.revenueGrowth),
      currency,
      // Trailing EPS is in the trading currency even when the company reports in
      // another: checked on 100 such listings against net income and market cap,
      // except on the markets whose per-share figures are withheld.
      epsCurrency: currency,
      ...(result.price.quoteType ? { instrumentType: result.price.quoteType } : {}),
      ...(withheld && reported.length > 0
        ? { withheldNote: withheldNote(reported, withheld.reason) }
        : {}),
    };

    cache.set(cacheKey, overview, TTL.FUNDAMENTALS);
    return overview;
  } catch (error) {
    const stale = cache.getStale<CompanyOverview>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

export async function getQuote(symbol: string): Promise<StockQuote> {
  const cacheKey = `yahoo:quote:${symbol}`;
  const cached = cache.get<StockQuote>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("yahoo");

    const url = `${BASE_URL}/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
    const result = await fetchYahooChart(symbol, url, {
      headers: { "User-Agent": "OpenCandle/1.0" },
      maxRetryAfterMs: STALE_QUOTE_MAX_RETRY_AFTER_MS,
      providerName: "Yahoo Finance",
    });
    const meta = result.meta;

    const price = meta.regularMarketPrice ?? 0;
    const lastSession =
      isEmptySession(meta, price) || isFlatPastSession(meta, price)
        ? await lastRealSession(symbol, meta)
        : null;
    const { prevClose, change } = lastSession
      ? { prevClose: lastSession.prevClose, change: price - lastSession.prevClose }
      : dayChange(meta, price);
    const changePercent = prevClose !== 0 ? (change / prevClose) * 100 : 0;
    const day = lastSession ?? dayFigures(price, meta, result.indicators.quote[0]);

    const quote: StockQuote = {
      symbol: meta.symbol,
      name:
        typeof meta.longName === "string" && meta.longName.trim() !== ""
          ? meta.longName.trim()
          : typeof meta.shortName === "string" && meta.shortName.trim() !== ""
            ? meta.shortName.trim()
            : undefined,
      price,
      change,
      changePercent,
      open: day?.open ?? NaN,
      high: day?.high ?? NaN,
      low: day?.low ?? NaN,
      previousClose: prevClose,
      volume: meta.regularMarketVolume ?? 0,
      marketCap: 0,
      pe: null, // Not in chart endpoint
      week52High: meta.fiftyTwoWeekHigh ?? 0,
      week52Low: meta.fiftyTwoWeekLow ?? 0,
      timestamp: Date.now(),
      asOf: yahooMarketTimeToIso(meta.regularMarketTime),
      ...yahooExchangeSession(meta),
      ...(typeof meta.instrumentType === "string" && meta.instrumentType !== ""
        ? { instrumentType: meta.instrumentType }
        : {}),
    };

    if (isZeroResultQuote(quote)) {
      throw new InvalidSymbolError(symbol.toUpperCase(), "yahoo");
    }

    if (!day) throw new SymbolDataError(symbol, "yahoo", "price disagrees with its day range");

    const enrichedQuote = await enrichQuoteFromYahooQuote(symbol, quote);
    const rawCurrency = typeof meta.currency === "string" ? meta.currency.trim() : null;
    const unit = normalizeCurrencyUnit(rawCurrency);
    if (rawCurrency && !unit) {
      throw new SymbolDataError(symbol, "yahoo", `Unsupported quote currency unit: ${rawCurrency}`);
    }
    enrichedQuote.rawCurrency = rawCurrency;
    enrichedQuote.currency = unit?.currency ?? null;
    if (unit && unit.scale !== 1) {
      for (const field of [
        "price",
        "change",
        "open",
        "high",
        "low",
        "previousClose",
        "week52High",
        "week52Low",
        "extendedPrice",
        "extendedChange",
      ] as const) {
        const value = enrichedQuote[field];
        if (value !== undefined) enrichedQuote[field] = value * unit.scale;
      }
    }
    cache.set(cacheKey, enrichedQuote, TTL.QUOTE);
    return enrichedQuote;
  } catch (error) {
    const stale = cache.getStale<StockQuote>(cacheKey, STALE_LIMIT.QUOTE);
    if (stale) return stale.value;
    throw error;
  }
}

/** The listing exchange's timezone and today's regular session from chart metadata. */
function yahooExchangeSession(
  meta: Record<string, any>,
): Pick<StockQuote, "exchangeTimezone" | "regularSession"> {
  const timezone =
    typeof meta.exchangeTimezoneName === "string" && meta.exchangeTimezoneName.trim() !== ""
      ? meta.exchangeTimezoneName.trim()
      : undefined;
  if (!timezone) return {};
  const regular = meta.currentTradingPeriod?.regular;
  const start = yahooMarketTimeToIso(regular?.start);
  const end = yahooMarketTimeToIso(regular?.end);
  return {
    exchangeTimezone: timezone,
    ...(start && end && start < end ? { regularSession: { start, end } } : {}),
  };
}

/**
 * The previous close and the move from it. While a future is closed, the
 * chart's previous close repeats the last price, which would read as a flat
 * day, so Yahoo's own day change is used instead.
 */
function dayChange(
  meta: Record<string, any>,
  price: number,
): { prevClose: number; change: number } {
  const prevClose = meta.chartPreviousClose ?? meta.previousClose ?? price;
  const reported = meta.fulldayPrice === price ? meta.fulldayChange : undefined;
  if (prevClose === price && Number.isFinite(reported) && reported < price) {
    return { prevClose: price - reported, change: reported };
  }
  return { prevClose, change: price - prevClose };
}

/**
 * On a holiday Yahoo opens a session for an index such as ^VIX with nothing in
 * it: the last close stands in for the previous close, the high and the low.
 */
function isEmptySession(meta: Record<string, any>, price: number): boolean {
  return (
    price > 0 &&
    meta.chartPreviousClose === price &&
    !meta.fulldayChange &&
    !meta.regularMarketVolume &&
    (meta.regularMarketDayHigh ?? 0) === (meta.regularMarketDayLow ?? 0)
  );
}

/**
 * Once a halt outlasts a session, Yahoo repeats the last price as the previous
 * close but keeps the last traded day's volume and range. A day that really
 * closed unchanged looks the same, and its daily bars confirm the flat change.
 */
function isFlatPastSession(meta: Record<string, any>, price: number): boolean {
  return (
    price > 0 &&
    meta.chartPreviousClose === price &&
    !meta.fulldayChange &&
    meta.regularMarketTime < meta.currentTradingPeriod?.regular?.start
  );
}

const DAY_SECONDS = 86_400;
/** Long enough to reach the close before the last trade across a holiday week or an earlier halt. */
const LAST_SESSION_LOOKBACK_DAYS = 30;

/** The session the last price was set in, and the close before it. Null when the daily bars show no earlier one. */
async function lastRealSession(
  symbol: string,
  meta: Record<string, any>,
): Promise<{ prevClose: number; open?: number; high?: number; low?: number } | null> {
  await rateLimiter.acquire("yahoo");
  // Counted back from the last trade: after a long halt, the days before today
  // hold only filler bars at the last price.
  const lastTrade = meta.regularMarketTime;
  const from = lastTrade - LAST_SESSION_LOOKBACK_DAYS * DAY_SECONDS;
  const { timestamp, indicators } = await fetchYahooChart(
    symbol,
    `${BASE_URL}/${encodeURIComponent(symbol)}?interval=1d&period1=${from}&period2=${lastTrade + DAY_SECONDS}`,
    { headers: { "User-Agent": "OpenCandle/1.0" }, providerName: "Yahoo Finance" },
  );
  const localDate = (seconds: number) =>
    localDateTimeParts(new Date(seconds * 1000), meta.exchangeTimezoneName ?? "UTC").date;
  const session = localDate(meta.regularMarketTime);
  const { open, high, low, close } = indicators.quote[0];
  const traded = [...(timestamp ?? []).keys()].filter(
    (index) => close[index] && localDate(timestamp[index]) <= session,
  );
  const [previous, last] = traded.slice(-2);
  if (last === undefined) return null;
  const figure = (values: number[], index: number) => decodeFloat32(values[index]) || undefined;
  return {
    prevClose: figure(close, previous) as number,
    open: figure(open, last),
    high: figure(high, last),
    low: figure(low, last),
  };
}

/** How far the last trade may sit outside Yahoo's day range, which can lag it by a few seconds. */
const DAY_RANGE_LAG = 0.02;

/**
 * The day's open, high and low, each left out when it disagrees with the last
 * price. Null when the price is missing, or so far outside every day range
 * Yahoo reports that the price itself is not to be trusted.
 */
function dayFigures(
  price: number,
  meta: Record<string, any>,
  indicators:
    | YahooChartResponse["chart"]["result"][number]["indicators"]["quote"][number]
    | undefined,
): { open?: number; high?: number; low?: number } | null {
  const positive = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
  if (positive(price) === undefined) return null;

  const range = (high: unknown, low: unknown) => {
    const top = positive(high);
    const bottom = positive(low);
    return top !== undefined && bottom !== undefined ? [{ high: top, low: bottom }] : [];
  };
  const holds = (day: { high: number; low: number }, value: number) =>
    atLeastAsFloat32(day.high, value) && atLeastAsFloat32(value, day.low);
  const candle = range(decodeFloat32(indicators?.high?.[0]), decodeFloat32(indicators?.low?.[0]));
  const ranges = [...candle, ...range(meta.regularMarketDayHigh, meta.regularMarketDayLow)];

  // A candle that neither spans nor closes at the last price belongs to another
  // observation, so its open does too.
  const candleClose = indicators?.close?.[0];
  const candleIsCurrent =
    candle.some((day) => holds(day, price)) ||
    (candleClose != null && Math.fround(candleClose) === Math.fround(price));
  const open =
    (candleIsCurrent ? positive(decodeFloat32(indicators?.open?.[0])) : undefined) ??
    positive(meta.regularMarketOpen);

  const spansPrice = ranges.filter((day) => holds(day, price));
  const day =
    spansPrice.find((candidate) => open !== undefined && holds(candidate, open)) ?? spansPrice[0];
  if (day) {
    return {
      open: open !== undefined && holds(day, open) ? open : undefined,
      // A float32 tie can decode the extreme a cent inside the price; the session
      // traded at that price, so the price bounds the extreme.
      high: Math.max(day.high, price),
      low: Math.min(day.low, price),
    };
  }
  if (ranges.length === 0) return { open };
  const lagging = ranges.find(
    ({ high, low }) => price <= high * (1 + DAY_RANGE_LAG) && price >= low * (1 - DAY_RANGE_LAG),
  );
  if (!lagging) return null;
  return {
    open,
    high: lagging.high >= price ? lagging.high : undefined,
    low: lagging.low <= price ? lagging.low : undefined,
  };
}

// Above 131072 a float32 step is wider than a cent, so a candle extreme that equals the
// price can decode a cent short of it. Compare at the precision the candle carries.
function atLeastAsFloat32(upper: number, lower: number): boolean {
  return upper >= lower || Math.fround(upper) >= Math.fround(lower);
}

/**
 * Fetch one chart result. Yahoo answers a delisted or no-data symbol with a
 * `chart.error` body (HTTP 404, or 200): that rejects this symbol, so it is a
 * `SymbolDataError`, not a provider failure that counts toward the circuit.
 */
async function fetchYahooChart(
  symbol: string,
  url: string,
  options: Parameters<typeof httpGet>[1],
): Promise<YahooChartResponse["chart"]["result"][number]> {
  let data: YahooChartResponse;
  try {
    data = await httpGet<YahooChartResponse>(url, options);
  } catch (error) {
    const chartError =
      error instanceof HttpError && error.status === 404 && chartErrorOf(error.body);
    if (chartError) throw rejectedSymbol(symbol, chartError);
    throw error;
  }
  const chartError = chartErrorOf(data);
  if (chartError) throw rejectedSymbol(symbol, chartError);
  const result = data?.chart?.result?.[0];
  if (!result) throw new SymbolDataError(symbol, "yahoo", "no chart data returned");
  return result;
}

function rejectedSymbol(symbol: string, detail: string): SymbolDataError {
  const hint = shareClassHint(symbol);
  return new SymbolDataError(symbol, "yahoo", hint ? `${detail}. ${hint}` : detail);
}

function chartErrorOf(body: unknown): string | undefined {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  const error = (parsed as Partial<YahooChartResponse> | null)?.chart?.error;
  if (!error || typeof error !== "object") return undefined;
  const detail = [error.description, error.code].find(
    (value) => typeof value === "string" && value.trim() !== "",
  );
  return detail?.trim() ?? "chart error";
}

// Chart indicator arrays carry float32 values: 100.49 arrives as 100.48999786376953,
// below a meta price of 100.49. Decode to the shortest decimal with the same float32.
function decodeFloat32(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || Math.fround(value) !== value) return value;
  for (let digits = 1; digits <= 9; digits++) {
    const decoded = Number(value.toPrecision(digits));
    if (Math.fround(decoded) === value) return decoded;
  }
  return value;
}

async function enrichQuoteFromYahooQuote(
  symbol: string,
  chartQuote: StockQuote,
): Promise<StockQuote> {
  try {
    await rateLimiter.acquire("yahoo");
    const yahooQuote = (await withTimeout(
      getYahooFinance2Client().quote(symbol),
      EXTENDED_QUOTE_TIMEOUT_MS,
    )) as YahooFinance2Quote | null;
    if (!yahooQuote) return chartQuote;

    const withheld = withheldFigures({
      exchange: yahooQuote.exchange,
      shortName: yahooQuote.shortName,
      currency: yahooQuote.currency,
      reportingCurrency: parseReportingCurrency(yahooQuote.financialCurrency),
    });
    const marketCap = withheld?.figures.has("marketCap") ? undefined : yahooQuote.marketCap;
    const quote: StockQuote =
      typeof marketCap === "number" && Number.isFinite(marketCap) && marketCap > 0
        ? { ...chartQuote, marketCap }
        : chartQuote;
    const marketState = normalizeMarketState(yahooQuote.marketState);
    if (!marketState) return quote;
    const withMarketState: StockQuote = { ...quote, marketState };
    if (marketState !== "PRE" && marketState !== "POST") return withMarketState;

    const extended =
      marketState === "PRE" ? preMarketFields(yahooQuote) : postMarketFields(yahooQuote);
    if (!Number.isFinite(extended.price)) return withMarketState;

    return {
      ...withMarketState,
      extendedPrice: extended.price,
      extendedChange: extended.change,
      extendedChangePercent: extended.changePercent,
      extendedAsOf: yahooMarketTimeToIso(extended.time),
    };
  } catch {
    return chartQuote;
  }
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Yahoo extended-hours lookup timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function normalizeMarketState(value: string | undefined): StockQuote["marketState"] | undefined {
  if (value === "PRE" || value === "PREPRE") return "PRE";
  if (value === "POST" || value === "POSTPOST") return "POST";
  if (value === "REGULAR" || value === "CLOSED") return value;
  return undefined;
}

function preMarketFields(quote: YahooFinance2Quote) {
  return {
    price: quote.extendedMarketPrice ?? quote.preMarketPrice,
    change: quote.extendedMarketChange ?? quote.preMarketChange,
    changePercent: quote.extendedMarketChangePercent ?? quote.preMarketChangePercent,
    time: quote.extendedMarketTime ?? quote.preMarketTime,
  };
}

function postMarketFields(quote: YahooFinance2Quote) {
  return {
    price: quote.extendedMarketPrice ?? quote.postMarketPrice,
    change: quote.extendedMarketChange ?? quote.postMarketChange,
    changePercent: quote.extendedMarketChangePercent ?? quote.postMarketChangePercent,
    time: quote.extendedMarketTime ?? quote.postMarketTime,
  };
}

type YahooFundamentalsRow = {
  date?: Date | string | number;
  totalRevenue?: number;
  grossProfit?: number;
  operatingIncome?: number;
  netIncome?: number;
  netIncomeCommonStockholders?: number;
  basicEPS?: number;
  dilutedEPS?: number;
  totalAssets?: number;
  totalLiabilitiesNetMinorityInterest?: number;
  totalLiabilities?: number;
  stockholdersEquity?: number;
  commonStockEquity?: number;
  cashFlowFromContinuingOperatingActivities?: number;
  operatingCashFlow?: number;
  freeCashFlow?: number;
  capitalExpenditure?: number;
  capitalExpenditures?: number;
  totalDebt?: number;
  cashAndCashEquivalents?: number;
  cashCashEquivalentsAndShortTermInvestments?: number;
  availableForSaleSecurities?: number;
  heldToMaturitySecurities?: number;
  interestExpense?: number;
  interestIncome?: number;
  pretaxIncome?: number;
  taxProvision?: number;
  interestPaidCFF?: number;
  interestReceivedCFI?: number;
  ordinarySharesNumber?: number;
  shareIssued?: number;
  dilutedAverageShares?: number;
  basicAverageShares?: number;
};

export async function getYahooFinancials(symbol: string): Promise<FinancialStatement[]> {
  const normalizedSymbol = symbol.toUpperCase();
  const cacheKey = `yahoo:financials:${normalizedSymbol}`;
  const cached = cache.get<FinancialStatement[]>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("yahoo");

    const period1 = new Date();
    period1.setUTCFullYear(period1.getUTCFullYear() - 6);
    const [rows, currency] = await Promise.all([
      getYahooFinance2Client().fundamentalsTimeSeries(
        normalizedSymbol,
        {
          period1,
          period2: new Date(),
          type: "annual",
          module: "all",
        },
        { validateResult: false },
      ) as Promise<YahooFundamentalsRow[]>,
      getYahooReportingCurrency(normalizedSymbol),
    ]);

    const statements = rows
      .map((row) => yahooFundamentalsRowToStatement(row, currency.code))
      .filter((statement): statement is FinancialStatement => statement !== null)
      .sort((a, b) => b.fiscalDate.localeCompare(a.fiscalDate))
      .slice(0, 4);

    if (statements.length === 0) {
      throw new Error(`Yahoo Finance: no financial statements returned for ${normalizedSymbol}`);
    }

    // A failed currency lookup is retried on the next call, not kept for a day.
    if (!currency.lookupFailed) cache.set(cacheKey, statements, TTL.FUNDAMENTALS);
    return statements;
  } catch (error) {
    const stale = cache.getStale<FinancialStatement[]>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

/** The library drops the rows' currency code, so ask the quote, then the raw rows (no crumb). */
async function getYahooReportingCurrency(
  symbol: string,
): Promise<{ code: string | null; lookupFailed: boolean }> {
  try {
    await rateLimiter.acquire("yahoo");
    const quote = (await withTimeout(
      getYahooFinance2Client().quote(symbol),
      EXTENDED_QUOTE_TIMEOUT_MS,
    )) as YahooFinance2Quote | null;
    return { code: parseReportingCurrency(quote?.financialCurrency), lookupFailed: false };
  } catch {
    // Fall through to the raw rows.
  }
  try {
    return { code: await getYahooTimeseriesCurrency(symbol), lookupFailed: false };
  } catch {
    return { code: null, lookupFailed: true };
  }
}

type YahooTimeseriesResponse = {
  timeseries: { result: Array<Record<string, unknown>> };
};

async function getYahooTimeseriesCurrency(symbol: string): Promise<string | null> {
  await rateLimiter.acquire("yahoo");
  const encoded = encodeURIComponent(symbol);
  const now = new Date();
  const period2 = Math.floor(now.getTime() / 1000);
  const period1 = Math.floor(now.setUTCFullYear(now.getUTCFullYear() - 6) / 1000);
  const data = await httpGet<YahooTimeseriesResponse>(
    `${TIMESERIES_URL}/${encoded}?symbol=${encoded}&type=annualTotalRevenue,annualNetIncome,annualTotalAssets&period1=${period1}&period2=${period2}`,
    { headers: { "User-Agent": "OpenCandle/1.0" } },
  );
  const codes = new Set(
    data.timeseries.result
      .flatMap((series) => Object.values(series).flat())
      .map((row) => (row as { currencyCode?: string } | null)?.currencyCode)
      .filter(Boolean),
  );
  return codes.size === 1 ? parseReportingCurrency([...codes][0]) : null;
}

function yahooFundamentalsRowToStatement(
  row: YahooFundamentalsRow,
  currency: string | null,
): FinancialStatement | null {
  const fiscalDate = yahooMarketTimeToIso(row.date)?.slice(0, 10);
  if (!fiscalDate) return null;

  const operatingCashFlowValue =
    row.cashFlowFromContinuingOperatingActivities ?? row.operatingCashFlow;
  const capitalExpenditureValue = row.capitalExpenditure ?? row.capitalExpenditures;
  const freeCashFlow =
    row.freeCashFlow ??
    (operatingCashFlowValue != null && capitalExpenditureValue != null
      ? operatingCashFlowValue + capitalExpenditureValue
      : null);

  return {
    fiscalDate,
    revenue: row.totalRevenue ?? null,
    grossProfit: row.grossProfit ?? null,
    operatingIncome: row.operatingIncome ?? null,
    netIncome: row.netIncome ?? row.netIncomeCommonStockholders ?? null,
    eps: row.dilutedEPS ?? row.basicEPS ?? null,
    totalAssets: row.totalAssets ?? null,
    totalLiabilities: row.totalLiabilitiesNetMinorityInterest ?? row.totalLiabilities ?? null,
    totalEquity: row.stockholdersEquity ?? row.commonStockEquity ?? null,
    operatingCashFlow: operatingCashFlowValue ?? null,
    freeCashFlow,
    totalDebt: row.totalDebt,
    cashAndEquivalents: row.cashAndCashEquivalents,
    shortTermInvestments:
      row.cashCashEquivalentsAndShortTermInvestments != null && row.cashAndCashEquivalents != null
        ? row.cashCashEquivalentsAndShortTermInvestments - row.cashAndCashEquivalents
        : undefined,
    longTermDebtSecurities:
      (row.availableForSaleSecurities ?? 0) + (row.heldToMaturitySecurities ?? 0),
    interestExpense: row.interestExpense,
    interestIncome: row.interestIncome,
    pretaxIncome: row.pretaxIncome,
    taxProvision: row.taxProvision,
    ...(row.interestPaidCFF ? { interestPaidInFinancing: true } : {}),
    ...(row.interestReceivedCFI ? { interestReceivedInInvesting: true } : {}),
    sharesOutstanding:
      row.ordinarySharesNumber ??
      row.shareIssued ??
      row.dilutedAverageShares ??
      row.basicAverageShares,
    currency,
  };
}

function isZeroResultQuote(quote: StockQuote): boolean {
  return quote.price === 0 && quote.volume === 0 && quote.week52High === 0 && quote.week52Low === 0;
}

export async function getHistory(
  symbol: string,
  range: string = "6mo",
  interval: string = "1d",
): Promise<OHLCV[]> {
  return (await getHistorySeries(symbol, range, interval)).bars;
}

type HistoryVenue = Pick<HistorySeries, "venue" | "currency">;

/**
 * History bars with the listing's exchange session and price currency. Each
 * bar is dated in the exchange's own timezone: Yahoo stamps a daily bar at the
 * session open, which for Sydney is 23:00 UTC the day before.
 */
export async function getHistorySeries(
  symbol: string,
  range: string = "6mo",
  interval: string = "1d",
): Promise<HistorySeries> {
  const cacheKey = `yahoo:history:${symbol}:${range}:${interval}`;
  const venueKey = `yahoo:history-venue:${symbol}:${range}:${interval}`;
  const cached = cache.get<OHLCV[]>(cacheKey);
  if (cached) return { bars: cached, ...(cache.get<HistoryVenue>(venueKey) ?? { venue: {} }) };

  try {
    await rateLimiter.acquire("yahoo");

    const url = `${BASE_URL}/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
    const result = await fetchYahooChart(symbol, url, {
      headers: { "User-Agent": "OpenCandle/1.0" },
      providerName: "Yahoo Finance",
    });
    const rawUnit = result.meta.currency?.trim();
    const unit = normalizeCurrencyUnit(rawUnit);
    if (rawUnit && !unit) {
      throw new SymbolDataError(symbol, "yahoo", `Unsupported quote currency unit: ${rawUnit}`);
    }
    const scale = unit?.scale ?? 1;
    const session = yahooExchangeSession(result.meta);
    const localDate = exchangeDateFormatter(session.exchangeTimezone);
    const timestamps = result.timestamp;
    const quotes = result.indicators.quote[0];
    // For a listing quoted in pence, cents or agorot, Yahoo takes the dividend
    // off as if it were in pounds, rand or shekels, a hundredth of its size, so
    // its adjusted closes leave nearly all dividends out.
    const adjustedCloses = scale === 1 ? result.indicators.adjclose?.[0]?.adjclose : undefined;

    const ohlcv: OHLCV[] = timestamps
      .map((ts, i) => ({
        date: localDate?.(ts) ?? new Date(ts * 1000).toISOString().split("T")[0],
        timestamp: ts,
        open: quotes.open[i],
        high: quotes.high[i],
        low: quotes.low[i],
        close: quotes.close[i],
        volume: quotes.volume[i],
        ...(adjustedCloses?.[i] != null ? { adjustedClose: adjustedCloses[i] } : {}),
      }))
      .filter((bar) => bar.open != null && bar.close != null)
      .map((bar) => ({
        ...bar,
        open: bar.open * scale,
        high: bar.high * scale,
        low: bar.low * scale,
        close: bar.close * scale,
      }));
    const venue: HistoryVenue = {
      // Without a usable timezone the bar dates are UTC dates, so the session is unknown.
      venue: localDate ? quoteVenue(session) : quoteVenue({ currency: unit?.currency ?? null }),
      ...(unit ? { currency: unit.currency } : {}),
    };

    cache.set(cacheKey, ohlcv, TTL.HISTORY);
    cache.set(venueKey, venue, TTL.HISTORY);
    return { bars: ohlcv, ...venue };
  } catch (error) {
    const stale = cache.getStale<OHLCV[]>(cacheKey, STALE_LIMIT.HISTORY);
    if (stale) {
      const staleVenue = cache.getStale<HistoryVenue>(venueKey, STALE_LIMIT.HISTORY);
      return { bars: stale.value, ...(staleVenue?.value ?? { venue: {} }) };
    }
    throw error;
  }
}

/** Formats epoch seconds as a date in `timezone`; undefined when the timezone is unusable. */
function exchangeDateFormatter(
  timezone: string | undefined,
): ((epochSeconds: number) => string) | undefined {
  if (!timezone) return undefined;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return undefined;
  }
  return (epochSeconds) => {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(epochSeconds * 1000)).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}

export async function getFundHoldings(symbol: string): Promise<FundHoldings> {
  const normalizedSymbol = symbol.toUpperCase();
  const cacheKey = `yahoo:fund-holdings:${normalizedSymbol}`;
  const cached = cache.get<FundHoldings>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("yahoo");

    const data = await getFundHoldingsSummary(normalizedSymbol);
    const result = data.quoteSummary.result?.[0];
    if (data.quoteSummary.error) {
      throw new Error(
        `Yahoo Finance: ${data.quoteSummary.error.description ?? data.quoteSummary.error.code ?? "quoteSummary error"}`,
      );
    }
    if (!result?.topHoldings?.holdings?.length) {
      throw new Error(`Yahoo Finance: no fund holdings returned for ${normalizedSymbol}`);
    }

    const holdings: FundHoldings = {
      symbol: result.price?.symbol?.toUpperCase() ?? normalizedSymbol,
      name: result.price?.shortName ?? result.price?.longName,
      provider: "yahoo",
      holdings: result.topHoldings.holdings.flatMap((holding) => {
        const holdingSymbol = holding.symbol?.trim().toUpperCase();
        const weight = normalizeHoldingWeight(holding.holdingPercent);
        if (!holdingSymbol || weight === undefined) return [];
        return [
          {
            symbol: holdingSymbol,
            name: holding.holdingName?.trim() || holdingSymbol,
            weight,
          },
        ];
      }),
      sectorWeights: normalizeSectorWeights(
        result.topHoldings.sectorWeightings ?? result.topHoldings.equityHoldings?.sectorWeightings,
      ),
    };
    if (holdings.holdings.length === 0) {
      throw new Error(`Yahoo Finance: no weighted fund holdings returned for ${normalizedSymbol}`);
    }

    cache.set(cacheKey, holdings, TTL.FUNDAMENTALS);
    return holdings;
  } catch (error) {
    const stale = cache.getStale<FundHoldings>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

/**
 * A fund's stock, bond and other shares of its holdings, from Yahoo's fund
 * composition, or null when Yahoo reports no composition for the fund.
 */
export async function getFundAssetMix(symbol: string): Promise<AssetMix | null> {
  const normalizedSymbol = symbol.toUpperCase();
  const cacheKey = `yahoo:fund-asset-mix:${normalizedSymbol}`;
  const cached = cache.get<AssetMix | null>(cacheKey);
  if (cached !== undefined) return cached;

  await rateLimiter.acquire("yahoo");
  const mix = fundAssetMix(await getFundCompositionSummary(normalizedSymbol));
  cache.set(cacheKey, mix, TTL.FUNDAMENTALS);
  return mix;
}

/**
 * Yahoo reports each position as a fraction of the fund. A fund holding no
 * stocks or bonds, such as a gold trust, still reports its other position, so
 * only a composition with no positions at all leaves the mix unknown.
 */
function fundAssetMix(composition: YahooQuoteSummaryResult["topHoldings"]): AssetMix | null {
  const reported = [
    composition?.stockPosition,
    composition?.bondPosition,
    composition?.cashPosition,
    composition?.otherPosition,
    composition?.preferredPosition,
    composition?.convertiblePosition,
  ].reduce((sum: number, position) => sum + Math.max(0, yahooNumber(position) ?? 0), 0);
  if (reported <= 0) return null;
  const stocks = Math.max(0, yahooNumber(composition?.stockPosition) ?? 0);
  const bonds = Math.max(0, yahooNumber(composition?.bondPosition) ?? 0);
  const percent = (share: number) => Math.round(share * 10_000) / 100;
  return {
    stocks: percent(stocks),
    bonds: percent(bonds),
    other: percent(Math.max(0, 1 - stocks - bonds)),
  };
}

async function getFundCompositionSummary(
  symbol: string,
): Promise<YahooQuoteSummaryResult["topHoldings"]> {
  try {
    const result = (await getYahooFinance2Client().quoteSummary(
      symbol,
      { modules: ["topHoldings"] },
      { validateResult: false },
    )) as YahooQuoteSummaryResult;
    if (result.topHoldings) return result.topHoldings;
  } catch {
    // Fall through to the raw endpoint.
  }
  const data = await getYahooQuoteSummary(symbol, "topHoldings");
  return data.quoteSummary.result?.[0]?.topHoldings;
}

async function getFundHoldingsSummary(symbol: string): Promise<YahooQuoteSummaryResponse> {
  try {
    const result = await getYahooFinance2Client().quoteSummary(
      symbol,
      { modules: ["price", "topHoldings"] },
      { validateResult: false },
    );
    if (!(result as YahooQuoteSummaryResult).topHoldings?.holdings?.length) {
      throw new Error("Yahoo Finance: no library fund holdings returned");
    }
    return { quoteSummary: { result: [result as YahooQuoteSummaryResult], error: null } };
  } catch (_error) {
    return getYahooQuoteSummary(symbol, "price,topHoldings");
  }
}

async function getYahooCompanySummary(symbol: string): Promise<YahooQuoteSummaryResult> {
  const modules = [
    "price",
    "assetProfile",
    "summaryProfile",
    "summaryDetail",
    "defaultKeyStatistics",
    "financialData",
  ] as const;
  try {
    return (await getYahooFinance2Client().quoteSummary(
      symbol,
      { modules: [...modules] },
      { validateResult: false },
    )) as YahooQuoteSummaryResult;
  } catch (error) {
    if (isYahooUnknownSymbol(error)) throw new InvalidSymbolError(symbol, "yahoo");
    let data: YahooQuoteSummaryResponse;
    try {
      data = await getYahooQuoteSummary(symbol, modules.join(","));
    } catch (directError) {
      if (isYahooUnknownSymbol(directError)) throw new InvalidSymbolError(symbol, "yahoo");
      throw directError;
    }
    if (data.quoteSummary.error) {
      throw new Error(
        `Yahoo Finance: ${data.quoteSummary.error.description ?? data.quoteSummary.error.code ?? "quoteSummary error"}`,
      );
    }
    return data.quoteSummary.result?.[0] ?? {};
  }
}

/** Yahoo's answer for a symbol it does not know, from the library or as an HTTP 404. */
function isYahooUnknownSymbol(error: unknown): boolean {
  if (error instanceof HttpError) return error.status === 404;
  return error instanceof Error && error.message.startsWith("Quote not found for symbol");
}

async function getYahooQuoteSummary(
  symbol: string,
  modules: string,
): Promise<YahooQuoteSummaryResponse> {
  try {
    return await fetchYahooQuoteSummary(symbol, modules);
  } catch (error) {
    if (!isYahooAuthError(error)) throw error;
    return fetchYahooQuoteSummaryWithCrumb(symbol, modules);
  }
}

async function fetchYahooQuoteSummary(
  symbol: string,
  modules: string,
): Promise<YahooQuoteSummaryResponse> {
  const encodedModules = encodeURIComponent(modules);
  const url = `${QUOTE_SUMMARY_URL}/${encodeURIComponent(symbol)}?modules=${encodedModules}`;
  return httpGet<YahooQuoteSummaryResponse>(url, {
    headers: { "User-Agent": "OpenCandle/1.0" },
  });
}

async function fetchYahooQuoteSummaryWithCrumb(
  symbol: string,
  modules: string,
): Promise<YahooQuoteSummaryResponse> {
  const request = ({ crumb, cookie }: YahooCrumb) =>
    httpGet<YahooQuoteSummaryResponse>(
      `${QUOTE_SUMMARY_URL}/${encodeURIComponent(symbol)}?modules=${encodeURIComponent(modules)}&crumb=${encodeURIComponent(crumb)}`,
      { headers: { "User-Agent": BROWSER_UA, Cookie: cookie } },
    );
  const crumb = await getYahooCrumb();
  try {
    return await request(crumb);
  } catch (error) {
    if (!isYahooAuthError(error)) throw error;
    clearCrumbCache();
    return request(await getYahooCrumb());
  }
}

function isYahooAuthError(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 401 || error.status === 429);
}

function normalizeHoldingWeight(value: YahooNumber | undefined): number | undefined {
  const numeric = yahooNumber(value);
  if (numeric === undefined || !Number.isFinite(numeric) || numeric <= 0) return undefined;
  return numeric > 1 ? roundWeight(numeric / 100) : roundWeight(numeric);
}

function yahooNumber(value: YahooNumber | undefined): number | undefined {
  const numeric = typeof value === "number" ? value : value?.raw;
  return numeric !== undefined && Number.isFinite(numeric) ? numeric : undefined;
}

function yahooNullableNumber(value: YahooNumber | undefined): number | null {
  return yahooNumber(value) ?? null;
}

function normalizeSectorWeights(
  sectors: Array<Record<string, YahooNumber>> | undefined,
): Record<string, number> | undefined {
  if (!sectors?.length) return undefined;
  const weights: Record<string, number> = {};
  for (const sector of sectors) {
    for (const [name, rawWeight] of Object.entries(sector)) {
      const weight = normalizeHoldingWeight(rawWeight);
      if (weight !== undefined) weights[name] = weight;
    }
  }
  return Object.keys(weights).length > 0 ? weights : undefined;
}

function roundWeight(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

// --- Options Chain (v7 API with crumb+cookie auth) ---

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const YAHOO_RAW_FETCH_TIMEOUT_MS = 10_000;

let cachedCrumb: { crumb: string; cookie: string; expiresAt: number } | null = null;

export function clearCrumbCache(): void {
  cachedCrumb = null;
}

interface YahooCrumb {
  crumb: string;
  cookie: string;
}

export async function getYahooCrumb(): Promise<YahooCrumb> {
  if (cachedCrumb && Date.now() < cachedCrumb.expiresAt) {
    return { crumb: cachedCrumb.crumb, cookie: cachedCrumb.cookie };
  }

  // Step 1: Hit fc.yahoo.com to get a session cookie
  const cookieRes = await fetch("https://fc.yahoo.com/t", {
    headers: { "User-Agent": BROWSER_UA },
    signal: yahooRawFetchSignal(),
  });
  const setCookie =
    cookieRes.headers.get("set-cookie") ??
    cookieRes.headers.get("x-opencandle-upstream-set-cookie") ??
    "";
  const cookie = setCookie.split(";")[0]; // Extract just the cookie value
  if (!cookie) {
    if (!cookieRes.ok) {
      throw new Error(
        `Yahoo crumb cookie request failed: HTTP ${cookieRes.status} ${cookieRes.statusText}`.trim(),
      );
    }
    throw new Error("Yahoo crumb cookie request did not return a session cookie");
  }

  // Step 2: Use the cookie to get a crumb
  const crumbRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": BROWSER_UA, Cookie: cookie },
    signal: yahooRawFetchSignal(),
  });
  if (!crumbRes.ok) {
    throw new Error(
      `Yahoo crumb request failed: HTTP ${crumbRes.status} ${crumbRes.statusText}`.trim(),
    );
  }
  const crumb = (await crumbRes.text()).trim();

  if (!crumb || crumb.includes("Unauthorized")) {
    throw new Error("Failed to acquire Yahoo Finance crumb");
  }

  cachedCrumb = { crumb, cookie, expiresAt: Date.now() + TTL.CRUMB };
  return { crumb, cookie };
}

interface YahooOptionsResponse {
  optionChain: {
    result: Array<{
      underlyingSymbol: string;
      expirationDates: number[];
      quote: Record<string, any>;
      options: Array<{
        expirationDate: number;
        calls: any[];
        puts: any[];
      }>;
    }>;
    error?: any;
  };
}

export async function getOptionsChain(symbol: string, expiration?: number): Promise<OptionsChain> {
  const cacheKey = `yahoo:options:${symbol}:${expiration ?? "nearest"}`;
  const cached = cache.get<OptionsChain>(cacheKey);
  if (cached) return withCurrentOptionsQuoteStatus(cached);

  await rateLimiter.acquire("yahoo");

  const dateParam = expiration ? `&date=${expiration}` : "";
  const request = ({ crumb, cookie }: YahooCrumb) =>
    fetch(
      `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}?crumb=${encodeURIComponent(crumb)}${dateParam}`,
      { headers: { "User-Agent": BROWSER_UA, Cookie: cookie }, signal: yahooRawFetchSignal() },
    );

  let res: Response | null = null;
  let fetchError: unknown;
  try {
    res = await request(await getYahooCrumb());
  } catch (error) {
    fetchError = error;
  }

  // On 401 or 429, refresh crumb and retry once
  if (res?.status === 401 || res?.status === 429) {
    try {
      clearCrumbCache();
      res = await request(await getYahooCrumb());
    } catch (error) {
      fetchError = error;
      res = null;
    }
  }

  // If still failing, fall back to yahoo-finance2
  if (!res?.ok) {
    let fallbackError: unknown;
    try {
      const fallbackData = await fetchOptionsViaYahooFinance2(symbol, expiration);
      const chain = parseOptionsResponse(symbol, fallbackData, await getRiskFreeRate());
      cache.set(cacheKey, chain, TTL.OPTIONS_CHAIN);
      return chain;
    } catch (error) {
      // The fallback did answer; this is about the symbol, not a failed fetch.
      if (error instanceof InvalidSymbolError || error instanceof SymbolDataError) throw error;
      fallbackError = error;
    }
    // All fetches failed — try stale cache before giving up
    const stale = cache.getStale<OptionsChain>(cacheKey, STALE_LIMIT.OPTIONS_CHAIN);
    if (stale) return withCurrentOptionsQuoteStatus(stale.value);
    if (res) {
      const message = `Yahoo Finance options: HTTP ${res.status}`;
      if (fallbackError instanceof Error) {
        throw new Error(`${message}; yahoo-finance2 fallback failed: ${fallbackError.message}`);
      }
      throw new Error(message);
    }
    if (fallbackError instanceof Error) {
      const message =
        fetchError instanceof Error ? fetchError.message : "Yahoo Finance options: fetch failed";
      throw new Error(`${message}; yahoo-finance2 fallback failed: ${fallbackError.message}`);
    }
    throw fetchError instanceof Error
      ? fetchError
      : new Error("Yahoo Finance options: fetch failed");
  }

  const data: YahooOptionsResponse = await res.json();
  const chain = parseOptionsResponse(symbol, data, await getRiskFreeRate());
  cache.set(cacheKey, chain, TTL.OPTIONS_CHAIN);
  return chain;
}

function yahooRawFetchSignal(): AbortSignal {
  return withCurrentAbortSignal(AbortSignal.timeout(YAHOO_RAW_FETCH_TIMEOUT_MS));
}

/**
 * Compute time to expiry in years from a Yahoo expiration timestamp (midnight UTC).
 * US equity options expire at 4:00 PM ET. During EDT that is 20:00 UTC.
 * We use 21:00 UTC (4 PM EST / 5 PM EDT) as a conservative close offset
 * and apply a floor of ~1 hour to prevent numerical instability near expiry.
 */
export function computeTimeToExpiry(expirationTs: number, nowMs: number = Date.now()): number {
  const MARKET_CLOSE_OFFSET_S = 21 * 3600; // 21:00 UTC ≈ 4 PM ET
  const MIN_TIME_YEARS = 1 / (365 * 24); // ~1 hour floor
  const SECONDS_PER_YEAR = 365 * 24 * 3600;

  const expiryCloseTs = expirationTs + MARKET_CLOSE_OFFSET_S;
  const remainingS = expiryCloseTs - nowMs / 1000;

  if (remainingS <= 0) return 0;
  return Math.max(MIN_TIME_YEARS, remainingS / SECONDS_PER_YEAR);
}

/** Holiday-aware ET calendar fallback when Yahoo does not report a market state. */
function getUsOptionsMarketSessionFromCalendar(now: Date = new Date()): OptionsMarketSession {
  switch (classifyMarketStatusAt(now)) {
    case "pre_market":
      return "pre_market";
    case "open":
      return "regular";
    case "after_close":
    case "closed_after_hours":
      return "after_hours";
    default:
      return "closed";
  }
}

const YAHOO_MARKET_STATE_SESSIONS: Record<string, OptionsMarketSession> = {
  PREPRE: "pre_market",
  PRE: "pre_market",
  REGULAR: "regular",
  POST: "after_hours",
  POSTPOST: "after_hours",
  CLOSED: "closed",
};

/**
 * Prefer Yahoo's reported marketState (it reflects exchange holidays and early
 * closes); fall back to the local ET market calendar only when it is missing or
 * unrecognized.
 */
function resolveOptionsMarketSession(
  providerMarketState: unknown,
  now: Date = new Date(),
): ResolvedOptionsMarketSession {
  const raw = typeof providerMarketState === "string" ? providerMarketState.trim() : "";
  const fromProvider = raw ? YAHOO_MARKET_STATE_SESSIONS[raw.toUpperCase()] : undefined;
  return {
    marketSession: fromProvider ?? getUsOptionsMarketSessionFromCalendar(now),
    marketSessionSource: fromProvider ? "provider_market_state" : "local_calendar",
    ...(raw ? { providerMarketState: raw } : {}),
  };
}

const OPTIONS_SESSION_LABELS: Record<OptionsMarketSession, string> = {
  pre_market: "in pre-market",
  regular: "in its regular session",
  after_hours: "after hours",
  closed: "closed",
};

function latestTradeIso(contracts: OptionContract[]): string | undefined {
  let latest: string | undefined;
  for (const c of contracts) {
    if (c.lastTradeDate && (!latest || c.lastTradeDate > latest)) latest = c.lastTradeDate;
  }
  return latest;
}

type ResolvedOptionsMarketSession = Pick<
  OptionsQuoteStatus,
  "marketSession" | "marketSessionSource" | "providerMarketState"
>;

/**
 * A cached chain keeps the session it was fetched in. If it was classified as
 * the regular session and the regular session has since ended, reclassify it
 * from the local calendar so a cached or stale chain is never served as live.
 */
function withCurrentOptionsQuoteStatus(chain: OptionsChain, now: Date = new Date()): OptionsChain {
  if (chain.quoteStatus.marketSession !== "regular") return chain;
  const currentSession = getUsOptionsMarketSessionFromCalendar(now);
  if (currentSession === "regular") return chain;
  const { providerMarketState } = chain.quoteStatus;
  return {
    ...chain,
    quoteStatus: buildOptionsQuoteStatus([...chain.calls, ...chain.puts], {
      marketSession: currentSession,
      marketSessionSource: "local_calendar_recheck",
      ...(providerMarketState ? { providerMarketState } : {}),
    }),
  };
}

function buildOptionsQuoteStatus(
  contracts: OptionContract[],
  session: ResolvedOptionsMarketSession,
): OptionsQuoteStatus {
  const { marketSession } = session;
  const totalContracts = contracts.length;
  const zeroBidAskContracts = contracts.filter((c) => c.bid === 0 && c.ask === 0).length;
  const allZeroBidAsk = totalContracts > 0 && zeroBidAskContracts === totalContracts;
  const hasNonZeroBidAsk = contracts.some((c) => c.bid > 0 || c.ask > 0);
  const latestContractTradeAt = latestTradeIso(contracts);
  const base = {
    ...session,
    zeroBidAskContracts,
    totalContracts,
    ...(latestContractTradeAt ? { latestContractTradeAt } : {}),
  };

  if (allZeroBidAsk && marketSession !== "regular") {
    return {
      ...base,
      bidAskState: "closed_market_or_stale_quotes",
      warning:
        "All option contracts have $0.00/$0.00 bid/ask before regular options trading or outside market hours. These are closed-market or stale quotes, not evidence of live illiquidity.",
    };
  }

  if (allZeroBidAsk) {
    return {
      ...base,
      bidAskState: "live_zero_bid_ask",
      warning:
        "All option contracts have $0.00/$0.00 bid/ask during regular options trading hours. This may indicate live illiquidity; it is unconfirmed without a broker quote.",
    };
  }

  if (hasNonZeroBidAsk && marketSession !== "regular") {
    return {
      ...base,
      bidAskState: "last_session_quotes",
      warning: `The options market is ${OPTIONS_SESSION_LABELS[marketSession]}. Bid/ask quotes are carried over from the last regular session and are not executable now. No bid/ask midpoint is a live premium.`,
    };
  }

  return {
    ...base,
    bidAskState: hasNonZeroBidAsk ? "live_quotes" : "mixed_or_unknown",
  };
}

type RiskFreeRate = Pick<OptionsGreeksModel, "riskFreeRate" | "riskFreeRateAsOf">;

/** Used, and stated, only when the Treasury bill quote is unavailable. */
const ASSUMED_RISK_FREE_RATE: RiskFreeRate = { riskFreeRate: 0.05, riskFreeRateAsOf: null };
const BILL_DAYS = 91;

/**
 * The 13-week US Treasury bill rate from Yahoo's ^IRX, as a continuous annual
 * rate. An option chain is still worth showing without it, so this never fails.
 */
async function getRiskFreeRate(): Promise<RiskFreeRate> {
  // Read in its own scope: a cached bill rate must not label a fresh chain as cached.
  const { value } = await runWithStaleMetadata(async () => {
    const cacheKey = "yahoo:risk-free-rate";
    const cached = cache.get<RiskFreeRate>(cacheKey);
    if (cached) return cached;
    try {
      await rateLimiter.acquire("yahoo");
      const { meta } = await fetchYahooChart(
        "^IRX",
        `${BASE_URL}/${encodeURIComponent("^IRX")}?interval=1d&range=1d`,
        {
          headers: { "User-Agent": "OpenCandle/1.0" },
          timeoutMs: EXTENDED_QUOTE_TIMEOUT_MS,
          maxRetries: 0,
          providerName: "Yahoo Finance",
        },
      );
      const percent = meta.regularMarketPrice;
      const asOf = yahooMarketTimeToIso(meta.regularMarketTime);
      // The range also catches a feed that states ten times the percent, as Cboe's index does.
      if (!asOf || !(percent > 0 && percent < 20)) throw new Error("unusable Treasury bill quote");
      const rate = {
        // A bill is quoted as a discount from face value over a 360-day year.
        riskFreeRate: (-Math.log(1 - ((percent / 100) * BILL_DAYS) / 360) * 365) / BILL_DAYS,
        riskFreeRateAsOf: asOf.slice(0, 10),
      };
      cache.set(cacheKey, rate, TTL.MACRO);
      return rate;
    } catch {
      return (
        cache.getStale<RiskFreeRate>(cacheKey, STALE_LIMIT.MACRO)?.value ?? ASSUMED_RISK_FREE_RATE
      );
    }
  });
  return value;
}

/**
 * The underlying's annual dividend yield as a fraction, or null when not stated.
 * Yahoo gives `dividendYield` in percent. Its `trailingAnnualDividendYield` is a
 * fraction but unusable: for ADRs it divides a home-currency or per-ordinary-share
 * payout by the dollar price, and it is 0 for many funds that do pay.
 */
function quotedDividendYield(quote: Record<string, any>): number | null {
  const percent = quote.dividendYield;
  return typeof percent === "number" && percent >= 0 ? percent / 100 : null;
}

function parseOptionsResponse(
  symbol: string,
  data: YahooOptionsResponse,
  rate: RiskFreeRate,
): OptionsChain {
  if (data.optionChain.error) {
    throw new Error(`Yahoo Finance options: ${JSON.stringify(data.optionChain.error)}`);
  }

  const result: YahooOptionsResponse["optionChain"]["result"][number] | undefined =
    data.optionChain.result[0];
  if (!result) throw new SymbolDataError(symbol, "yahoo", "no options listed");
  const quote = result.quote;
  const opts: (typeof result.options)[number] | undefined = result.options[0];
  const units = resolveOptionsUnits(quote.currency, [
    ...(opts?.calls ?? []),
    ...(opts?.puts ?? []),
  ]);
  const underlyingPrice = (quote.regularMarketPrice ?? 0) * units.underlyingScale;
  if (!opts && underlyingPrice === 0) {
    throw new InvalidSymbolError(result.underlyingSymbol, "yahoo");
  }
  if (!opts) throw new SymbolDataError(symbol, "yahoo", "no options listed");
  const dividendYield = quotedDividendYield(quote);

  const expirationTs = opts.expirationDate;
  const expirationDate = new Date(expirationTs * 1000).toISOString().split("T")[0];
  const timeYears = computeTimeToExpiry(expirationTs);

  const mapContract = (c: any, type: "call" | "put"): OptionContract => {
    const scale = units.contractScale(c);
    const strike = (c.strike ?? 0) * scale;
    const quotedIv = c.impliedVolatility ?? 0;
    // Yahoo sends 0 or a stub such as 0.00001 when it has no implied volatility.
    const iv = quotedIv >= 0.001 ? quotedIv : 0;
    const greeks = computeGreeks({
      type,
      spot: underlyingPrice,
      strike,
      timeYears,
      iv,
      riskFreeRate: rate.riskFreeRate,
      dividendYield: dividendYield ?? 0,
    });
    return {
      contractSymbol: c.contractSymbol ?? "",
      type,
      strike,
      expiration: expirationDate,
      bid: (c.bid ?? 0) * scale,
      ask: (c.ask ?? 0) * scale,
      lastPrice: (c.lastPrice ?? 0) * scale,
      volume: c.volume ?? 0,
      openInterest: c.openInterest ?? 0,
      impliedVolatility: iv || null,
      inTheMoney: c.inTheMoney ?? false,
      greeks,
      ...optionalLastTradeDate(c.lastTradeDate),
    };
  };

  const calls = (opts.calls ?? []).map((c: any) => mapContract(c, "call"));
  const puts = (opts.puts ?? []).map((c: any) => mapContract(c, "put"));
  const totalCallVolume = calls.reduce((s, c) => s + c.volume, 0);
  const totalPutVolume = puts.reduce((s, c) => s + c.volume, 0);
  const quoteStatus = buildOptionsQuoteStatus(
    [...calls, ...puts],
    resolveOptionsMarketSession(quote.marketState),
  );

  return {
    symbol: result.underlyingSymbol,
    underlyingPrice,
    currency: units.currency,
    ...(units.currency === null && units.stated.length > 0
      ? { statedCurrencies: units.stated }
      : {}),
    expirationDate,
    expirationDates: result.expirationDates.map(
      (ts) => new Date(ts * 1000).toISOString().split("T")[0],
    ),
    calls,
    puts,
    totalCallVolume,
    totalPutVolume,
    putCallRatio: totalCallVolume > 0 ? totalPutVolume / totalCallVolume : null,
    greeksModel: { dividendYield, ...rate, expired: timeYears <= 0 },
    quoteStatus,
    fetchedAt: new Date().toISOString(),
    asOf: yahooMarketTimeToIso(quote.regularMarketTime),
  };
}

interface OptionsUnits {
  /** One major currency for every price in the chain, else null. */
  currency: string | null;
  /** The distinct units Yahoo stated, quote first. */
  stated: string[];
  underlyingScale: number;
  contractScale: (contract: { currency?: unknown }) => number;
}

type StatedUnit = CurrencyUnit | "unrecognised" | null;

/** A stated unit: a known (or minor) unit, a well-formed unknown ISO code as itself, or unrecognised. */
function statedOptionsUnit(raw: unknown): StatedUnit {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const unit = raw.trim();
  return (
    normalizeCurrencyUnit(unit) ??
    (/^[A-Z]{3}$/.test(unit) ? { raw: unit, currency: unit, scale: 1 } : "unrecognised")
  );
}

function isCurrencyUnit(unit: StatedUnit): unit is CurrencyUnit {
  return unit !== null && unit !== "unrecognised";
}

/**
 * Units for the quote and each contract. A contract that states no unit is
 * priced like the quote, and a quote that states none like its contracts.
 * Minor units (GBp) scale to their major currency, so pence contracts on a
 * pound quote agree. The chain is labelled only when every unit resolves to
 * one currency; mixed or unrecognised units leave it bare.
 */
function resolveOptionsUnits(
  quoteCurrency: unknown,
  contracts: Array<{ currency?: unknown }>,
): OptionsUnits {
  const quote = statedOptionsUnit(quoteCurrency);
  const contractUnits = contracts.map((c) => statedOptionsUnit(c.currency));
  const base = quote ?? contractUnits.find((unit) => unit !== null) ?? null;
  const effective = [base, ...contractUnits.map((unit) => unit ?? base)];
  const scaleOf = (unit: StatedUnit) => (isCurrencyUnit(unit) ? unit.scale : 1);
  const majors = new Set(effective.filter(isCurrencyUnit).map((unit) => unit.currency));
  const raws = [quoteCurrency, ...contracts.map((c) => c.currency)]
    .filter((raw): raw is string => typeof raw === "string" && raw.trim() !== "")
    .map((raw) => raw.trim());
  return {
    currency: effective.every(isCurrencyUnit) && majors.size === 1 ? [...majors][0] : null,
    stated: [...new Set(raws)],
    underlyingScale: scaleOf(base),
    contractScale: (contract) => scaleOf(statedOptionsUnit(contract.currency) ?? base),
  };
}

/**
 * Fallback: fetch options data via yahoo-finance2 when the raw Yahoo path is blocked.
 */
async function fetchOptionsViaYahooFinance2(
  symbol: string,
  expiration?: number,
): Promise<YahooOptionsResponse> {
  return normalizeYahooFinance2OptionsResponse(
    await getYahooFinance2Client().options(
      symbol,
      expiration ? { date: new Date(expiration * 1000) } : undefined,
    ),
  );
}

function normalizeYahooFinance2OptionsResponse(
  data: YahooFinance2OptionsResult,
): YahooOptionsResponse {
  const options = data.options.map((option) => ({
    expirationDate: toYahooUnixSeconds(option.expirationDate),
    calls: option.calls,
    puts: option.puts,
  }));
  return {
    optionChain: {
      result: [
        {
          underlyingSymbol: data.underlyingSymbol,
          expirationDates: data.expirationDates.map(toYahooUnixSeconds),
          quote: data.quote as Record<string, any>,
          options,
        },
      ],
    },
  };
}

function optionalLastTradeDate(value: unknown): { lastTradeDate?: string } {
  const iso = yahooMarketTimeToIso(value);
  return iso ? { lastTradeDate: iso } : {};
}

function toYahooUnixSeconds(value: Date | number | string): number {
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  if (typeof value === "number") {
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value;
  }
  return Math.floor(new Date(value).getTime() / 1000);
}

function yahooMarketTimeToIso(value: unknown): string | undefined {
  let date: Date | undefined;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    date = new Date(value < 10_000_000_000 ? value * 1000 : value);
  } else if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    date = Number.isFinite(numeric)
      ? new Date(numeric < 10_000_000_000 ? numeric * 1000 : numeric)
      : new Date(value);
  }
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
