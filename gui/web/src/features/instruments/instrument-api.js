export async function searchInstruments(query, transport) {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) return [];
  const data = await transport.searchInstruments(trimmed);
  // The server answers a provider failure with an empty list and an error, which
  // is not the same as a search that found nothing.
  if (data.error) throw new Error(data.error);
  return data.candidates || [];
}

export async function getInstrumentQuote(symbol, transport) {
  const trimmed = String(symbol ?? "").trim();
  if (!trimmed) return null;
  return transport.getInstrumentQuote(trimmed);
}
