import { normalizeCurrencyUnit } from "../portfolio/currency-unit.js";

/** The figures Yahoo derives from a price, a share count, or both. */
export type ListingFigure = "marketCap" | "pe" | "forwardPe" | "eps" | "dividendYield";

export interface YahooListing {
  /** Yahoo's exchange code, such as BUE. */
  exchange: string | undefined;
  currency: string | undefined;
  reportingCurrency: string | null;
  /** The listing's own name, such as "NVIDIA CDR (CAD HEDGED)"; the long name is the company's. */
  shortName?: string;
  /** The company's country; Yahoo's quote endpoint does not state it. */
  country?: string;
  isFund?: boolean;
  pe?: number | null;
  forwardPe?: number | null;
}

export interface WithheldFigures {
  figures: ReadonlySet<ListingFigure>;
  reason: string;
}

const PER_SHARE: readonly ListingFigure[] = [
  "marketCap",
  "pe",
  "forwardPe",
  "eps",
  "dividendYield",
];

/**
 * Exchanges whose depositary receipts Yahoo prices per receipt (a CEDEAR is a
 * fraction of a share) while it counts earnings and shares per ordinary share,
 * or keeps old earnings. NVDA.BA showed a P/E of 0.74, against 14 in New York.
 */
const RECEIPT_MARKETS = new Map([
  ["BUE", "Argentina"],
  ["NEO", "Canada"],
  ["SES", "Singapore"],
  ["SET", "Thailand"],
]);

/** The currency of an exchange's own listings; its lines in another one mix units. */
const HOME_CURRENCY = new Map([
  ["BUE", "ARS"],
  ["IOB", "GBP"],
  ["LSE", "GBP"],
  ["SGO", "CLP"],
]);

/** Where Yahoo's forward EPS is often in another currency or share unit than the price. */
const MIXED_FORWARD_EPS = new Set(["BUE", "SAO", "SGO"]);
/** The same, only for companies that report in a currency other than the trading one. */
const MIXED_CROSS_CURRENCY_FORWARD_EPS = new Set([
  ...["GER", "JNB", "TLV"],
  // Chinese B shares, priced in US or Hong Kong dollars.
  ...["SHH", "SHZ"],
  // US over-the-counter ADRs.
  ...["OID", "OQB", "OQX", "PNK"],
]);

/** A forward P/E this far from the trailing one is a price over earnings in another currency (KSPI: 7.8 and 0.01). */
const MAX_PE_RATIO = 50;

/**
 * The figures to withhold for a listing, or null when none are known to be
 * wrong. The rules come from comparing Yahoo's receipts with their home
 * listings (December 2026); nothing in a response flags a wrong figure, so they
 * go by market and also withhold some correct ones.
 */
export function withheldFigures(listing: YahooListing): WithheldFigures | null {
  const { exchange, country, reportingCurrency } = listing;
  const currency = normalizeCurrencyUnit(listing.currency?.trim())?.currency;
  if (!exchange || !currency || listing.isFund) return null;

  const crossCurrency = reportingCurrency !== currency;
  const receiptMarket = RECEIPT_MARKETS.get(exchange);
  const homeCurrency = HOME_CURRENCY.get(exchange);
  if (
    (receiptMarket && crossCurrency && country !== receiptMarket) ||
    (homeCurrency && currency !== homeCurrency) ||
    // The Frankfurt floor keeps old prices and earnings for foreign companies.
    (exchange === "FRA" && crossCurrency)
  ) {
    return {
      figures: new Set(PER_SHARE),
      reason:
        "this looks like a secondary listing or depositary receipt, where Yahoo Finance mixes figures per receipt, per ordinary share or in different currencies. Use the company's home listing for them",
    };
  }
  // Toronto's receipts have sound earnings figures, but a share count about 10% low.
  if (exchange === "TOR" && /\bCDR\b/i.test(listing.shortName ?? "")) {
    return {
      figures: new Set(["marketCap"]),
      reason:
        "this is a depositary receipt, for which Yahoo Finance miscounts the shares. Use the company's home listing for it",
    };
  }
  const { pe, forwardPe } = listing;
  const peRatio = pe && forwardPe && pe > 0 && forwardPe > 0 ? pe / forwardPe : 1;
  if (
    (crossCurrency && (peRatio > MAX_PE_RATIO || peRatio < 1 / MAX_PE_RATIO)) ||
    MIXED_FORWARD_EPS.has(exchange) ||
    (crossCurrency && MIXED_CROSS_CURRENCY_FORWARD_EPS.has(exchange))
  ) {
    return {
      figures: new Set(["forwardPe"]),
      reason:
        "Yahoo Finance often mixes currencies or share units in it on this market. A main listing elsewhere, if there is one, may have it",
    };
  }
  return null;
}

const LABELS: Record<ListingFigure, string> = {
  marketCap: "market cap",
  pe: "P/E",
  forwardPe: "forward P/E",
  eps: "EPS",
  dividendYield: "dividend yield",
};

/** "Withheld: P/E and EPS, because ..." for the figures that Yahoo did report. */
export function withheldNote(reported: readonly ListingFigure[], reason: string): string {
  const list = new Intl.ListFormat("en").format(reported.map((figure) => LABELS[figure]));
  return `Withheld: ${list}, because ${reason}.`;
}
