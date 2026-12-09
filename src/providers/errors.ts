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
