import type { NewsResult, SearchResult, SearchTimeType } from "ddg-kit";
import { getConfig } from "../config.js";
import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { HttpError, httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import type { ProviderResult } from "../runtime/evidence.js";
import type { WebSearchEnvelope, WebSearchResult } from "../types/sentiment.js";
import { exaSearch } from "./exa-search.js";
import { ProviderCredentialError } from "./provider-credential-error.js";
import { extractDomain } from "./url-domain.js";
import { withFallback } from "./with-fallback.js";

export interface WebSearchOpts {
  category: "news" | "general";
  freshness: "hours" | "day" | "week" | "month";
  limit: number;
  /** Override provider: skip cascade, use this provider only. */
  provider?: "exa" | "brave" | "ddg";
  /** Restrict automatic and explicit selection to runtime-negotiated providers. */
  allowedProviders?: readonly ("exa" | "brave" | "ddg")[];
}

const BARE_TICKER = /^[A-Z]{1,5}$/;
const CASHTAG = /^\$[A-Z]{1,5}$/;

/**
 * Normalize queries for financial context.
 * Only applied when category is "news" — general queries pass through unchanged.
 */
export function normalizeFinancialQuery(query: string, category: "news" | "general"): string {
  if (category !== "news") return query;
  if (CASHTAG.test(query)) return `${query.slice(1)} stock news`;
  if (BARE_TICKER.test(query)) return `${query} stock news`;
  return query;
}

function stripHtmlTags(text: string): string {
  return text.replace(/<[^>]*>/g, "");
}

function mapFreshness(freshness: WebSearchOpts["freshness"]): SearchTimeType {
  switch (freshness) {
    case "hours":
      return "d" as SearchTimeType; // closest available
    case "day":
      return "d" as SearchTimeType;
    case "week":
      return "w" as SearchTimeType;
    case "month":
      return "m" as SearchTimeType;
  }
}

function mapGeneralResult(r: SearchResult): WebSearchResult {
  return {
    title: r.title,
    url: r.url,
    snippet: stripHtmlTags(r.description),
    source: r.hostname || extractDomain(r.url),
    published: null,
    category: "general",
  };
}

function mapNewsResult(r: NewsResult): WebSearchResult {
  return {
    title: r.title,
    url: r.url,
    snippet: r.excerpt,
    source: r.syndicate || extractDomain(r.url),
    published: r.date ? new Date(r.date * 1000).toISOString() : null,
    category: "news",
  };
}

function ddgCacheKey(query: string, opts: WebSearchOpts): string {
  return `web:ddg:${query}:${opts.category}:${opts.freshness}:${opts.limit}`;
}

export async function ddgSearch(query: string, opts: WebSearchOpts): Promise<WebSearchEnvelope> {
  const key = ddgCacheKey(query, opts);
  const cached = cache.get<WebSearchEnvelope>(key);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("ddg");
    const { SafeSearchType, search, searchNews } = await import("ddg-kit");

    let results: WebSearchResult[];

    if (opts.category === "news") {
      const response = await searchNews(
        query,
        { time: mapFreshness(opts.freshness), safeSearch: SafeSearchType.STRICT },
        undefined,
      );
      const news = (response.results || []).map(mapNewsResult);
      // DDG's narrowest filter is a day, so an hour's news is cut here.
      const cutoff = opts.freshness === "hours" ? Date.now() - 3_600_000 : 0;
      results = news
        .filter((result) => !result.published || Date.parse(result.published) >= cutoff)
        .slice(0, opts.limit);
    } else {
      const response = await search(
        query,
        { time: mapFreshness(opts.freshness), safeSearch: SafeSearchType.STRICT },
        undefined,
      );
      results = (response.results || []).slice(0, opts.limit).map(mapGeneralResult);
    }

    const envelope: WebSearchEnvelope = {
      query,
      results,
      resultCount: results.length,
      fetchedAt: new Date().toISOString(),
      provider: "ddg",
    };

    cache.set(key, envelope, TTL.WEB_SEARCH);
    return envelope;
  } catch (error) {
    const stale = cache.getStale<WebSearchEnvelope>(key, STALE_LIMIT.WEB_SEARCH);
    if (stale) return stale.value;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Brave Search
// ---------------------------------------------------------------------------

const BRAVE_BASE = "https://api.search.brave.com/res/v1";

function mapBraveFreshness(freshness: WebSearchOpts["freshness"]): string {
  switch (freshness) {
    case "hours":
      return "pd";
    case "day":
      return "pd";
    case "week":
      return "pw";
    case "month":
      return "pm";
  }
}

interface BraveResult {
  title: string;
  url: string;
  description: string;
  page_age?: string;
  /** News results only. */
  source?: string;
  meta_url?: { hostname: string };
}

function braveSourceDate(value: string | undefined): string | null {
  if (!value) return null;
  const epoch = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
}

function mapBraveResult(r: BraveResult, category: WebSearchOpts["category"]): WebSearchResult {
  return {
    title: r.title,
    url: r.url,
    snippet: r.description,
    source: r.source || r.meta_url?.hostname || extractDomain(r.url),
    published: braveSourceDate(r.page_age),
    category,
  };
}

function braveCacheKey(query: string, opts: WebSearchOpts): string {
  return `web:brave:${query}:${opts.category}:${opts.freshness}:${opts.limit}`;
}

export async function braveSearch(
  query: string,
  opts: WebSearchOpts,
  apiKey: string,
): Promise<WebSearchEnvelope> {
  const key = braveCacheKey(query, opts);
  const cached = cache.get<WebSearchEnvelope>(key);
  if (cached) return cached;

  try {
    await rateLimiter.acquire("brave_search", BRAVE_BASE);

    const endpoint = opts.category === "news" ? "news/search" : "web/search";
    const freshness = mapBraveFreshness(opts.freshness);
    const url = `${BRAVE_BASE}/${endpoint}?q=${encodeURIComponent(query)}&count=${opts.limit}&freshness=${freshness}`;

    const data = await httpGet<{ results?: BraveResult[]; web?: { results?: BraveResult[] } }>(
      url,
      {
        headers: {
          "X-Subscription-Token": apiKey,
          Accept: "application/json",
        },
      },
    );

    let results = ((opts.category === "news" ? data.results : data.web?.results) ?? [])
      .slice(0, opts.limit)
      .map((result) => mapBraveResult(result, opts.category));

    if (opts.freshness === "hours") {
      const now = Date.now();
      const cutoff = now - 3_600_000;
      results = results.filter((result) => {
        if (!result.published) return false;
        const published = Date.parse(result.published);
        return published >= cutoff && published <= now;
      });
    }

    const envelope: WebSearchEnvelope = {
      query,
      results,
      resultCount: results.length,
      fetchedAt: new Date().toISOString(),
      provider: "brave",
    };

    cache.set(key, envelope, TTL.WEB_SEARCH);
    return envelope;
  } catch (error) {
    const status = error instanceof HttpError ? error.status : undefined;
    // Brave answers an invalid token with 422, the status it also uses for bad parameters.
    const tokenInvalid =
      status === 422 &&
      error instanceof HttpError &&
      error.body.includes("SUBSCRIPTION_TOKEN_INVALID");
    if (status === 401 || status === 403 || tokenInvalid) {
      throw new ProviderCredentialError("brave", "stale", status);
    }

    const stale = cache.getStale<WebSearchEnvelope>(key, STALE_LIMIT.WEB_SEARCH);
    if (stale) return stale.value;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Cascade orchestrator
// ---------------------------------------------------------------------------

const DEFAULT_OPTS: WebSearchOpts = {
  category: "news",
  freshness: "day",
  limit: 10,
};

export async function searchWeb(
  query: string,
  opts?: Partial<WebSearchOpts>,
): Promise<ProviderResult<WebSearchEnvelope>> {
  const resolved: WebSearchOpts = { ...DEFAULT_OPTS, ...opts };
  const normalized = normalizeFinancialQuery(query, resolved.category);
  const braveApiKey = getConfig().braveApiKey;
  const allowedProviders = resolved.allowedProviders ?? ["exa", "brave", "ddg"];

  if (resolved.provider && !allowedProviders.includes(resolved.provider)) {
    return { status: "unavailable", reason: "provider not allowed", provider: resolved.provider };
  }
  if (resolved.provider === "brave" && !braveApiKey) {
    return {
      status: "unavailable",
      reason: "BRAVE_API_KEY not configured",
      provider: "brave_search",
    };
  }

  // An explicit provider runs alone. Otherwise cascade Exa → Brave → DDG,
  // bounded by the negotiated runtime policy.
  const uses = (provider: "exa" | "brave" | "ddg") =>
    resolved.provider ? resolved.provider === provider : allowedProviders.includes(provider);
  const entries: Array<{ provider: string; fn: () => Promise<WebSearchEnvelope> }> = [];
  if (uses("exa")) {
    entries.push({ provider: "exa", fn: () => exaSearch(normalized, resolved) });
  }
  if (uses("brave") && braveApiKey) {
    entries.push({
      provider: "brave_search",
      fn: () => braveSearch(normalized, resolved, braveApiKey),
    });
  }
  if (uses("ddg")) {
    entries.push({ provider: "ddg", fn: () => ddgSearch(normalized, resolved) });
  }

  return withFallback<WebSearchEnvelope>(entries, (envelope) => envelope.resultCount > 0);
}
