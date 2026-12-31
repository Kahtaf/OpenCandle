import type { FinancialStatement } from "../../types/fundamentals.js";
import { formatLargeMoney } from "../formatting.js";

/** Above this share of revenue, interest is what the company sells. */
const LENDER_INCOME_SHARE = 0.25;
/**
 * No ordinary borrower pays this on its total debt (they pay up to about 7%). A
 * bank appears to, because its deposits earn interest but are not counted as debt.
 */
const LENDER_INTEREST_RATE = 0.1;
/** US federal rate, for a loss year or an effective rate too odd to shield interest at. */
const STATUTORY_TAX_RATE = 0.21;
const MAX_EFFECTIVE_TAX_RATE = 0.4;

export interface DcfCashFlow {
  freeCashFlow: number;
  basis: "before_interest" | "reported";
  /** Total debt less cash, and less short-term investments when `countsInvestments`. */
  netDebt: number | null;
  countsInvestments: boolean;
  /** True when interest expense was added to the reported figure. */
  addsInterest: boolean;
  /** How `freeCashFlow` was derived, for the reader. */
  note: string;
  warnings: string[];
}

/**
 * The free cash flow and net debt a DCF can use together. Subtracting net debt
 * needs a cash flow from before interest, or debt is charged twice; and cash or
 * investments may be added only once the income they earn is out of that flow.
 * Reported free cash flow is usually after both, so the after-tax amounts are
 * put back where the statement gives them.
 */
export function dcfCashFlow(statement: FinancialStatement): DcfCashFlow {
  const reported = statement.freeCashFlow ?? 0;
  const { totalDebt, cashAndEquivalents, revenue, currency } = statement;
  const cashOnlyNetDebt =
    totalDebt != null && cashAndEquivalents != null ? totalDebt - cashAndEquivalents : null;
  const asReported = (warnings: string[]): DcfCashFlow => ({
    freeCashFlow: reported,
    basis: "reported",
    netDebt: cashOnlyNetDebt,
    countsInvestments: false,
    addsInterest: false,
    note: "as reported, normally after interest",
    warnings,
  });
  // The DCF subtracts no debt here, so a flow from after interest is the right one.
  if (cashOnlyNetDebt == null || totalDebt == null || cashAndEquivalents == null)
    return asReported([]);

  const income = statement.interestIncome;
  if (
    (revenue != null && (income ?? 0) > LENDER_INCOME_SHARE * revenue) ||
    (totalDebt > 0 && (statement.interestExpense ?? 0) > LENDER_INTEREST_RATE * totalDebt)
  ) {
    return asReported([
      "This company's interest is far larger than its revenue or debt would explain, as at a bank or other lender. Borrowing and lending are its business, so a free cash flow DCF is not a suitable valuation.",
    ]);
  }

  // Some sources write a missing interest expense as zero.
  const expenseKnown =
    statement.interestPaidInFinancing ||
    (statement.interestExpense != null && (statement.interestExpense > 0 || totalDebt === 0));
  if (!expenseKnown) {
    return asReported(
      totalDebt === 0
        ? []
        : [
            "Interest expense is not reported for the latest year, so free cash flow could not be put on a before-interest basis. Subtracting net debt as well may make the value too low. Short-term investments are left out for the same reason.",
          ],
    );
  }

  const incomeOutside = statement.interestReceivedInInvesting === true;
  const investments = statement.shortTermInvestments;
  // Investments that earned nothing mean the income is missing, whatever the source wrote.
  const countsInvestments =
    investments != null && (investments <= 0 || incomeOutside || (income != null && income > 0));
  // Long-term bonds are not in net debt, so the income they earn has to stay.
  const counted = cashAndEquivalents + (countsInvestments ? Math.max(investments ?? 0, 0) : 0);
  const uncounted = Math.max(statement.longTermDebtSecurities ?? 0, 0);
  const allIncome = income ?? 0;
  const countedIncome =
    uncounted > 0
      ? (allIncome * Math.max(counted, 0)) / (Math.max(counted, 0) + uncounted)
      : allIncome;
  const tax = taxRate(statement);
  const expense = statement.interestExpense ?? 0;
  const expenseInside = statement.interestPaidInFinancing ? 0 : expense;
  const incomeInside = incomeOutside ? 0 : countedIncome;
  // Operating cash flow never held these amounts, but its taxes still reflect them.
  const taxOnOutside = tax.rate * (expense - expenseInside - (countedIncome - incomeInside));
  const money = (value: number) => formatLargeMoney(value, currency);
  const moved = [
    ...(expenseInside > 0 ? [`plus ${money(expenseInside)} interest expense`] : []),
    ...(incomeInside > 0
      ? [
          `less ${money(incomeInside)}${uncounted > 0 ? ` of ${money(allIncome)}` : ""} interest income`,
        ]
      : []),
  ];
  const notes = [
    `${money(reported)} reported`,
    ...(moved.length > 0 ? [`${moved.join(" and ")}, after tax at ${tax.text}`] : []),
    ...(taxOnOutside === 0
      ? []
      : [
          `${taxOnOutside > 0 ? "less" : "plus"} ${money(Math.abs(taxOnOutside))} for the tax effect, at ${tax.text}, of interest booked outside operating cash flow`,
        ]),
  ];
  return {
    freeCashFlow: reported + (expenseInside - incomeInside) * (1 - tax.rate) - taxOnOutside,
    basis: "before_interest",
    netDebt: cashOnlyNetDebt - (countsInvestments ? (investments ?? 0) : 0),
    countsInvestments,
    addsInterest: expenseInside > 0,
    note: notes.length > 1 ? notes.join(", ") : "as reported; there is no interest to adjust for",
    warnings: [
      ...(uncounted > 0 && allIncome > 0
        ? [
            `The split of interest income is an estimate. Net debt does not count ${money(uncounted)} of long-term debt securities, and the statements do not say what they earned, so every holding is assumed to earn the same yield.`,
          ]
        : []),
      ...(allIncome > 0 && (statement.longTermInvestments ?? 0) > 0
        ? [
            "Net debt does not count long-term investments, and the source does not say how much interest income they earn. All interest income was removed from free cash flow, so the value may be too low.",
          ]
        : []),
      ...(countsInvestments
        ? []
        : [
            "Interest income or short-term investments were not reported for the latest year, so short-term investments are not counted and any unreported interest income stays in free cash flow.",
          ]),
    ],
  };
}

