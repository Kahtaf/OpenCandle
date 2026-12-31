import { withCurrentAbortSignal } from "../infra/abort-context.js";
import { cache, TTL } from "../infra/cache.js";
import { httpGet } from "../infra/http-client.js";
import { rateLimiter } from "../infra/rate-limiter.js";

const COMPANY_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const SUBMISSIONS_BASE = "https://data.sec.gov/submissions";
/** SEC access policy requires a declared User-Agent. */
const SEC_HEADERS = { "User-Agent": "OpenCandle/1.0 (financial analysis agent)" };
const SEC_DOCUMENT_FETCH_TIMEOUT_MS = 10_000;

export interface SECFiling {
  formType: string;
  filedDate: string;
  periodOfReport: string;
  entityName: string;
  accessionNumber: string;
  url: string;
  primaryDocumentUrl?: string;
  items?: string[];
  evidenceSnippets?: string[];
  evidenceWarning?: string;
  /** Where the substance of the filing is when the primary document does not hold it. */
  evidenceNote?: string;
}

export interface SearchFilingsOptions {
  includeSnippets?: boolean;
}

interface CompanyTickerEntry {
  cik_str: number;
  ticker: string;
  title: string;
}

interface SubmissionsResponse {
  name: string;
  tickers?: string[];
  filings: {
    recent: {
      accessionNumber: string[];
      filingDate: string[];
      reportDate: string[];
      form: string[];
      primaryDocument: string[];
      items?: string[];
    };
  };
}

/** Selects only the company submissions recent window, not archived filing history. */
export async function searchFilings(
  ticker: string,
  formTypes: string[] = ["10-K", "10-Q", "8-K"],
  limit: number = 10,
  options: SearchFilingsOptions = {},
): Promise<SECFiling[]> {
  const cacheKey = `sec:recent:${ticker.toUpperCase()}:${formTypes.join(",")}:${limit}`;
  let selected = cache.get<SECFiling[]>(cacheKey);
  if (!selected) {
    selected = await searchFilingsFromCompanySubmissions(ticker, formTypes, limit);
    cache.set(cacheKey, selected, TTL.FUNDAMENTALS);
  }
  const filings = selected.map((filing) => ({ ...filing, items: filing.items?.slice() }));
  if (options.includeSnippets) {
    await enrichWithEvidenceSnippets(filings);
  }
  return filings;
}

async function searchFilingsFromCompanySubmissions(
  ticker: string,
  formTypes: string[],
  limit: number,
): Promise<SECFiling[]> {
  const company = await resolveCompanyTicker(ticker);
  if (!company) return [];

  const cik = String(company.cik_str).padStart(10, "0");
  await rateLimiter.acquire("sec_edgar");
  const data = await httpGet<SubmissionsResponse>(`${SUBMISSIONS_BASE}/CIK${cik}.json`, {
    maxRetries: 0,
    headers: SEC_HEADERS,
  });

  const filings: SECFiling[] = [];
  const recent = data.filings.recent;
  for (let i = 0; i < recent.form.length; i++) {
    const formType = recent.form[i] ?? "";
    if (!formTypes.includes(formType)) continue;
    const accession = recent.accessionNumber[i];
    if (!accession) continue;
    const archiveDir = buildEdgarArchiveDir(cik, accession);
    const primaryDocument = recent.primaryDocument[i];
    filings.push({
      formType,
      filedDate: recent.filingDate[i] ?? "",
      periodOfReport: recent.reportDate[i] ?? "",
      entityName: data.name || company.title,
      accessionNumber: accession,
      url: `${archiveDir}/${accession}-index.htm`,
      primaryDocumentUrl: primaryDocument ? `${archiveDir}/${primaryDocument}` : undefined,
      items: splitFilingItems(recent.items?.[i]),
    });
  }
  return filings
    .sort(
      (a, b) =>
        b.filedDate.localeCompare(a.filedDate) ||
        b.accessionNumber.localeCompare(a.accessionNumber),
    )
    .filter(
      (filing, index, all) =>
        all.findIndex((other) => other.accessionNumber === filing.accessionNumber) === index,
    )
    .slice(0, Math.max(0, Math.floor(limit)));
}

