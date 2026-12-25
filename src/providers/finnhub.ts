import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { HttpError, httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

const FINNHUB_BASE = "https://finnhub.io/api/v1";

export interface FinnhubArticle {
  headline: string;
  summary: string;
  source: string;
  datetime: number;
  url: string;
  related: string;
  id: number;
  category: string;
  image: string;
}

// Ticker → company name mapping for relevance filtering
const TICKER_NAMES: Record<string, string> = {
  AAPL: "apple",
  MSFT: "microsoft",
  GOOGL: "google",
  GOOG: "google",
  AMZN: "amazon",
  META: "meta",
  TSLA: "tesla",
  NVDA: "nvidia",
  TSM: "tsmc",
  BABA: "alibaba",
  NFLX: "netflix",
  AMD: "amd",
  INTC: "intel",
  CRM: "salesforce",
  ORCL: "oracle",
};

export function finnhubDateRange(freshness: "hours" | "day" | "week" | "month"): {
  from: string;
  to: string;
} {
  const now = new Date();
  const to = formatDate(now);

  switch (freshness) {
    case "hours":
      return { from: to, to };
    case "day": {
      const d = new Date(now);
      d.setDate(d.getDate() - 1);
      return { from: formatDate(d), to };
    }
    case "week": {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      return { from: formatDate(d), to };
    }
    case "month": {
      const d = new Date(now);
      d.setDate(d.getDate() - 30);
      return { from: formatDate(d), to };
    }
  }
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function cacheKey(symbol: string, from: string, to: string): string {
  return `finnhub:news:${symbol}:${from}:${to}`;
}

/**
 * Finnhub files loosely related market news under a symbol. When the company
 * name is known, articles naming neither it nor the ticker are dropped. When it
 * is not, relevance cannot be judged from the text, so every article is kept
 * and those spelling the ticker come first.
 */
export function filterByRelevance(
  articles: FinnhubArticle[],
  symbol: string,
  limit = 20,
): FinnhubArticle[] {
  const ticker = symbol.toUpperCase();
  const companyName = TICKER_NAMES[ticker];
  const namesTicker = wordPattern(ticker);
  const namesCompany = companyName ? wordPattern(companyName, "i") : undefined;
  const isNamed = (article: FinnhubArticle) =>
    [article.headline, article.summary].some(
      (text) => namesTicker.test(text) || namesCompany?.test(text),
    );

  const recentFirst = [...articles].sort((a, b) => b.datetime - a.datetime);
  const named = recentFirst.filter(isNamed);
  const others = companyName ? [] : recentFirst.filter((article) => !isNamed(article));
  return [...named, ...others].slice(0, limit);
}

function wordPattern(word: string, flags = ""): RegExp {
  const escaped = word.replace(/[^A-Za-z0-9]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, flags);
}

export async function getCompanyNews(
  symbol: string,
  from: string,
  to: string,
  apiKey: string,
): Promise<FinnhubArticle[]> {
  const key = cacheKey(symbol, from, to);
  const cached = cache.get<FinnhubArticle[]>(key);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("finnhub");

    const url = `${FINNHUB_BASE}/company-news?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}&token=${apiKey}`;
    const data = await httpGet<FinnhubArticle[]>(url);

    if (
      !Array.isArray(data) ||
      data.some(
        (article) =>
          !article ||
          typeof article.headline !== "string" ||
          typeof article.summary !== "string" ||
          typeof article.source !== "string" ||
          typeof article.url !== "string" ||
          !Number.isFinite(article.datetime) ||
          article.datetime <= 0 ||
          !Number.isFinite(article.id),
      )
    ) {
      throw new Error("Finnhub invalid company-news response schema");
    }
    const articles = data;
    const filtered = filterByRelevance(articles, symbol);

    cache.set(key, filtered, TTL.FINNHUB_NEWS);
    return filtered;
  } catch (error) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new ProviderCredentialError("finnhub", "stale", error.status);
    }

    const stale = cache.getStale<FinnhubArticle[]>(key, STALE_LIMIT.FINNHUB_NEWS);
    if (stale) return stale.value;
    throw error;
  }
}
