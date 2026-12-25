import { beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { HttpError, httpGet } from "../../../src/infra/http-client.js";
import fixture from "../../fixtures/finnhub/company-news.json";

vi.mock("../../../src/infra/http-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/infra/http-client.js")>();
  return { ...actual, httpGet: vi.fn() };
});

const mockedHttpGet = vi.mocked(httpGet);

beforeEach(() => {
  cache.clear();
  vi.clearAllMocks();
});

describe("finnhubDateRange", () => {
  it("returns today for 'hours' freshness", async () => {
    const { finnhubDateRange } = await import("../../../src/providers/finnhub.js");
    const { from, to } = finnhubDateRange("hours");
    expect(from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(from).toBe(to);
  });

  it.each([
    ["day", 1],
    ["week", 7],
    ["month", 30],
  ] as const)("returns a range ending today for '%s' freshness", async (freshness, days) => {
    const { finnhubDateRange } = await import("../../../src/providers/finnhub.js");
    const { from, to } = finnhubDateRange(freshness);
    const fromDate = new Date(from);
    const toDate = new Date(to);
    const diffDays = (toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24);
    expect(diffDays).toBe(days);
  });
});

describe("getCompanyNews", () => {
  it("returns articles on successful fetch", async () => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    mockedHttpGet.mockResolvedValueOnce(fixture);

    const articles = await getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "test-key");

    expect(mockedHttpGet).toHaveBeenCalledWith(expect.stringContaining("symbol=AAPL"));
    expect(articles).toEqual(fixture.slice(0, 3));
  });

  it("returns empty array when API returns no articles", async () => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    mockedHttpGet.mockResolvedValueOnce([]);

    const articles = await getCompanyNews("XYZ", "2026-04-10", "2026-04-11", "test-key");
    expect(articles).toEqual([]);
  });

  it.each([401, 403])("throws ProviderCredentialError with reason=stale on %i", async (status) => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    const { ProviderCredentialError } = await import(
      "../../../src/providers/provider-credential-error.js"
    );
    mockedHttpGet.mockRejectedValueOnce(new HttpError(status, "Auth Error"));

    try {
      await getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "bad-key");
      throw new Error("expected ProviderCredentialError to be thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderCredentialError);
      const credErr = err as InstanceType<typeof ProviderCredentialError>;
      expect(credErr.provider).toBe("finnhub");
      expect(credErr.reason).toBe("stale");
      expect(credErr.httpStatus).toBe(status);
    }
  });

  it("throws on 429 (rate limited)", async () => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    mockedHttpGet.mockRejectedValueOnce(new HttpError(429, "Too Many Requests"));

    await expect(getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "test-key")).rejects.toThrow();
  });

  it("returns stale cache on failure when available", async () => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    cache.set("finnhub:news:AAPL:2026-04-10:2026-04-11", fixture.slice(0, 3), -1);

    // Now API fails
    mockedHttpGet.mockRejectedValueOnce(new Error("network error"));

    const articles = await getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "test-key");
    expect(articles).toEqual(fixture.slice(0, 3));
  });

  it("returns cached result within TTL without API call", async () => {
    const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
    mockedHttpGet.mockResolvedValueOnce(fixture);

    const first = await getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "test-key");
    const second = await getCompanyNews("AAPL", "2026-04-10", "2026-04-11", "test-key");

    expect(mockedHttpGet).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });
});

describe("relevance filter", () => {
  it("keeps only articles naming the ticker or company in headline or summary, newest first", async () => {
    const { filterByRelevance } = await import("../../../src/providers/finnhub.js");
    const summaryOnly = {
      ...fixture[0],
      id: 1,
      datetime: 1,
      headline: "Supplier outlook",
      summary: "Apple is the largest customer.",
    };

    const result = filterByRelevance([summaryOnly, ...fixture].reverse(), "AAPL");

    expect(result.map((a) => a.id)).toEqual([139739692, 139738251, 139733693, 1]);
  });
});

describe("relevance for tickers without a known company name", () => {
  const article = (id: number, headline: string) => ({
    ...fixture[0],
    id,
    headline,
    summary: "",
    datetime: 1775943540 + id,
  });

  it("keeps news Finnhub filed under the symbol even when the text never spells the ticker", async () => {
    const { filterByRelevance } = await import("../../../src/providers/finnhub.js");
    const result = filterByRelevance([article(1, "Walmart beats earnings")], "WMT");
    expect(result.map((a) => a.id)).toEqual([1]);
  });

  it("puts articles that name a short ticker ahead of ones that merely contain its letter", async () => {
    const { filterByRelevance } = await import("../../../src/providers/finnhub.js");
    const unrelated = Array.from({ length: 25 }, (_, i) =>
      article(100 + i, "Microsoft profit rises after cloud"),
    );
    const result = filterByRelevance([article(1, "Ford (F) recalls trucks"), ...unrelated], "F");
    expect(result).toHaveLength(20);
    expect(result[0].id).toBe(1);
  });

  it("matches a known company name as a word", async () => {
    const { filterByRelevance } = await import("../../../src/providers/finnhub.js");
    const result = filterByRelevance(
      [article(1, "Artificial intelligence spending climbs"), article(2, "Intel's new chip")],
      "INTC",
    );
    expect(result.map((a) => a.id)).toEqual([2]);
  });
});

describe("result cap", () => {
  it("caps at 20 results", async () => {
    const { filterByRelevance } = await import("../../../src/providers/finnhub.js");
    // Create 30 relevant articles
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...fixture[0],
      id: 1000 + i,
      datetime: 1775943540 - i * 60,
      headline: `Apple earnings update ${i}`,
    }));
    const result = filterByRelevance(many, "AAPL", 20);
    expect(result.length).toBe(20);
  });
});

it("rejects malformed HTTP-200 news instead of caching empty success", async () => {
  const { getCompanyNews } = await import("../../../src/providers/finnhub.js");
  mockedHttpGet.mockResolvedValue({ unexpected: "payload" });
  await expect(getCompanyNews("AAPL", "2026-11-10", "2026-11-17", "test-key")).rejects.toThrow(
    /schema/i,
  );
});
