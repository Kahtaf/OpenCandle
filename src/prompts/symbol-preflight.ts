import { type InstrumentCandidate, searchYahooInstruments } from "../market-state/resolve.js";

export interface SymbolValidation {
  valid: boolean;
  /** The provider's spelling, when it differs from the one asked for (BRK-B for BRK.B). */
  listedAs?: string;
  reason?: string;
  checkedAt: number;
}

export type SymbolValidationCache = Map<string, SymbolValidation>;

export interface SymbolPreflightDrop {
  symbol: string;
  reason: string;
}

export interface SymbolPreflightResult {
  valid: string[];
  dropped: SymbolPreflightDrop[];
}

export async function preflightSymbols(
  symbols: string[],
  options: {
    cache?: SymbolValidationCache;
    search?: (query: string) => Promise<InstrumentCandidate[]>;
  } = {},
): Promise<SymbolPreflightResult> {
  const cache = options.cache;
  const search = options.search ?? searchYahooInstruments;
  const valid: string[] = [];
  const dropped: SymbolPreflightDrop[] = [];

  for (const rawSymbol of symbols) {
    const symbol = rawSymbol.trim().toUpperCase();
    if (!symbol) continue;

    const cached = cache?.get(symbol);
    const validation = cached ?? (await validateSymbol(symbol, search));
    if (!cached) cache?.set(symbol, validation);

    if (validation.valid) {
      const listed = validation.listedAs ?? symbol;
      if (!valid.includes(listed)) valid.push(listed);
    } else {
      dropped.push({
        symbol,
        reason: validation.reason ?? "no matching ticker found via resolver search",
      });
    }
  }

  return { valid, dropped };
}

export function formatPreflightDropAnnotation(dropped: SymbolPreflightDrop[]): string {
  const count = dropped.length;
  const symbols = dropped.map((drop) => `${drop.symbol} (${drop.reason})`).join(", ");
  return `[Pre-flight: dropped ${count} unknown symbol${count === 1 ? "" : "s"} - ${symbols}]`;
}

async function validateSymbol(
  symbol: string,
  search: (query: string) => Promise<InstrumentCandidate[]>,
): Promise<SymbolValidation> {
  const isListed = async (name: string) =>
    (await search(name)).some((candidate) => candidate.symbol.toUpperCase() === name);
  try {
    if (await isListed(symbol)) return { valid: true, checkedAt: Date.now() };
    // Yahoo lists share classes with a dash and does not find the dotted form.
    const dashed = symbol.replace(/^([A-Z]{1,5})[./]([A-Z])$/, "$1-$2");
    if (dashed !== symbol && (await isListed(dashed))) {
      return { valid: true, listedAs: dashed, checkedAt: Date.now() };
    }
    return {
      valid: false,
      reason: "no matching ticker found via resolver search",
      checkedAt: Date.now(),
    };
  } catch (error) {
    return {
      valid: true,
      reason:
        error instanceof Error
          ? `resolver search unavailable: ${error.message}`
          : "resolver search unavailable",
      checkedAt: Date.now(),
    };
  }
}