function taxRate({ pretaxIncome, taxProvision }: FinancialStatement): {
  rate: number;
  text: string;
} {
  const effective =
    pretaxIncome != null && pretaxIncome > 0 && taxProvision != null
      ? taxProvision / pretaxIncome
      : Number.NaN;
  const usable = effective >= 0 && effective <= MAX_EFFECTIVE_TAX_RATE;
  const rate = usable ? effective : STATUTORY_TAX_RATE;
  return {
    rate,
    text: `${usable ? "the year's effective" : "an assumed"} ${(rate * 100).toFixed(1)}%`,
  };
}

/**
 * The statements to measure growth over: before interest when every year can be
 * put on that basis, otherwise all as reported, so a change of basis between
 * years is never read as growth.
 */
export function growthStatements(statements: readonly FinancialStatement[]): {
  beforeInterest: boolean;
  statements: FinancialStatement[];
} {
  const flows = statements.map((statement) =>
    statement.freeCashFlow == null ? null : dcfCashFlow(statement),
  );
  const [latest] = flows;
  const oneBasis =
    latest?.basis === "before_interest" &&
    flows.every(
      (flow) =>
        flow === null ||
        (flow.basis === "before_interest" && flow.countsInvestments === latest.countsInvestments),
    );
  return {
    beforeInterest: oneBasis,
    statements: statements.map((statement, index) => {
      const flow = flows[index];
      return oneBasis && flow ? { ...statement, freeCashFlow: flow.freeCashFlow } : statement;
    }),
  };
}
