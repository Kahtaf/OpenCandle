import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { financialsTool } from "../../../src/tools/fundamentals/financials.js";
import balanceFixture from "../../fixtures/lse/financial-reports-AAPL-balance.json";
import cashflowFixture from "../../fixtures/lse/financial-reports-AAPL-cashflow.json";
import incomeFixture from "../../fixtures/lse/financial-reports-AAPL-income.json";
import vodEurFixture from "../../fixtures/lse/financial-reports-VOD-eur.json";
import { lseCsvResponse, withLseUsage } from "../../support/lse.js";

// The real LSE provider parses these report rows; only the HTTP boundary is faked.
vi.mock("../../../src/config.js", () => ({
  getConfig: () => ({ lseApiKey: "lse-test-key", alphaVantageApiKey: undefined }),
}));
vi.mock("../../../src/infra/lse-byte-budget.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/infra/lse-byte-budget.js")>()),
  isOverSoftThreshold: () => false,
  markExhausted: vi.fn(),
  recordBytes: vi.fn(),
}));

function serveReports(rows: Record<string, unknown>[]): void {
  vi.stubGlobal("fetch", vi.fn(withLseUsage(async () => lseCsvResponse(rows))));
}

/** The VOD rows with the reporting currency removed, as a provider row may arrive. */
function withoutCurrency(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    ...row,
    reported_currency: "",
    data: String(row.data).replace(/"reportedCurrency": "[A-Z]+", /, ""),
  }));
}

async function financialsText(symbol: string): Promise<string> {
  const content = (await financialsTool.execute("currency", { symbol })).content[0];
  if (content.type !== "text" || content.text === undefined) throw new Error("expected text");
  return content.text;
}

describe("get_financials currency labels from LSE report rows", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("lse", 1000, 1000);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps US statements in dollars", async () => {
    serveReports([...incomeFixture, ...balanceFixture, ...cashflowFixture]);

    const text = await financialsText("AAPL");

    expect(text).toContain(
      "2025-09-27 | Rev: $416.16B | GP: $195.20B | OpInc: $133.05B | Net: $112.01B",
    );
    expect(text).not.toMatch(/currency/i);
  });

  it("labels a euro statement in euros, never dollars", async () => {
    serveReports(vodEurFixture);

    const text = await financialsText("VOD.L");

    expect(text).toContain(
      "2025-03-31 | Rev: EUR 37.45B | GP: EUR 12.09B | OpInc: EUR 3.80B | Net: -EUR 4.17B",
    );
    expect(text).not.toContain("$");
  });

  it("prints bare figures and says so when the reporting currency is not stated", async () => {
    serveReports(withoutCurrency(vodEurFixture));

    const text = await financialsText("VOD.L");

    expect(text).toContain("2025-03-31 | Rev: 37.45B | GP: 12.09B | OpInc: 3.80B | Net: -");
    expect(text).toContain(
      "Reporting currency: not stated by the provider, so figures carry no currency label.",
    );
    expect(text).not.toContain("$");
  });
});
