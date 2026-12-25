import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { HttpError, httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import {
  normalizeCurrencyUnit,
  parseReportingCurrency,
  plainUsTickerCurrency,
} from "../portfolio/currency-unit.js";
import type { CompanyOverview, EarningsData, FinancialStatement } from "../types/fundamentals.js";
import type { OHLCV, StockQuote } from "../types/market.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

const BASE_URL = "https://www.alphavantage.co/query";
const MISSING_OVERVIEW_TTL = 15 * 60_000;

/**
 * Detects authentication failures in HTTP errors and re-throws them as a
 * typed `ProviderCredentialError` so the tool layer can convert them into
 * a `[OPENCANDLE_CREDENTIAL_REQUIRED ...]` tagged content block.
 *
 * Call from every catch block in this module BEFORE any stale-cache fallback
 * so that a real 401/403 does not silently get masked by cached data.
 */
function throwIfAuthError(error: unknown): void {
  if (error instanceof ProviderCredentialError) throw error;
  if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
    throw new ProviderCredentialError("alpha_vantage", "stale", error.status);
  }
}

function buildUrl(fn: string, params: Record<string, string>, apiKey: string): string {
  const qs = new URLSearchParams({ function: fn, ...params, apikey: apiKey });
  return `${BASE_URL}?${qs}`;
}

function throwIfApiMessage(data: unknown): void {
  if (!data || typeof data !== "object") return;

  const payload = data as Record<string, unknown>;
  const message = payload.Note ?? payload.Information ?? payload["Error Message"];
  if (typeof message !== "string" || message.length === 0) return;

  const normalized = message.toLowerCase();
  if (
    /api call frequency|rate limit|requests? per (?:day|second)|calls? per (?:day|minute)|daily.*(?:limit|quota)/.test(
      normalized,
    )
  ) {
    throw new Error(`Alpha Vantage rate limited: ${message}`);
  }
  if (/premium|entitlement|subscription/.test(normalized)) {
    throw new Error("Alpha Vantage entitlement unavailable: premium access required");
  }
  if (normalized.includes("invalid api key")) {
    throw new ProviderCredentialError("alpha_vantage", "stale");
  }
  // Alpha Vantage accepts any key string; "Invalid API call" means it rejected the symbol.
  if (normalized.includes("invalid api call")) {
    throw new Error("Alpha Vantage rejected the symbol (Invalid API call)");
  }
  throw new Error(`Alpha Vantage error: ${message}`);
}

