import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { searchFilings } from "../../../src/providers/sec-edgar.js";
import submissions from "../../fixtures/sec/aapl-submissions.json";
import tickers from "../../fixtures/sec/company-tickers.json";

const document = `<html><body>Table of Contents Item 1A. Risk Factors Item 7. Management's Discussion ${"filler ".repeat(80)} Risk Factors include regulatory uncertainty and litigation exposure.</body></html>`;

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/sec/${name}`, import.meta.url), "utf8");

describe("sec-edgar provider", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    cache.clear();
    vi.spyOn(rateLimiter, "acquire").mockResolvedValue(undefined);
    globalThis.fetch = vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("company_tickers.json")) return { ok: true, json: async () => tickers };
      if (url.includes("/submissions/")) return { ok: true, json: async () => submissions };
      return { ok: true, text: async () => document };
    });
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("selects requested company submissions, with metadata and accession-specific URLs", async () => {
    const filings = await searchFilings("aapl", ["10-K", "10-Q"]);
    expect(filings).toHaveLength(2);
    expect(filings[0]).toMatchObject({
      formType: "10-K",
      entityName: "APPLE INC",
      filedDate: "2024-10-31",
      periodOfReport: "2024-09-28",
      accessionNumber: "0000320193-24-000123",
      url: "https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/0000320193-24-000123-index.htm",
      primaryDocumentUrl:
        "https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm",
    });
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toBe(
      "https://data.sec.gov/submissions/CIK0000320193.json",
    );
  });

  it.each(["BRK.B", "brk-b"])("resolves the share-class ticker %s", async (symbol) => {
    const serve = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).endsWith("company_tickers.json")
        ? ({
            ok: true,
            // SEC spells share classes with a hyphen.
            json: async () => ({
              0: { cik_str: 1067983, ticker: "BRK-B", title: "BERKSHIRE HATHAWAY INC" },
            }),
          } as Response)
        : serve!(input),
    );

    expect((await searchFilings(symbol)).length).toBeGreaterThan(0);
    expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain("CIK0001067983.json");
  });

  it("sorts all recent records before limiting, breaks date ties by accession, and deduplicates", async () => {
    const filings = await searchFilings("AAPL", undefined, 2);
    expect(filings.map((f) => f.accessionNumber)).toEqual([
      "0000320193-24-000124",
      "0000320193-24-000123",
    ]);
    expect(filings[0].items).toEqual(["2.02", "9.01"]);
    expect((await searchFilings("AAPL")).map((f) => f.formType)).toEqual(["8-K", "10-K", "10-Q"]);
  });

  it("enriches the same selection without mutating cached metadata", async () => {
    const metadata = await searchFilings("AAPL", ["10-K"], 1);
    const enriched = await searchFilings("AAPL", ["10-K"], 1, { includeSnippets: true });
    expect(enriched[0].accessionNumber).toBe(metadata[0].accessionNumber);
    expect(enriched[0].evidenceSnippets?.[0]).toContain("regulatory uncertainty");
    expect(enriched[0].evidenceSnippets?.[0]).not.toContain("Table of Contents");
    expect(metadata[0].evidenceSnippets).toBeUndefined();
    expect((await searchFilings("AAPL", ["10-K"], 1))[0].evidenceSnippets).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(rateLimiter.acquire).toHaveBeenCalledTimes(3);
  });

  it("records document failures visibly while retaining filing metadata", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("company_tickers.json"))
        return { ok: true, json: async () => tickers } as Response;
      if (url.includes("/submissions/"))
        return { ok: true, json: async () => submissions } as Response;
      return { ok: false, status: 429, statusText: "Too Many Requests" } as Response;
    });
    const filings = await searchFilings("AAPL", ["10-K"], 1, { includeSnippets: true });
    expect(filings[0].evidenceSnippets).toEqual([]);
    expect(filings[0].evidenceWarning).toContain("HTTP 429");
    expect(vi.mocked(fetch).mock.calls[2][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not select a text-search decoy for an unknown ticker", async () => {
    expect(await searchFilings("UNKNOWN")).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("propagates selection transport failures instead of returning empty success", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    await expect(searchFilings("AAPL")).rejects.toThrow("offline");
  });

  describe("evidence from the primary document", () => {
    async function read(formType: string, html: string, items = "") {
      const serve = vi.mocked(fetch).getMockImplementation();
      vi.mocked(fetch).mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("/Archives/")) return new Response(html);
        if (!url.includes("/submissions/")) return serve!(input);
        return Response.json({
          name: "TEST CO",
          filings: {
            recent: {
              accessionNumber: ["0000320193-26-000020"],
              filingDate: ["2026-07-31"],
              reportDate: ["2026-06-27"],
              form: [formType],
              primaryDocument: ["doc.htm"],
              items: [items],
            },
          },
        });
      });
      return (await searchFilings("AAPL", [formType], 1, { includeSnippets: true }))[0];
    }

    it("quotes the risk section of a 10-Q, not its contents page", async () => {
      const { evidenceSnippets = [] } = await read(
        "10-Q",
        fixture("aapl-10q-contents-and-risks.htm"),
      );

      expect(evidenceSnippets).toHaveLength(2);
      expect(evidenceSnippets[0]).toMatch(/^Item 1A\. Risk Factors The Company's business, /);
      expect(evidenceSnippets[0]).toContain('under the heading "Risk Factors."');
      expect(evidenceSnippets[1]).toMatch(/^Item 1\. Legal Proceedings Digital Markets Act/);
      expect(evidenceSnippets.join()).not.toMatch(/&#|Controls and Procedures/);
    });

    it("gives nothing rather than a contents page that never says table of contents", async () => {
      const contents = `<p>Item 1. Legal Proceedings 40 Item 1A. Risk Factors 40 Item 2. Unregistered Sales 51</p>`;
      expect((await read("10-Q", contents)).evidenceSnippets).toEqual([]);
    });

    it("does not take a contents title that ends in a full stop for the section's text", async () => {
      const title =
        "Management's Discussion and Analysis of Financial Condition and Results of Operations.";
      const { evidenceSnippets } = await read(
        "10-Q",
        `<table><tr><td><div>Item 2.</div></td><td><div>${title}</div></td><td><div>9</div></td></tr></table><p>Item 2. ${title}</p><p>Net income rose on higher rates.</p>`,
      );
      expect(evidenceSnippets).toEqual([`Item 2. ${title} Net income rose on higher rates.`]);
    });

    it("keeps short sections that sit side by side, each on its own", async () => {
      const { evidenceSnippets } = await read(
        "10-Q",
        `<p>Item 1. Legal Proceedings.</p><p>None.</p><p>Item 1A. Risk Factors. Not applicable to smaller reporting companies.</p><p>Item 2. Unregistered Sales.</p><p>None.</p>`,
      );
      expect(evidenceSnippets).toEqual([
        "Item 1A. Risk Factors. Not applicable to smaller reporting companies.",
        "Item 1. Legal Proceedings. None.",
      ]);
    });

    it("decodes numeric and named entities once, and joins words split across inline tags", async () => {
      const { evidenceSnippets } = await read(
        "10-Q",
        `<p>Item 1A. R<span>isk Factors</span></p><p>Costs rose 5&#37; &#8212; AT&amp;T&#x2019;s &ldquo;plan&rdquo; &#151; &amp;#37; may fail to meet its targets.</p>`,
      );
      expect(evidenceSnippets).toEqual([
        `Item 1A. Risk Factors Costs rose 5% — AT&T's "plan" — &#37; may fail to meet its targets.`,
      ]);
    });

    it("points an earnings 8-K at the press release its exhibit index links", async () => {
      const filing = await read("8-K", fixture("xom-8k-results.htm"), "2.02,7.01");
      expect(filing.evidenceNote).toContain("press-release exhibit");
      expect(filing.evidenceNote).toContain(
        "https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/livef8k3q26991.htm",
      );
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it.each([
      ["no link", "<p>Exhibit 99.1 Press release</p>"],
      [
        "a link outside the filing",
        `<table><tr><td>99.1</td><td><a href="https://example.com/x.htm">Press release</a></td></tr></table>`,
      ],
    ])("sends an earnings 8-K with %s to the filing index", async (_case, html) => {
      const filing = await read("8-K", html, "2.02,9.01");
      expect(filing.evidenceNote).toContain(filing.url);
      expect(filing.evidenceNote).not.toContain("example.com");
    });

    it("adds no results note to an 8-K about something else", async () => {
      expect((await read("8-K", "<p>Director change.</p>", "5.02")).evidenceNote).toBeUndefined();
    });
  });
});
