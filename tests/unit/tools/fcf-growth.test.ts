import { describe, expect, it } from "vitest";
import { estimateFcfGrowth } from "../../../src/tools/fundamentals/fcf-growth.js";
import type { FinancialStatement } from "../../../src/types/fundamentals.js";

/** Newest-first statements from `[fiscalDate, free cash flow in billions]` pairs. */
function statements(...rows: Array<[string, number | null, string?]>): FinancialStatement[] {
  return rows.map(
    ([fiscalDate, fcf, currency = "USD"]) =>
      ({
        fiscalDate,
        freeCashFlow: fcf === null ? null : fcf * 1e9,
        currency,
      }) as FinancialStatement,
  );
}

describe("estimateFcfGrowth", () => {
  it("compounds over the whole annual history instead of the last year alone", () => {
    // 90 → 120 is +33.3% in the last year, but (120 / 100)^(1/3) - 1 = 6.3% a year.
    const growth = estimateFcfGrowth(
      statements(["2025-09-27", 120], ["2024-09-28", 90], ["2023-09-30", 110], ["2022-09-24", 100]),
    );
    expect(growth.rate).toBeCloseTo(1.2 ** (1 / 3) - 1, 10);
    expect(growth.source).toBe("history");
    expect(growth.note).toBe(
      "compound annual rate of free cash flow over 3 years, from $100.00B (fiscal year ended 2022-09-24) to $120.00B (fiscal year ended 2025-09-27)",
    );
    expect(growth.warnings).toEqual([]);
  });

  it("does not depend on the statement order", () => {
    const rows = statements(["2025-12-31", 121], ["2024-12-31", 90], ["2023-12-31", 100]);
    expect(estimateFcfGrowth([...rows].reverse())).toEqual(estimateFcfGrowth(rows));
    expect(estimateFcfGrowth(rows).rate).toBeCloseTo(0.1, 10);
  });

  it("counts a year without a statement in the span and names it", () => {
    const growth = estimateFcfGrowth(statements(["2025-12-31", 121], ["2023-12-31", 100]));
    expect(growth.rate).toBeCloseTo(0.1, 10);
    expect(growth.warnings.join(" ")).toContain("2024");
  });

  it("names a year whose free cash flow is not reported", () => {
    const growth = estimateFcfGrowth(
      statements(["2025-12-31", 121], ["2024-12-31", null], ["2023-12-31", 100]),
    );
    expect(growth.rate).toBeCloseTo(0.1, 10);
    expect(growth.warnings.join(" ")).toContain("2024");
  });

  it("starts at the oldest year with positive cash flow and says which year it left out", () => {
    const growth = estimateFcfGrowth(
      statements(["2025-12-31", 121], ["2024-12-31", 90], ["2023-12-31", 100], ["2022-12-31", -5]),
    );
    expect(growth.rate).toBeCloseTo(0.1, 10);
    expect(growth.note).toContain("2023-12-31");
    expect(growth.warnings.join(" ")).toMatch(/2022-12-31.*zero or negative/);
  });

  it("names a loss year between the two ends", () => {
    const growth = estimateFcfGrowth(
      statements(["2025-12-31", 121], ["2024-12-31", 0], ["2023-12-31", 100]),
    );
    expect(growth.rate).toBeCloseTo(0.1, 10);
    expect(growth.warnings.join(" ")).toMatch(/2024-12-31.*zero or negative/);
  });

  it.each([
    ["one statement", statements(["2025-12-31", 100])],
    ["no earlier positive year", statements(["2025-12-31", 100], ["2024-12-31", -3])],
    ["a latest year that is negative", statements(["2025-12-31", -1], ["2024-12-31", 3])],
    ["no statements", []],
    [
      "quarterly rows only",
      statements(["2025-12-31", 30], ["2025-09-30", 28], ["2025-06-30", 25], ["2025-03-31", 20]),
    ],
    [
      "earlier years in another currency",
      statements(["2025-12-31", 100], ["2024-12-31", 9000, "JPY"]),
    ],
  ])("falls back to the stated default for %s", (_name, rows) => {
    const growth = estimateFcfGrowth(rows);
    expect(growth.rate).toBe(0.1);
    expect(growth.source).toBe("default");
    expect(growth.note).toContain("default");
    expect(growth.warnings.join(" ")).toMatch(/default 10% starting growth rate/);
  });

  it("skips quarterly rows mixed in with annual ones", () => {
    const growth = estimateFcfGrowth(
      statements(["2025-12-31", 121], ["2025-09-30", 28], ["2024-12-31", 105], ["2023-12-31", 100]),
    );
    expect(growth.rate).toBeCloseTo(0.1, 10);
    expect(growth.warnings).toEqual([]);
  });

  it.each([
    ["the 15% cap", 400, 0.15, "+100.0%", "15% cap"],
    ["the 2% floor", 64, 0.02, "-20.0%", "2% floor"],
  ])("keeps %s and states the measured rate", (_name, latest, rate, measured, limit) => {
    const growth = estimateFcfGrowth(statements(["2025-12-31", latest], ["2023-12-31", 100]));
    expect(growth.rate).toBe(rate);
    expect(growth.note).toContain(measured);
    expect(growth.note).toContain(limit);
  });

  it("warns that a shrinking company is forecast to grow, and by how much it shrank", () => {
    const growth = estimateFcfGrowth(statements(["2025-12-31", 80], ["2024-12-31", 100]));
    expect(growth.warnings).toEqual([
      "Free cash flow fell 20.0% a year over this history, but the forecast has it growing from year 1. If the decline continues, the company is worth less than this DCF shows; a negative growth_rate tests that case.",
    ]);
  });

  it("does not call slow growth a decline when the floor replaces it", () => {
    const growth = estimateFcfGrowth(statements(["2025-12-31", 101], ["2024-12-31", 100]));
    expect(growth.rate).toBe(0.02);
    expect(growth.note).toContain("2% floor");
    expect(growth.warnings).toEqual([]);
  });
});