async function resolveCompanyTicker(ticker: string): Promise<CompanyTickerEntry | undefined> {
  const cacheKey = "sec:company-tickers";
  let companies = cache.get<CompanyTickerEntry[]>(cacheKey);
  if (!companies) {
    await rateLimiter.acquire("sec_edgar");
    const data = await httpGet<Record<string, CompanyTickerEntry>>(COMPANY_TICKERS_URL, {
      maxRetries: 0,
      headers: SEC_HEADERS,
    });
    companies = Object.values(data);
    cache.set(cacheKey, companies, TTL.FUNDAMENTALS);
  }
  const wanted = secTicker(ticker);
  return companies.find((company) => secTicker(company.ticker) === wanted);
}

/** SEC spells share classes with a hyphen (BRK-B); users also write BRK.B. */
function secTicker(ticker: string): string {
  return ticker.toUpperCase().replaceAll(".", "-");
}

function splitFilingItems(raw: string | undefined): string[] {
  return raw
    ? raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

function buildEdgarArchiveDir(cik: string, accession: string): string {
  const cikNum = cik.replace(/^0+/, "");
  const accessionNoDash = accession.replace(/-/g, "");
  return `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accessionNoDash}`;
}

const MAX_SNIPPETS_PER_FILING = 2;

async function enrichWithEvidenceSnippets(filings: SECFiling[]): Promise<void> {
  await Promise.all(
    filings.map(async (filing) => {
      const reportsResults = filing.items?.includes(RESULTS_ITEM) ?? false;
      if (reportsResults) filing.evidenceNote = resultsNote(filing.url);
      if (!filing.primaryDocumentUrl) return;
      try {
        const raw = await fetchText(filing.primaryDocumentUrl);
        if (reportsResults) {
          const exhibit = findPressReleaseUrl(raw, filing.primaryDocumentUrl);
          filing.evidenceNote = resultsNote(filing.url, exhibit);
        }
        filing.evidenceSnippets = extractEvidenceSnippets(raw);
      } catch (error) {
        filing.evidenceSnippets = [];
        filing.evidenceWarning = `Evidence fetch failed for primary document: ${error instanceof Error ? error.message : String(error)}`;
      }
    }),
  );
}

async function fetchText(url: string): Promise<string> {
  await rateLimiter.acquire("sec_edgar");
  const response = await fetch(url, {
    headers: SEC_HEADERS,
    signal: withCurrentAbortSignal(AbortSignal.timeout(SEC_DOCUMENT_FETCH_TIMEOUT_MS)),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  return response.text();
}

/** The 8-K item for results of operations, whose figures sit in a press-release exhibit. */
const RESULTS_ITEM = "2.02";

function resultsNote(indexUrl: string, exhibitUrl?: string): string {
  return exhibitUrl
    ? `Reports results (item ${RESULTS_ITEM}). The figures are in the press-release exhibit, which was not read: ${exhibitUrl}`
    : `Reports results (item ${RESULTS_ITEM}). The figures are normally in a press-release exhibit (EX-99), which was not read; the filing index lists the exhibits: ${indexUrl}`;
}

/** The press release as the document's own exhibit index links it, within the same filing. */
function findPressReleaseUrl(raw: string, documentUrl: string): string | undefined {
  const filingDir = documentUrl.slice(0, documentUrl.lastIndexOf("/") + 1);
  for (const [row] of raw.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    const text = filingLines(row).join(" ");
    if (!/\b99(?:\.\d+)?\b/.test(text) || !/\b(?:press|news|earnings) release\b/i.test(text)) {
      continue;
    }
    const href = row.match(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    const url = href && URL.canParse(href, documentUrl) ? new URL(href, documentUrl).href : "";
    if (url.startsWith(filingDir) && /^[\w.-]+$/.test(url.slice(filingDir.length))) return url;
  }
  return undefined;
}

/** The sections worth quoting, by the title that follows "Item N". */
const EVIDENCE_SECTIONS = [
  { keyword: "risk factor", title: "risk factors" },
  { keyword: "legal proceedings", title: "legal proceedings" },
  {
    keyword: "management's discussion",
    title:
      "management's discussion and analysis(?: of financial condition)?(?:,? and results of operations)?",
  },
];

const EVIDENCE_KEYWORDS = [
  "risk factor",
  "legal proceedings",
  "litigation",
  "regulatory",
  "regulation",
  "revenue",
  "concentration",
  "management's discussion",
  "management discussion",
  "liquidity",
  "outlook",
  "guidance",
  "material weakness",
  "going concern",
];

const SNIPPET_LEAD = 220;
const SNIPPET_LENGTH = 640;

function extractEvidenceSnippets(raw: string): string[] {
  const lines = filingLines(raw);
  const snippets: string[] = [];
  const quoted = new Set<string>();
  for (const { keyword, title } of EVIDENCE_SECTIONS) {
    if (snippets.length >= MAX_SNIPPETS_PER_FILING) return snippets;
    const section = findSection(lines, title);
    if (!section) continue;
    snippets.push(section.slice(0, SNIPPET_LENGTH).trim());
    quoted.add(keyword);
  }

  const text = lines.join(" ");
  const lower = text.toLowerCase();
  for (const keyword of EVIDENCE_KEYWORDS) {
    if (snippets.length >= MAX_SNIPPETS_PER_FILING) break;
    if (quoted.has(keyword)) continue;
    let index = lower.indexOf(keyword);
    while (index !== -1) {
      const start = Math.max(0, index - SNIPPET_LEAD);
      const snippet = text.slice(start, start + SNIPPET_LENGTH).trim();
      if (
        !isLikelyContentsPage(snippet) &&
        !snippets.some((existing) => existing.includes(snippet.slice(0, 80)))
      ) {
        snippets.push(snippet);
        break;
      }
      index = lower.indexOf(keyword, index + keyword.length);
    }
  }
  return snippets;
}

const ITEM_HEADING = /^(?:part\s+i{1,3}\b\W*)?item\s*\d+[a-c]?\b/i;

/**
 * The first section with this title that has text of its own. The contents page
 * carries the same headings, followed only by page numbers and further titles.
 */
function findSection(lines: string[], title: string): string | undefined {
  const heading = new RegExp(
    `^(?:part\\s+i{1,3}\\b\\W*)?item\\s*\\d+[a-c]?[\\s.:\u2013\u2014-]*${title}\\b[\\s.:\u2013\u2014-]*`,
    "i",
  );
  for (let i = 0; i < lines.length; i++) {
    if (!ITEM_HEADING.test(lines[i])) continue;
    // The number, the title and its last words may each be on a line of their own.
    const opening = lines.slice(i, i + 4).join(" ");
    const match = opening.match(heading);
    if (!match) continue;
    let end = i + 1;
    while (end < lines.length && !ITEM_HEADING.test(lines[end])) end++;
    let headingLeft = match[0].length;
    const ownText = lines.slice(i, end).map((line) => {
      const rest = line.slice(headingLeft);
      headingLeft = Math.max(0, headingLeft - line.length - 1);
      return rest;
    });
    if (ownText.some(isProse)) return lines.slice(i, end).join(" ");
  }
  return undefined;
}

function isProse(line: string): boolean {
  if (/^(?:none|not applicable|n\/a)\b/i.test(line)) return true;
  return /[.:;]["\u201d)]*$/.test(line) && (line.match(/[a-z]{2,}/gi)?.length ?? 0) >= 4;
}

const BLOCK_TAGS =
  /<\/?(?:p|div|tr|table|tbody|thead|h[1-6]|ul|ol|li|hr|br|body|html|title)\b[^>]*>/gi;

/** The document's text, one line per block element, with typographic quotes made plain. */
function filingLines(raw: string): string[] {
  const text = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|ix:header)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/\s+/g, " ")
    .replace(BLOCK_TAGS, "\n")
    .replace(/<\/?t[dh]\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u00ad\u200b]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
  sect: "\u00a7",
  reg: "\u00ae",
  copy: "\u00a9",
  trade: "\u2122",
  cent: "\u00a2",
  pound: "\u00a3",
  euro: "\u20ac",
  yen: "\u00a5",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi,
    (entity, decimal?: string, hex?: string, name?: string) => {
      if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
      const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
      // HTML reads 128 to 159 as Windows-1252, as older filings use them.
      if (code >= 128 && code <= 159) {
        return new TextDecoder("windows-1252").decode(Uint8Array.of(code));
      }
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : entity;
    },
  );
}

function isLikelyContentsPage(snippet: string): boolean {
  const headings = snippet.match(/\bitem\s*\d+[a-c]?\b/gi)?.length ?? 0;
  return headings >= 3 || (headings >= 2 && /table of contents/i.test(snippet));
}
