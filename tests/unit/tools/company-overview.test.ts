import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { companyOverviewTool } from "../../../src/tools/fundamentals/company-overview.js";
import aaplOverview from "../../fixtures/alphavantage/AAPL-overview.json";
import ryOverview from "../../fixtures/alphavantage/RY.TRT-overview.json";

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

function serve(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  );
}

describe("get_company_overview currency labels", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("alphavantage", 1000, 1000);
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
    resetConfigCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  it("labels USD overview values with $", async () => {
    serve(aaplOverview);
    const output = text(await companyOverviewTool.execute("t", { symbol: "AAPL" }));

    expect(output).toContain("Market Cap: $3.78T");
    expect(output).toContain("EPS: $7.49");
    expect(output).toContain("52W: $169.21 - $288.62");
  });

  it("labels overview values in the currency Alpha Vantage reports, not dollars", async () => {
    serve(ryOverview);
    const result = await companyOverviewTool.execute("t", { symbol: "RY.TRT" });
    const output = text(result);

    expect(output).toContain("Market Cap: CAD 241.50B");
    expect(output).toContain("EPS: CAD 12.21");
    expect(output).toContain("52W: CAD 148.70 - CAD 183.36");
    expect(output).not.toContain("$");
    expect(result.details).toMatchObject({ currency: "CAD" });
  });

  it("prints N/A for an unreported market cap and 52-week range", async () => {
    serve({
      ...aaplOverview,
      MarketCapitalization: "None",
      "52WeekHigh": "None",
      "52WeekLow": "None",
    });
    const output = text(await companyOverviewTool.execute("t", { symbol: "AAPL" }));

    expect(output).toContain("Market Cap: N/A |");
    expect(output).toContain("52W: N/A");
  });

  it("prints bare numbers when the overview states no currency", async () => {
    const { Currency: _currency, ...noCurrency } = ryOverview;
    serve(noCurrency);
    const output = text(await companyOverviewTool.execute("t", { symbol: "RY.TRT" }));

    expect(output).toContain("Market Cap: 241.50B");
    expect(output).toContain("52W: 148.70 - 183.36");
    expect(output).not.toContain("$");
  });
});
