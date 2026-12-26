import { shareClassHint } from "../providers/errors.js";
import { resolveYahooInstrument, searchYahooInstruments } from "./resolve.js";

export type MutationInstrumentResolution =
  | { status: "resolved"; instrument: Awaited<ReturnType<typeof resolveYahooInstrument>> }
  | {
      status: "needs_selection";
      query: string;
      candidates: Awaited<ReturnType<typeof searchYahooInstruments>>;
    };

export async function resolveInstrumentForMutation(
  symbol: string,
): Promise<MutationInstrumentResolution> {
  try {
    return { status: "resolved", instrument: await resolveYahooInstrument(symbol) };
  } catch (error) {
    const query = symbol.trim();
    const candidates = await searchYahooInstruments(query);
    if (candidates.length > 0) {
      return { status: "needs_selection", query, candidates };
    }
    throw error;
  }
}

const LISTED_CANDIDATES = 5;

/** What to tell a caller whose symbol was not found: the near matches, by symbol and name. */
export function needsSelectionText(
  { query, candidates }: Extract<MutationInstrumentResolution, { status: "needs_selection" }>,
  before: string,
): string {
  // Yahoo's search pads its matches with option contracts, which no list or lot can hold.
  const listings = candidates.filter(({ quoteType }) => quoteType !== "OPTION");
  const matches = (listings.length > 0 ? listings : candidates)
    .slice(0, LISTED_CANDIDATES)
    .map(({ symbol, name }) => (name ? `${symbol} (${name})` : symbol));
  return [
    `Could not verify ${query}.`,
    ...[shareClassHint(query)].flatMap((hint) => (hint ? [`${hint}.`] : [])),
    `Yahoo Finance matches: ${matches.join(", ")}.`,
    `Choose one of these before ${before}.`,
  ].join(" ");
}
