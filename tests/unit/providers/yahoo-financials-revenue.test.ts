import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { getYahooFinancials } from "../../../src/providers/yahoo-finance.js";
import quoteFixture from "../../fixtures/yahoo/NVDA-v7-quote.json";
import fixtures from "../../fixtures/yahoo-finance2/annual-revenue-sources.json";

// Live responses from 2026-12-26: annualTotalRevenue and every annual EPS type
// come back with only `meta`. Only the transport is mocked, so the library's
// own parsing runs. Published figures in the comments are from SEC filings.
const originalFetch = globalThis.fetch;

type Company = keyof typeof fixtures;

function serve(company: Company, summary: () => Response) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("registry.npmjs.org")) return Response.json({ version: "4.0.6" });
    if (url.includes("/finance/timeseries/")) return Response.json(fixtures[company].timeseries);
    if (url.includes("/v10/finance/quoteSummary/")) return summary();
    if (url.includes("/v7/finance/quote")) {
      return Response.json(quoteFixture);
    }
    if (url.includes("getcrumb")) return new Response("crumb");
    return new Response("", {
      headers: { "set-cookie": "A3=test; Max-Age=31557600; Domain=.yahoo.com; Path=/; Secure" },
    });
  });
}

const fixtureSummary = (company: Company) => () => Response.json(fixtures[company].quoteSummary);

const timeseriesCalls = () =>
  vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).includes("/timeseries/"));

describe("getYahooFinancials annual revenue", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("reports operating revenue that Yahoo's earnings history confirms, and no EPS", async () => {
    serve("AAPL", fixtureSummary("AAPL"));

    const statements = await getYahooFinancials("AAPL");

    // Apple's 10-Ks: 478,834M and 416,161M.
    expect(statements).toMatchObject([
      { fiscalDate: "2026-09-30", revenue: 478_834_000_000, eps: null },
      { fiscalDate: "2025-09-30", revenue: 416_161_000_000, eps: null },
    ]);
  });

  it("leaves revenue unknown when Yahoo's two figures disagree", async () => {
    serve("DE", fixtureSummary("DE"));

    const statements = await getYahooFinancials("DE");

    // Deere published 45,684M and 51,716M. Operating revenue (equal to gross
    // profit plus cost of revenue) and the earnings history are both lower.
    expect(statements).toMatchObject([
      { fiscalDate: "2025-10-31", revenue: null, grossProfit: 16_295_000_000 },
      { fiscalDate: "2024-10-31", revenue: null, grossProfit: 19_495_000_000 },
    ]);
  });

  it("leaves revenue unknown when gross profit plus cost of revenue contradicts it", async () => {
    serve("O", fixtureSummary("O"));

    const statements = await getYahooFinancials("O");

    // Realty Income published 5,749M and 5,271M; both Yahoo figures leave out
    // the same tenant reimbursements.
    expect(statements.map((statement) => statement.revenue)).toEqual([null, null]);
  });

  it("retries the confirmation on the next call instead of caching a failed lookup", async () => {
    let fail = true;
    serve("AAPL", () =>
      fail ? new Response("upstream error", { status: 500 }) : fixtureSummary("AAPL")(),
    );

    expect((await getYahooFinancials("AAPL")).map((s) => s.revenue)).toEqual([null, null]);
    fail = false;
    expect((await getYahooFinancials("AAPL"))[0]?.revenue).toBe(478_834_000_000);
    await getYahooFinancials("AAPL");
    expect(timeseriesCalls()).toHaveLength(2);
  });
});
