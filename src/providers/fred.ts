import { cache, STALE_LIMIT, TTL } from "../infra/cache.js";
import { HttpError, httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";
import type { FredObservation, FredSeries } from "../types/macro.js";
import { ProviderCredentialError } from "./provider-credential-error.js";

const BASE_URL = "https://api.stlouisfed.org/fred";

interface FredSeriesResponse {
  seriess: Array<{
    id: string;
    title: string;
    units: string;
    frequency: string;
    last_updated: string;
  }>;
}

interface FredObservationsResponse {
  observations: Array<{
    date: string;
    value: string;
  }>;
}

export async function getSeries(
  seriesId: string,
  apiKey: string,
  limit: number = 60,
): Promise<FredSeries> {
  const cacheKey = `fred:series:${seriesId}:${limit}`;
  const cached = cache.get<FredSeries>(cacheKey);
  if (cached) return cached;

  try {
    // Fetch series metadata and observations in parallel
    const metaUrl = `${BASE_URL}/series?series_id=${seriesId}&api_key=${apiKey}&file_type=json`;
    const obsUrl = `${BASE_URL}/series/observations?series_id=${seriesId}&api_key=${apiKey}&file_type=json&sort_order=desc&limit=${limit}`;

    const [metaData, obsData] = await Promise.all([
      rateLimiter
        .acquire("fred")
        .then(() => httpGet<FredSeriesResponse>(metaUrl, { maxRetries: 0 })),
      rateLimiter
        .acquire("fred")
        .then(() => httpGet<FredObservationsResponse>(obsUrl, { maxRetries: 0 })),
    ]);

    const meta = metaData.seriess[0];
    const observations: FredObservation[] = obsData.observations
      .filter((o) => o.value !== ".")
      .map((o) => ({
        date: o.date,
        value: parseFloat(o.value),
      }))
      .reverse(); // chronological order

    const result: FredSeries = {
      id: meta.id,
      title: meta.title,
      observations,
      units: meta.units,
      frequency: meta.frequency,
      lastUpdated: meta.last_updated,
    };

    cache.set(cacheKey, result, TTL.MACRO);
    return result;
  } catch (error) {
    // FRED answers 400 both for a bad key and for a bad series id, so only
    // 401/403 count as credential errors.
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new ProviderCredentialError("fred", "stale", error.status);
    }
    const stale = cache.getStale<FredSeries>(cacheKey, STALE_LIMIT.MACRO);
    if (stale) return stale.value;
    throw error;
  }
}
