import { getConfig } from "../../config.js";
import { getOverview } from "../../providers/alpha-vantage.js";
import { shareClassHint } from "../../providers/errors.js";
import { optionalAlphaVantage } from "../../providers/optional-alpha-vantage.js";
import { wrapProvider } from "../../providers/wrap-provider.js";
import { getYahooCompanyOverview } from "../../providers/yahoo-finance.js";
import type { ProviderResult } from "../../runtime/evidence.js";
import type { CompanyOverview } from "../../types/fundamentals.js";

export type OverviewSource = "Alpha Vantage" | "Yahoo Finance";

/**
 * Yahoo's company data has its own circuit: it needs a session token that
 * quotes and history do not, so its failures must not turn those off for the
 * run. The name is what a data-gap notice calls it.
 */
const YAHOO_COMPANY_DATA = "Yahoo Finance company data";

export function alphaVantageOverview(symbol: string): Promise<ProviderResult<CompanyOverview>> {
  return optionalAlphaVantage(getConfig().alphaVantageApiKey, (key) => getOverview(symbol, key));
}

export async function yahooOverview(symbol: string): Promise<ProviderResult<CompanyOverview>> {
  const result = await wrapProvider(YAHOO_COMPANY_DATA, () => getYahooCompanyOverview(symbol));
  const hint = result.status === "unavailable" ? shareClassHint(symbol) : undefined;
  return hint && result.status === "unavailable"
    ? { ...result, reason: `${result.reason}. ${hint}` }
    : result;
}

/** A key that was never set is the normal state, not a failure to report. */
export function alphaVantageFailure(reason: string): string {
  return getConfig().alphaVantageApiKey ? ` (Alpha Vantage unavailable: ${reason})` : "";
}

/** "Alpha Vantage: ...; Yahoo Finance: ...", without repeating a name the reason already starts with. */
export function bothFailed(alphaVantageReason: string, yahooReason: string): string {
  const named = (source: OverviewSource, reason: string) =>
    reason.startsWith(source) ? reason : `${source}: ${reason}`;
  return `${named("Alpha Vantage", alphaVantageReason)}; ${named("Yahoo Finance", yahooReason)}`;
}

export function staleWarning(source: OverviewSource, cachedAt: string): string {
  return `⚠ Using cached fundamentals from ${cachedAt} (${source} could not be reached)`;
}

export function isFund(overview: CompanyOverview): boolean {
  return overview.instrumentType === "ETF" || overview.instrumentType === "MUTUALFUND";
}

export function isCompany(overview: CompanyOverview): boolean {
  return overview.instrumentType === undefined || overview.instrumentType === "EQUITY";
}

export function hasFundamentals(overview: CompanyOverview): boolean {
  const { pe, forwardPe, eps, profitMargin, revenueGrowth } = overview;
  return [pe, forwardPe, eps, profitMargin, revenueGrowth].some((value) => value !== null);
}