export async function getOverview(symbol: string, apiKey: string): Promise<CompanyOverview> {
  const cacheKey = `av:overview:${symbol}`;
  const missingCacheKey = `${cacheKey}:missing`;
  const cached = cache.get<CompanyOverview>(cacheKey);
  if (cached) return cached;
  if (cache.get<string>(missingCacheKey)) {
    throw new Error(`Alpha Vantage: No data found for ${symbol}`);
  }

  try {
    await rateLimiter.acquire("alphavantage", BASE_URL);

    const url = buildUrl("OVERVIEW", { symbol }, apiKey);
    const data = await httpGet<Record<string, string>>(url);
    throwIfApiMessage(data);

    if (!data.Symbol) {
      cache.set(missingCacheKey, "missing", MISSING_OVERVIEW_TTL);
      throw new Error(`Alpha Vantage: No data found for ${symbol}`);
    }

    const result: CompanyOverview = {
      symbol: data.Symbol,
      name: data.Name,
      description: data.Description,
      exchange: data.Exchange,
      sector: data.Sector,
      industry: data.Industry,
      marketCap: parseNum(data.MarketCapitalization),
      pe: parseNullableNum(data.PERatio),
      forwardPe: parseNullableNum(data.ForwardPE),
      eps: parseNullableNum(data.EPS),
      dividendYield: parseNullableNum(data.DividendYield),
      beta: parseNullableNum(data.Beta),
      week52High: parseNum(data["52WeekHigh"]),
      week52Low: parseNum(data["52WeekLow"]),
      avgVolume: 0, // Alpha Vantage OVERVIEW does not expose average volume
      profitMargin: parseNullableNum(data.ProfitMargin),
      revenueGrowth: parseNullableNum(data.QuarterlyRevenueGrowthYOY),
      // Minor units such as GBX stay as reported: the values are in that unit.
      currency: normalizeCurrencyUnit(data.Currency?.trim())?.raw ?? null,
    };

    cache.set(cacheKey, result, TTL.FUNDAMENTALS);
    return result;
  } catch (error) {
    throwIfAuthError(error);
    const stale = cache.getStale<CompanyOverview>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

export async function getEarnings(symbol: string, apiKey: string): Promise<EarningsData> {
  const cacheKey = `av:earnings:${symbol}`;
  const cached = cache.get<EarningsData>(cacheKey);
  if (cached) return cached;

  try {
    const data = await fetchEarningsPayload(symbol, apiKey);
    const reports = reportRows(data, "quarterlyEarnings");

    const quarterly = reports.slice(0, 8).map((e: any) => ({
      date: e.fiscalDateEnding,
      reportedEPS: parseNullableNum(e.reportedEPS),
      estimatedEPS: parseNullableNum(e.estimatedEPS),
      surprise: parseNullableNum(e.surprise),
      surprisePercent: parseNullableNum(e.surprisePercentage),
    }));

    const result: EarningsData = { symbol, quarterly };
    cache.set(cacheKey, result, TTL.FUNDAMENTALS);
    return result;
  } catch (error) {
    throwIfAuthError(error);
    const stale = cache.getStale<EarningsData>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

export async function getFinancials(symbol: string, apiKey: string): Promise<FinancialStatement[]> {
  // v2: statements carry epsCurrency; older cached rows would label EPS in the statement currency.
  const cacheKey = `av:financials:v2:${symbol}`;
  const cached = cache.get<FinancialStatement[]>(cacheKey);
  if (cached) return cached;

  try {
    // Fetch sequentially to respect Alpha Vantage rate limits (5 req/min free tier)
    const incomeData = await fetchStatement<{ annualReports: any[] }>(
      "INCOME_STATEMENT",
      symbol,
      apiKey,
    );
    const balanceData = await fetchStatement<{ annualReports: any[] }>(
      "BALANCE_SHEET",
      symbol,
      apiKey,
    );
    const cashFlowData = await fetchStatement<{ annualReports: any[] }>(
      "CASH_FLOW",
      symbol,
      apiKey,
    );

    const incomeReports = reportRows(incomeData, "annualReports");
    const balanceReports = reportRows(balanceData, "annualReports");
    const cashFlowReports = reportRows(cashFlowData, "annualReports");
    const earnings = await fetchEarningsPayload(symbol, apiKey);
    const annualEps = new Map(
      reportRows(earnings, "annualEarnings").map((row) => {
        const value = row.reportedEPS;
        if (typeof value !== "string" || value.trim() === "" || !Number.isFinite(Number(value))) {
          throw new Error("Alpha Vantage incomplete financial data: invalid annual EPS");
        }
        return [row.fiscalDateEnding, Number(value)] as const;
      }),
    );

    // Index balance sheet and cash flow by fiscal date for merging
    const balanceByDate = new Map(balanceReports.map((r: any) => [r.fiscalDateEnding, r]));
    const cashFlowByDate = new Map(cashFlowReports.map((r: any) => [r.fiscalDateEnding, r]));

    const statements = incomeReports.slice(0, 4).map((r: any) => {
      const eps = annualEps.get(r.fiscalDateEnding);
      if (eps === undefined) {
        throw new Error(
          `Alpha Vantage incomplete financial data: missing annual EPS for ${r.fiscalDateEnding}`,
        );
      }
      const balance = balanceByDate.get(r.fiscalDateEnding) ?? {};
      const cf = cashFlowByDate.get(r.fiscalDateEnding) ?? {};
      const opCashFlow = parseNullableNum(cf.operatingCashflow);
      const capex = parseNullableNum(cf.capitalExpenditures);

      return {
        fiscalDate: r.fiscalDateEnding,
        revenue: parseNullableNum(r.totalRevenue),
        grossProfit: parseNullableNum(r.grossProfit),
        operatingIncome: parseNullableNum(r.operatingIncome),
        netIncome: parseNullableNum(r.netIncome),
        eps,
        totalAssets: parseNullableNum(balance.totalAssets),
        totalLiabilities: parseNullableNum(balance.totalLiabilities),
        totalEquity: parseNullableNum(balance.totalShareholderEquity),
        operatingCashFlow: opCashFlow,
        freeCashFlow: opCashFlow !== null && capex !== null ? opCashFlow - capex : null,
        totalDebt: parseNullableNum(balance.shortLongTermDebtTotal) ?? undefined,
        cashAndEquivalents:
          parseNullableNum(balance.cashAndCashEquivalentsAtCarryingValue) ?? undefined,
        currency: parseReportingCurrency(r.reportedCurrency),
        // EPS comes from the EARNINGS endpoint, which states no currency.
        epsCurrency: plainUsTickerCurrency(symbol),
      };
    });

    cache.set(cacheKey, statements, TTL.FUNDAMENTALS);
    return statements;
  } catch (error) {
    throwIfAuthError(error);
    const stale = cache.getStale<FinancialStatement[]>(cacheKey, STALE_LIMIT.FUNDAMENTALS);
    if (stale) return stale.value;
    throw error;
  }
}

function reportRows(data: unknown, field: string): Record<string, string>[] {
  if (
    !data ||
    typeof data !== "object" ||
    !Array.isArray((data as Record<string, unknown>)[field])
  ) {
    throw new Error(`Alpha Vantage invalid response schema: missing ${field}`);
  }
  const rows = (data as Record<string, unknown>)[field] as unknown[];
  if (
    rows.some(
      (row) =>
        !row ||
        typeof row !== "object" ||
        typeof (row as Record<string, unknown>).fiscalDateEnding !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test((row as Record<string, string>).fiscalDateEnding),
    )
  ) {
    throw new Error(`Alpha Vantage invalid response schema: malformed ${field} row`);
  }
  return rows as Record<string, string>[];
}

async function fetchEarningsPayload(symbol: string, apiKey: string): Promise<unknown> {
  const key = `av:earnings-payload:${symbol}`;
  const cached = cache.get<unknown>(key);
  if (cached) return cached;
  const data = await fetchStatement<unknown>("EARNINGS", symbol, apiKey);
  reportRows(data, "quarterlyEarnings");
  reportRows(data, "annualEarnings");
  cache.set(key, data, TTL.FUNDAMENTALS);
  return data;
}

async function fetchStatement<T>(fn: string, symbol: string, apiKey: string): Promise<T> {
  await rateLimiter.acquire("alphavantage", BASE_URL);
  const url = buildUrl(fn, { symbol }, apiKey);
  const data = await httpGet<T>(url);
  throwIfApiMessage(data);
  return data;
}

export async function getGlobalQuote(symbol: string, apiKey: string): Promise<StockQuote> {
  const cacheKey = `av:globalquote:${symbol}`;
  const cached = cache.get<StockQuote>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("alphavantage", BASE_URL);

    const url = buildUrl("GLOBAL_QUOTE", { symbol }, apiKey);
    const data = await httpGet<{ "Global Quote": Record<string, string> }>(url);
    throwIfApiMessage(data);
    const gq = data["Global Quote"];

    if (!gq?.["05. price"]) {
      throw new Error(`Alpha Vantage: No quote data for ${symbol}`);
    }

    const price = parseFloat(gq["05. price"]) || 0;
    const result: StockQuote = {
      symbol: gq["01. symbol"] ?? symbol,
      price,
      change: parseFloat(gq["09. change"]) || 0,
      changePercent: parseFloat(gq["10. change percent"]?.replace("%", "")) || 0,
      open: parseFloat(gq["02. open"]) || 0,
      high: parseFloat(gq["03. high"]) || 0,
      low: parseFloat(gq["04. low"]) || 0,
      previousClose: parseFloat(gq["08. previous close"]) || 0,
      volume: parseInt(gq["06. volume"], 10) || 0,
      marketCap: 0, // Not available from GLOBAL_QUOTE
      pe: null, // Not available from GLOBAL_QUOTE
      week52High: 0, // Not available from GLOBAL_QUOTE
      week52Low: 0, // Not available from GLOBAL_QUOTE
      timestamp: Date.now(),
      asOf: dateOnlyValue(gq["07. latest trading day"]),
    };

    cache.set(cacheKey, result, TTL.QUOTE);
    return result;
  } catch (error) {
    throwIfAuthError(error);
    const stale = cache.getStale<StockQuote>(cacheKey, STALE_LIMIT.QUOTE);
    if (stale) return stale.value;
    throw error;
  }
}

function dateOnlyValue(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  return value;
}

export async function getDailyHistory(
  symbol: string,
  apiKey: string,
  range: string = "6mo",
): Promise<OHLCV[]> {
  const cacheKey = `av:daily:${symbol}:${range}`;
  const cached = cache.get<OHLCV[]>(cacheKey);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("alphavantage", BASE_URL);

    // compact = last 100 data points, full = full 20+ year history
    const daysNeeded = rangeToDays(range);
    const outputsize = daysNeeded > 100 ? "full" : "compact";
    const url = buildUrl("TIME_SERIES_DAILY", { symbol, outputsize }, apiKey);
    const data = await httpGet<{ "Time Series (Daily)": Record<string, Record<string, string>> }>(
      url,
    );
    throwIfApiMessage(data);

    const timeSeries = data["Time Series (Daily)"];
    if (!timeSeries) {
      throw new Error(`Alpha Vantage: No daily history for ${symbol}`);
    }

    const sorted = Object.entries(timeSeries)
      .map(([date, bar]) => ({
        date,
        open: parseFloat(bar["1. open"]) || 0,
        high: parseFloat(bar["2. high"]) || 0,
        low: parseFloat(bar["3. low"]) || 0,
        close: parseFloat(bar["4. close"]) || 0,
        volume: parseInt(bar["5. volume"], 10) || 0,
      }))
      .filter((bar) => Number.isFinite(bar.close) && bar.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (sorted.length === 0) {
      throw new Error(`Alpha Vantage: No usable daily closes for ${symbol}`);
    }

    // Count-based slicing for ytd is only an estimate (ignores holidays and
    // the starting weekday) and can leak prior-year bars; filter by date.
    const ohlcv: OHLCV[] =
      range === "ytd"
        ? sorted.filter((bar) => bar.date >= `${new Date().getFullYear()}-01-01`)
        : sorted.slice(-daysNeeded);

    cache.set(cacheKey, ohlcv, TTL.HISTORY);
    return ohlcv;
  } catch (error) {
    throwIfAuthError(error);
    const stale = cache.getStale<OHLCV[]>(cacheKey, STALE_LIMIT.HISTORY);
    if (stale) return stale.value;
    throw error;
  }
}

function rangeToDays(range: string): number {
  const map: Record<string, number> = {
    "1d": 1,
    "5d": 5,
    "1mo": 22,
    "3mo": 66,
    "6mo": 130,
    "1y": 252,
    "2y": 504,
    "5y": 1260,
    "10y": 2520,
    max: 5000,
  };
  if (range === "ytd") return tradingDaysSinceStartOfYear();
  return map[range] ?? 130;
}

function tradingDaysSinceStartOfYear(date = new Date()): number {
  const start = new Date(date.getFullYear(), 0, 1);
  const calendarDays = Math.max(1, Math.ceil((date.getTime() - start.getTime()) / 86_400_000) + 1);
  return Math.max(1, Math.ceil((calendarDays / 7) * 5));
}

function parseNum(s: string | undefined): number {
  return parseFloat(s ?? "0") || 0;
}

function parseNullableNum(s: string | undefined): number | null {
  if (!s || s === "None" || s === "-") return null;
  const n = parseFloat(s);
  return Number.isNaN(n) ? null : n;
}
