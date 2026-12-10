/**
 * The asset universe a portfolio workflow draws candidates from. Each value
 * has its own candidate, pricing and risk-review branch in the portfolio
 * workflow, so a new universe must add a branch everywhere this type is
 * switched on.
 */
export type PortfolioUniverse =
  | "stocks_only"
  | "stocks_and_etfs"
  | "stocks_and_crypto"
  | "etfs_and_crypto"
  | "crypto_only"
  | "fund_building_blocks"
  | "open";

/**
 * Classify a resolved asset scope. The scope is a free string: router and
 * extractor values come from a closed vocabulary, but saved preferences and
 * router slot updates may hold other spellings, so the checks match tokens and
 * fall back to the open universe.
 */
export function portfolioUniverse(assetScope: string): PortfolioUniverse {
  const scope = assetScope.toLowerCase();
  if (/(?:^|_)stocks?_only(?:$|_)/.test(scope)) return "stocks_only";
  if (scope.includes("stocks_and_etfs")) return "stocks_and_etfs";
  if (scope.includes("stocks_and_crypto")) return "stocks_and_crypto";
  if (scope.includes("etfs_and_crypto")) return "etfs_and_crypto";
  if (scope.includes("crypto_only")) return "crypto_only";
  if (scope.includes("etf") || scope.includes("fund") || scope.includes("building_blocks")) {
    return "fund_building_blocks";
  }
  return "open";
}

/** Whether each universe can hold bonds, as bond funds or as any asset in the open universe. */
const HOLDS_BONDS: Record<PortfolioUniverse, boolean> = {
  stocks_only: false,
  stocks_and_etfs: true,
  stocks_and_crypto: false,
  etfs_and_crypto: true,
  crypto_only: false,
  fund_building_blocks: true,
  open: true,
};

export function assetScopeHoldsBonds(assetScope: string): boolean {
  return HOLDS_BONDS[portfolioUniverse(assetScope)];
}
