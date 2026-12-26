export interface RiskMetrics {
  symbol: string;
  /** What every figure here is measured on: closes with dividends reinvested, or closes alone. */
  returnBasis: "total" | "price";
  /** Change over the whole window, as a fraction. */
  periodReturn: number;
  /** `periodReturn` as a compound yearly rate. */
  annualizedReturn: number;
  annualizedVolatility: number;
  sharpeRatio: number;
  maxDrawdown: number;
  var95: number; // 95% Value at Risk (daily)
}

export interface FundHolding {
  symbol: string;
  name: string;
  weight: number;
}

export interface FundHoldings {
  symbol: string;
  name?: string;
  provider: string;
  holdings: FundHolding[];
  sectorWeights?: Record<string, number>;
}

export interface SharedFundHolding {
  symbol: string;
  name: string;
  weights: Record<string, number>;
  overlapWeight: number;
}

export interface FundOverlapPair {
  symbols: [string, string];
  overlapWeight: number;
  sharedHoldings: SharedFundHolding[];
}

export interface FundHoldingsOverlap {
  funds: FundHoldings[];
  pairs: FundOverlapPair[];
}

/** Historical lookback windows accepted by analyze_risk and analyze_correlation. */
export const RISK_LOOKBACK_PERIODS = ["6mo", "1y", "2y", "5y"] as const;
export type RiskLookbackPeriod = (typeof RISK_LOOKBACK_PERIODS)[number];
