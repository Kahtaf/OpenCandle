export type WorkflowType =
  | "single_asset_analysis"
  | "portfolio_builder"
  | "options_screener"
  | "compare_assets"
  | "watchlist_or_tracking"
  | "general_finance_qa"
  | "unclassified";

export interface ExtractedEntities {
  symbols: string[];
  budget?: number;
  maxPremium?: number;
  timeHorizon?: string;
  /** Router only: whether the user gives the horizon for this request or for later ones too. */
  timeHorizonAppliesTo?: PreferenceAppliesTo;
  assetScope?: string;
  /** Router only: whether the user gives the asset scope for this request or for later ones too. */
  assetScopeAppliesTo?: PreferenceAppliesTo;
  positionCount?: number;
  maxSinglePositionPct?: number;
  stockBondSplit?: StockBondSplit;
  riskProfile?: string;
  direction?: "bullish" | "bearish";
  dteHint?: string;
  optionStrategy?: "covered_call" | "protective_put";
  heldSymbol?: string;
  catalystSymbols?: string[];
  costBasis?: number;
  shareQuantity?: number;
  compareMetrics?: string[];
}

/**
 * Which requests a stated scope or horizon is for: only the one asked for in
 * this turn, or later requests too (a standing preference worth saving).
 */
export type PreferenceAppliesTo = "this_request" | "future_requests";

/** A requested stock/bond split in whole percent of the portfolio; the two sum to 100. */
export interface StockBondSplit {
  stocks: number;
  bonds: number;
}

export interface ClassificationResult {
  workflow: WorkflowType;
  confidence: number;
  tier: "rule" | "llm";
  entities: ExtractedEntities;
}

export interface PortfolioSlots {
  budget: number;
  riskProfile: string;
  timeHorizon: string;
  assetScope: string;
  positionCount: number;
  maxSinglePositionPct: number;
  stockBondSplit?: StockBondSplit;
  excludeSectors?: string[];
  incomeVsGrowth?: string;
  accountType?: string;
}

export interface OptionsScreenerSlots {
  symbol: string;
  direction: "bullish" | "bearish";
  dteTarget: string;
  objective: string;
  moneynessPreference: string;
  liquidityMinimum: string;
  budget?: number;
  maxPremium?: number;
  optionStrategy?: "covered_call" | "protective_put";
  costBasis?: number;
  shareQuantity?: number;
  catalystSymbols?: string[];
  ivPreference?: string;
}

export interface CompareAssetsSlots {
  symbols: string[];
  timeHorizon?: string;
  metrics?: string[];
  budget?: number;
  assetScope?: string;
}

export type SlotSource = "user" | "preference" | "default" | "prior_context" | "memory";

export interface SlotResolution<T> {
  resolved: T;
  sources: { [K in keyof T]?: SlotSource };
  defaultsUsed: string[];
  missingRequired: string[];
}
