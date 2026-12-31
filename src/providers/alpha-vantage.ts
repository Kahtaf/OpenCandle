import { cache, TTL } from "../infra/cache.js";
import { httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import {
  normalizeCurrencyUnit,
  parseReportingCurrency,
  plainUsTickerCurrency,
} from "../portfolio/currency-unit.js";
import type { CompanyOverview, EarningsData, FinancialStatement } from "../types/fundamentals.js";
import type { OHLCV, StockQuote } from "../types/market.js";
import { cachedFetch } from "./cached-fetch.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

const BASE_URL = "https://www.alphavantage.co/query";
const MISSING_OVERVIEW_TTL = 15 * 60_000;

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
  if (cache.get<string>(missingCacheKey)) {
    throw new Error(`Alpha Vantage: No data found for ${symbol}`);
  }
  return cachedFetch<CompanyOverview>(
    cacheKey,
    "FUNDAMENTALS",
    async () => {
      const data = await fetchStatement<Record<string, string>>("OVERVIEW", symbol, apiKey);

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
        marketCap: parseNullableNum(data.MarketCapitalization),
        pe: parseNullableNum(data.PERatio),
        forwardPe: parseNullableNum(data.ForwardPE),
        eps: parseNullableNum(data.EPS),
        dividendYield: parseNullableNum(data.DividendYield),
        beta: parseNullableNum(data.Beta),
        week52High: parseNullableNum(data["52WeekHigh"]),
        week52Low: parseNullableNum(data["52WeekLow"]),
        avgVolume: null, // Alpha Vantage OVERVIEW does not expose average volume
        profitMargin: parseNullableNum(data.ProfitMargin),
        revenueGrowth: parseNullableNum(data.QuarterlyRevenueGrowthYOY),
        // Minor units such as GBX stay as reported: the values are in that unit.
        currency: normalizeCurrencyUnit(data.Currency?.trim())?.raw ?? null,
      };

      return result;
    },
    "alpha_vantage",
  );
}

export async function getEarnings(symbol: string, apiKey: string): Promise<EarningsData> {
  const cacheKey = `av:earnings:${symbol}`;
  return cachedFetch<EarningsData>(
    cacheKey,
    "FUNDAMENTALS",
    async () => {
      const data = await fetchEarningsPayload(symbol, apiKey);
      const reports = reportRows(data, "quarterlyEarnings");

      const quarterly = reports.slice(0, 8).map((e) => ({
        date: e.fiscalDateEnding,
        reportedEPS: parseNullableNum(e.reportedEPS),
        estimatedEPS: parseNullableNum(e.estimatedEPS),
        surprise: parseNullableNum(e.surprise),
        surprisePercent: parseNullableNum(e.surprisePercentage),
      }));

      const result: EarningsData = { symbol, quarterly };
      return result;
    },
    "alpha_vantage",
  );
}

export async function getFinancials(symbol: string, apiKey: string): Promise<FinancialStatement[]> {
  const cacheKey = `av:financials:${symbol}`;
  return cachedFetch<FinancialStatement[]>(
    cacheKey,
    "FUNDAMENTALS",
    async () => {
      // Fetch sequentially to respect Alpha Vantage rate limits (5 req/min free tier)
      const incomeData = await fetchStatement("INCOME_STATEMENT", symbol, apiKey);
      const balanceData = await fetchStatement("BALANCE_SHEET", symbol, apiKey);
      const cashFlowData = await fetchStatement("CASH_FLOW", symbol, apiKey);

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
      const balanceByDate = new Map(balanceReports.map((r) => [r.fiscalDateEnding, r]));
      const cashFlowByDate = new Map(cashFlowReports.map((r) => [r.fiscalDateEnding, r]));

      const statements = incomeReports.slice(0, 4).map((r) => {
        const eps = annualEps.get(r.fiscalDateEnding);
        if (eps === undefined) {
          throw new Error(
            `Alpha Vantage incomplete financial data: missing annual EPS for ${r.fiscalDateEnding}`,
          );
        }
        const balance: Record<string, string> = balanceByDate.get(r.fiscalDateEnding) ?? {};
        const cf: Record<string, string> = cashFlowByDate.get(r.fiscalDateEnding) ?? {};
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
          shortTermInvestments: parseNullableNum(balance.shortTermInvestments) ?? undefined,
          longTermInvestments: parseNullableNum(balance.longTermInvestments) ?? undefined,
          interestExpense: parseNullableNum(r.interestExpense) ?? undefined,
          interestIncome: parseNullableNum(r.interestIncome) ?? undefined,
          pretaxIncome: parseNullableNum(r.incomeBeforeTax) ?? undefined,
          taxProvision: parseNullableNum(r.incomeTaxExpense) ?? undefined,
          currency: parseReportingCurrency(r.reportedCurrency),
          // EPS comes from the EARNINGS endpoint, which states no currency.
          epsCurrency: plainUsTickerCurrency(symbol),
        };
      });

      return statements;
    },
    "alpha_vantage",
  );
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

async function fetchStatement<T = unknown>(fn: string, symbol: string, apiKey: string): Promise<T> {
  await rateLimiter.acquire("alphavantage", BASE_URL);
  const url = buildUrl(fn, { symbol }, apiKey);
  const data = await httpGet<T>(url);
  throwIfApiMessage(data);
  return data;
}

export async function getGlobalQuote(symbol: string, apiKey: string): Promise<StockQuote> {
  const cacheKey = `av:globalquote:${symbol}`;
  return cachedFetch<StockQuote>(
    cacheKey,
    "QUOTE",
    async () => {
      await rateLimiter.acquire("alphavantage", BASE_URL);

      const url = buildUrl("GLOBAL_QUOTE", { symbol }, apiKey);
      const data = await httpGet<{ "Global Quote": Record<string, string> }>(url);
      throwIfApiMessage(data);
      const gq = data["Global Quote"];

      if (!gq?.["05. price"]) {
        throw new Error(`Alpha Vantage: No quote data for ${symbol}`);
      }

      const price = parseFloat(gq["05. price"]) || 0;
      // A session nothing traded in, as on a holiday, repeats the last close in
      // every field; its zero change is not the stock's.
      if (!(parseInt(gq["06. volume"], 10) > 0) && Number(gq["09. change"]) === 0) {
        throw new Error(`Alpha Vantage: no trades yet in the current session for ${symbol}`);
      }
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

      return result;
    },
    "alpha_vantage",
  );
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
  return cachedFetch<OHLCV[]>(
    cacheKey,
    "HISTORY",
    async () => {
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

      return ohlcv;
    },
    "alpha_vantage",
  );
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

function parseNullableNum(s: string | undefined): number | null {
  if (!s || s === "None" || s === "-") return null;
  const n = parseFloat(s);
  return Number.isNaN(n) ? null : n;
}
