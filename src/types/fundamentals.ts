export interface CompanyOverview {
  symbol: string;
  name: string;
  description: string;
  exchange: string;
  sector: string;
  industry: string;
  marketCap: number | null;
  pe: number | null;
  forwardPe: number | null;
  eps: number | null;
  dividendYield: number | null;
  beta: number | null;
  week52High: number | null;
  week52Low: number | null;
  avgVolume: number | null;
  profitMargin: number | null;
  revenueGrowth: number | null;
  /** Currency unit of the money values (Alpha Vantage `Currency`); null or absent when unstated. */
  currency?: string | null;
  /** EPS currency when the provider states it apart from `currency`; absent means EPS is in `currency`. */
  epsCurrency?: string | null;
  /** Yahoo's listing type, such as EQUITY or ETF; absent when the provider states none. */
  instrumentType?: string;
  /** Names the figures withheld as unreliable for this listing (they are null), and why. */
  withheldNote?: string;
}

export interface EarningsData {
  symbol: string;
  quarterly: Array<{
    date: string;
    /** Null when the provider does not report the figure. */
    reportedEPS: number | null;
    estimatedEPS: number | null;
    surprise: number | null;
    surprisePercent: number | null;
  }>;
}

/** A figure the provider does not report is null, never zero. */
export interface FinancialStatement {
  fiscalDate: string;
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  eps: number | null;
  totalAssets: number | null;
  totalLiabilities: number | null;
  totalEquity: number | null;
  operatingCashFlow: number | null;
  freeCashFlow: number | null;
  totalDebt?: number;
  cashAndEquivalents?: number;
  /** Not included in `cashAndEquivalents`. */
  shortTermInvestments?: number;
  /** Long-term bonds and similar, without equity stakes. */
  longTermDebtSecurities?: number;
  /** All long-term investments, from sources that do not separate bonds from equity stakes. */
  longTermInvestments?: number;
  interestExpense?: number;
  interestIncome?: number;
  pretaxIncome?: number;
  taxProvision?: number;
  /** True when the cash flow statement shows interest paid outside operating cash flow, as IFRS allows. */
  interestPaidInFinancing?: boolean;
  /** True when it shows interest received outside operating cash flow. */
  interestReceivedInInvesting?: boolean;
  sharesOutstanding?: number;
  /** ISO code the statement reports in; null when the provider does not state one. */
  currency: string | null;
}
