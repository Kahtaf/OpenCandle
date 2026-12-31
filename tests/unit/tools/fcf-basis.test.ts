import { describe, expect, it } from "vitest";
import { dcfCashFlow, growthStatements } from "../../../src/tools/fundamentals/fcf-basis.js";
import type { FinancialStatement } from "../../../src/types/fundamentals.js";

const B = 1e9;

/** Verizon's fiscal 2025 as Yahoo reports it: interest is paid out of operating cash flow. */
const verizon: FinancialStatement = {
  fiscalDate: "2025-12-31",
  revenue: 138 * B,
  grossProfit: null,
  operatingIncome: null,
  netIncome: null,
  eps: null,
  totalAssets: null,
  totalLiabilities: null,
  totalEquity: null,
  operatingCashFlow: 37.14 * B,
  freeCashFlow: 20 * B,
  totalDebt: 180 * B,
  cashAndEquivalents: 19 * B,
  shortTermInvestments: 0,
  interestExpense: 6 * B,
  interestIncome: 1 * B,
  pretaxIncome: 20 * B,
  taxProvision: 4 * B,
  currency: "USD",
};
const statement = (overrides: Partial<FinancialStatement>) => ({ ...verizon, ...overrides });

describe("dcfCashFlow", () => {
  it("adds after-tax net interest back so debt is charged once", () => {
    const result = dcfCashFlow(verizon);

    // 20 + (6 - 1) x (1 - 4/20)
    expect(result.freeCashFlow).toBeCloseTo(24 * B, 0);
    expect(result.basis).toBe("before_interest");
    expect(result.netDebt).toBeCloseTo(161 * B, 0);
    expect(result.warnings).toEqual([]);
  });

  it("counts short-term investments only while taking their income out of the cash flow", () => {
    const berkshire = statement({
      revenue: 370 * B,
      totalDebt: 129 * B,
      cashAndEquivalents: 52 * B,
      shortTermInvestments: 321 * B,
      interestExpense: 5 * B,
      interestIncome: 23 * B,
    });
    expect(dcfCashFlow(berkshire).netDebt).toBeCloseTo((129 - 52 - 321) * B, 0);
    expect(dcfCashFlow(berkshire).freeCashFlow).toBeCloseTo((20 - 18 * 0.8) * B, 0);

    // Some sources write a missing figure as zero.
    for (const interestIncome of [undefined, 0]) {
      const withoutIncome = dcfCashFlow({ ...berkshire, interestIncome });
      expect(withoutIncome.netDebt).toBeCloseTo((129 - 52) * B, 0);
      expect(withoutIncome.freeCashFlow).toBeCloseTo((20 + 5 * 0.8) * B, 0);
      expect(withoutIncome.warnings.join(" ")).toMatch(/interest income .*not reported/i);
    }
  });

  it("takes cash's own income out even when short-term investments are unknown", () => {
    const result = dcfCashFlow(statement({ shortTermInvestments: undefined }));

    expect(result.freeCashFlow).toBeCloseTo((20 + 5 * 0.8) * B, 0);
    expect(result.countsInvestments).toBe(false);
  });

  it("leaves in the income of long-term securities that net debt does not count", () => {
    const apple = dcfCashFlow(
      statement({
        cashAndEquivalents: 30 * B,
        shortTermInvestments: 20 * B,
        longTermDebtSecurities: 50 * B,
        interestIncome: 4 * B,
      }),
    );
    // Half of the 100 that earns the 4 is counted, so 2 comes out.
    expect(apple.freeCashFlow).toBeCloseTo((20 + (6 - 2) * 0.8) * B, 0);
    expect(apple.netDebt).toBeCloseTo(130 * B, 0);
    expect(apple.note).toContain("$2.00B of $4.00B interest income");
    expect(apple.warnings.join(" ")).toMatch(/estimate.*same yield/i);
  });

  it("warns when a source does not say how much of its long-term investments earns interest", () => {
    const result = dcfCashFlow(statement({ longTermInvestments: 50 * B }));

    expect(result.freeCashFlow).toBeCloseTo(24 * B, 0);
    expect(result.warnings.join(" ")).toMatch(/long-term investments.*too low/i);
  });

  it("removes only the tax effect of interest booked outside operating cash flow (IFRS)", () => {
    const shell = dcfCashFlow(
      statement({
        interestPaidInFinancing: true,
        interestReceivedInInvesting: true,
        shortTermInvestments: 3 * B,
      }),
    );
    // Operating cash flow never paid the 6 or received the 1, but its taxes are
    // 20% x (6 - 1) lower because of them.
    expect(shell.freeCashFlow).toBeCloseTo((20 - 0.2 * 5) * B, 0);
    expect(shell.note).toMatch(/tax .*outside operating cash flow/);
    expect(shell.basis).toBe("before_interest");
    expect(shell.addsInterest).toBe(false);
    expect(shell.netDebt).toBeCloseTo(158 * B, 0);
  });

  it.each([
    ["missing", undefined],
    ["a zero that cannot be right beside debt", 0],
  ])("keeps the reported figure when interest expense is %s", (_case, interestExpense) => {
    const apple = dcfCashFlow(statement({ interestExpense, shortTermInvestments: 20 * B }));

    expect(apple.freeCashFlow).toBe(20 * B);
    expect(apple.basis).toBe("reported");
    expect(apple.netDebt).toBeCloseTo(161 * B, 0);
    expect(apple.warnings.join(" ")).toMatch(/interest expense .*not reported.*too low/i);
  });

  // Bank of America's fiscal 2025: Yahoo leaves out its revenue. Deposits are not in total debt.
  it("does not treat a bank's deposit interest as a cost of its debt", () => {
    const bank = dcfCashFlow(
      statement({
        revenue: null,
        totalDebt: 366 * B,
        interestExpense: 78 * B,
        interestIncome: undefined,
        shortTermInvestments: undefined,
      }),
    );

    expect(bank.freeCashFlow).toBe(20 * B);
    expect(bank.basis).toBe("reported");
    expect(bank.warnings.join(" ")).toMatch(/bank/i);
  });

  it("recognises a lender by its interest income when rates are low", () => {
    const bank = dcfCashFlow(statement({ interestExpense: 9 * B, interestIncome: 54 * B }));

    expect(bank.basis).toBe("reported");
  });

  it.each([
    ["a loss year", -12 * B, -4 * B],
    ["an extreme rate", 7.75 * B, 6.45 * B],
    ["no tax figures", undefined, undefined],
  ])("falls back to the US statutory rate for %s", (_case, pretaxIncome, taxProvision) => {
    const result = dcfCashFlow(statement({ pretaxIncome, taxProvision }));

    expect(result.freeCashFlow).toBeCloseTo((20 + 5 * 0.79) * B, 0);
    expect(result.note).toContain("21.0%");
    expect(result.note).toMatch(/assumed/);
  });

  it("keeps the reported figure when net debt is unknown, since no debt is subtracted", () => {
    const result = dcfCashFlow(statement({ totalDebt: undefined }));

    expect(result).toMatchObject({ freeCashFlow: 20 * B, basis: "reported", netDebt: null });
  });

  it("measures growth on one basis for every year", () => {
    const older = statement({ fiscalDate: "2024-12-31", interestExpense: 11 * B });
    expect(growthStatements([verizon, older])).toMatchObject({
      beforeInterest: true,
      statements: [{ freeCashFlow: 24 * B }, { freeCashFlow: 28 * B }],
    });

    const undisclosed = { ...older, interestExpense: undefined };
    expect(growthStatements([verizon, undisclosed])).toEqual({
      beforeInterest: false,
      statements: [verizon, undisclosed],
    });
  });
});
