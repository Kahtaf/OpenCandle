import { beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { getYahooCompanyOverview } from "../../../src/providers/yahoo-finance.js";

const librarySummary = vi.hoisted(() => vi.fn());
vi.mock("yahoo-finance2", () => ({
  default: vi.fn(function YahooFinance() {
    return { quoteSummary: librarySummary };
  }),
}));

// Shapes taken from live quoteSummary responses (December 2026). Market cap
// arrives in the major trading currency, the 52-week range in the quoted
// unit (pence for GBp), and EPS in whichever currency Yahoo picked.
function summary(symbol: string, priceCurrency: string | undefined, financialCurrency?: string) {
  return {
    price: {
      symbol,
      longName: `${symbol} plc`,
      exchangeName: "LSE",
      marketCap: 33_606_250_496,
      ...(priceCurrency ? { currency: priceCurrency } : {}),
    },
    summaryDetail: {
      trailingPE: 18.12,
      fiftyTwoWeekHigh: 560.2,
      fiftyTwoWeekLow: 411.7,
      averageVolume: 20_000_000,
    },
    defaultKeyStatistics: { trailingEps: 0.3 },
    financialData: financialCurrency ? { financialCurrency } : {},
  };
}

describe("getYahooCompanyOverview currency", () => {
  beforeEach(() => {
    cache.clear();
    rateLimiter.configure("yahoo", 1000, 1000);
    librarySummary.mockReset();
  });

  it("states a US listing's dollars for market cap, range and EPS", async () => {
    librarySummary.mockResolvedValue(summary("AAPL", "USD", "USD"));
    const overview = await getYahooCompanyOverview("AAPL");

    expect(overview.currency).toBe("USD");
    expect(overview.epsCurrency).toBe("USD");
    expect(overview.week52High).toBe(560.2);
  });

  it("scales a pence-quoted range to pounds and labels EPS reported in pounds", async () => {
    librarySummary.mockResolvedValue(summary("TSCO.L", "GBp", "GBP"));
    const overview = await getYahooCompanyOverview("TSCO.L");

    expect(overview.currency).toBe("GBP");
    expect(overview.marketCap).toBe(33_606_250_496);
    expect(overview.week52High).toBeCloseTo(5.602);
    expect(overview.week52Low).toBeCloseTo(4.117);
    expect(overview.epsCurrency).toBe("GBP");
    expect(overview.eps).toBe(0.3);
  });

  it("leaves EPS unlabelled when the listing reports in another currency", async () => {
    // TEVA.TA trades in agorot and reports in dollars; Yahoo's EPS there is in dollars,
    // while NPN.JO's (rand-traded, dollar-reporting) is in rand.
    librarySummary.mockResolvedValue(summary("TEVA.TA", "ILA", "USD"));
    const overview = await getYahooCompanyOverview("TEVA.TA");

    expect(overview.currency).toBe("ILS");
    expect(overview.epsCurrency).toBeNull();
  });

  it("states no currency when Yahoo gives none", async () => {
    librarySummary.mockResolvedValue(summary("XYZ", undefined, "USD"));
    const overview = await getYahooCompanyOverview("XYZ");

    expect(overview.currency).toBeNull();
    expect(overview.epsCurrency).toBeNull();
    expect(overview.week52High).toBe(560.2);
  });
});
