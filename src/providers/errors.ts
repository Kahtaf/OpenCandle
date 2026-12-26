export class InvalidSymbolError extends Error {
  constructor(
    public readonly symbol: string,
    public readonly provider: string,
  ) {
    super(`Invalid symbol ${symbol} for ${provider}`);
    this.name = "InvalidSymbolError";
  }
}

/** The provider answered, but rejected data for this one symbol; not a provider outage. */
export class SymbolDataError extends Error {
  constructor(
    public readonly symbol: string,
    public readonly provider: string,
    detail: string,
  ) {
    super(`${provider} data unavailable or inconsistent for ${symbol}: ${detail}`);
    this.name = "SymbolDataError";
  }
}

/** Yahoo rejects a US share class written with a dot (BRK.B), and none of its exchange suffixes is A, B or C. */
export function shareClassHint(symbol: string): string | undefined {
  const dotted = /^([A-Z]{1,5})\.([ABC])$/.exec(symbol.trim().toUpperCase());
  return dotted
    ? `Yahoo Finance writes a share class with a dash: ${dotted[1]}-${dotted[2]}`
    : undefined;
}
