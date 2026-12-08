const TICKER_LINE_SPARKLINE_ENDPOINT = "https://ticker-line.com/v1/sparkline";
const TICKER_LINE_MAX_SVG_BYTES = 512 * 1024;
const TICKER_LINE_MAX_JSON_BYTES = TICKER_LINE_MAX_SVG_BYTES + 16_384;
// Every chart is requested over this window, which also bounds how far behind
// the quote beside it a stale chart may end.
const SPARKLINE_TIMEFRAME = "1d";
const SPARKLINE_WINDOW_MS = 24 * 60 * 60_000;

const INDEX_TICKERS = new Map([
  ["^GSPC", "SPX500/USD"],
  ["^NDX", "NAS100/USD"],
  ["^DJI", "US30/USD"],
]);

const COMMODITY_TICKERS = new Map([
  ["GC=F", "XAU/USD"],
  ["CL=F", "WTIUSD"],
]);

const OCC_OPTION_SYMBOL = /^[A-Z]{1,6}\d{6}[CP]\d{8}$/;

export interface TickerLineInstrument {
  ticker: string;
  market: "stock" | "crypto" | "forex" | "index" | "commodity";
}

export function resolveTickerLineInstrument(
  symbol: unknown,
  assetType: unknown,
): TickerLineInstrument | null {
  const normalizedSymbol = String(symbol ?? "")
    .trim()
    .toUpperCase();
  const normalizedAssetType = String(assetType ?? "")
    .trim()
    .toLowerCase();
  if (
    !normalizedSymbol ||
    normalizedAssetType === "option" ||
    OCC_OPTION_SYMBOL.test(normalizedSymbol)
  ) {
    return null;
  }

  const indexTicker = INDEX_TICKERS.get(normalizedSymbol);
  if (indexTicker) return { ticker: indexTicker, market: "index" };

  const commodityTicker = COMMODITY_TICKERS.get(normalizedSymbol);
  if (commodityTicker) return { ticker: commodityTicker, market: "commodity" };

  if (normalizedSymbol.endsWith("=F") || normalizedSymbol.startsWith("^")) return null;

  if (normalizedSymbol.endsWith("=X")) {
    const ticker = normalizeCurrencyPair(normalizedSymbol.slice(0, -2));
    return ticker ? { ticker, market: "forex" } : null;
  }

  const symbolCryptoPair = normalizedSymbol.match(/^([A-Z0-9]{2,10})-([A-Z0-9]{3,10})$/);
  if (symbolCryptoPair) {
    return { ticker: `${symbolCryptoPair[1]}/${symbolCryptoPair[2]}`, market: "crypto" };
  }

  if (normalizedAssetType === "crypto") {
    return { ticker: normalizeCryptoPair(normalizedSymbol), market: "crypto" };
  }
  if (normalizedAssetType === "forex" || normalizedAssetType === "fx") {
    const ticker = normalizeCurrencyPair(normalizedSymbol);
    return ticker ? { ticker, market: "forex" } : null;
  }
  if (normalizedAssetType === "commodity") {
    return { ticker: normalizeCommodity(normalizedSymbol), market: "commodity" };
  }
  if (normalizedAssetType === "index") {
    return normalizedSymbol.includes("/") ? { ticker: normalizedSymbol, market: "index" } : null;
  }
  if (["equity", "etf", "fund", "stock"].includes(normalizedAssetType)) {
    return { ticker: normalizeStockSymbol(normalizedSymbol), market: "stock" };
  }

  return null;
}

export function tickerLineProviderSparklineUrl(symbol: unknown, assetType: unknown): string | null {
  const instrument = resolveTickerLineInstrument(symbol, assetType);
  if (!instrument) return null;

  const params = new URLSearchParams({
    ticker: instrument.ticker,
    market: instrument.market,
    timeframe: SPARKLINE_TIMEFRAME,
    theme: "light",
    fill: "true",
    format: "json",
  });
  return `${TICKER_LINE_SPARKLINE_ENDPOINT}?${params.toString()}`;
}

export function tickerLineProxySparklineUrl(symbol: unknown, assetType: unknown): string | null {
  if (!resolveTickerLineInstrument(symbol, assetType)) return null;
  const params = new URLSearchParams({
    symbol: String(symbol).trim(),
    assetType: String(assetType).trim(),
  });
  return `/api/market-state/sparkline?${params.toString()}`;
}

/**
 * One chart as Ticker Line served it. `stale` means Ticker Line answered from
 * its stale cache (`x-cache: STALE`) while it refreshes in the background.
 * The local proxy forwards the same JSON body and header, so the browser reads
 * both runtimes with {@link readTickerLineSparkline}.
 */
export interface TickerLineSparkline {
  svg: string;
  dataAsOf: string;
  stale: boolean;
}

export async function readTickerLineSparkline(response: Response): Promise<TickerLineSparkline> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Ticker Line returned HTTP ${response.status}`);
  }
  const failure = tickerLineResponseFailure(response.headers);
  if (failure) {
    await response.body?.cancel();
    throw new Error(failure);
  }
  const body = await readTickerLineTextWithLimit(response, TICKER_LINE_MAX_JSON_BYTES);
  if (body.status === "too_large") throw new Error("Ticker Line response exceeded the size limit");
  const { dataAsOf, svg } = (JSON.parse(body.text) ?? {}) as { dataAsOf?: unknown; svg?: unknown };
  if (typeof dataAsOf !== "string" || !dataAsOf) {
    throw new Error("Ticker Line did not return an as-of timestamp");
  }
  if (
    typeof svg !== "string" ||
    new TextEncoder().encode(svg).byteLength > TICKER_LINE_MAX_SVG_BYTES ||
    !isTickerLineSvg(svg)
  ) {
    throw new Error("Ticker Line did not return a valid SVG");
  }
  return { svg, dataAsOf, stale: response.headers.get("x-cache")?.toUpperCase() === "STALE" };
}

/** What one tile draws: its chart in the colour of its change, or nothing usable. */
export type SparklineView =
  | { status: "ready"; svg: string; dataAsOf: string; stale: boolean }
  | { status: "unavailable" };

/**
 * The tile's own quote decides how its chart is drawn. The line takes the sign
 * of the change the tile displays, because Ticker Line colours each run against
 * its own reference price. A stale chart is shown while it ends within one
 * chart window of the quote's data time, so it covers the same session as the
 * change beside it. Otherwise, or when the quote has no data time to check
 * against, the tile has no usable chart.
 */
export function sparklineView(
  sparkline: TickerLineSparkline,
  quote: { change?: unknown; dataAsOf?: unknown },
): SparklineView {
  if (sparkline.stale) {
    const quoteMs = Date.parse(String(quote.dataAsOf ?? ""));
    const chartMs = Date.parse(sparkline.dataAsOf);
    if (!Number.isFinite(quoteMs) || !Number.isFinite(chartMs)) return { status: "unavailable" };
    if (quoteMs - chartMs > SPARKLINE_WINDOW_MS) return { status: "unavailable" };
  }
  return {
    status: "ready",
    svg: tintSparklineSvg(sparkline.svg, sparklineColour(quote.change)),
    dataAsOf: sparkline.dataAsOf,
    stale: sparkline.stale,
  };
}

// Hex forms of the UI tokens the tile's change uses (--tw-success,
// --tw-destructive, --tw-muted-foreground). An <img> SVG cannot read CSS.
function sparklineColour(change: unknown): string {
  if (typeof change !== "number" || !Number.isFinite(change)) return "#71717a";
  if (change > 0) return "#1a9948";
  if (change < 0) return "#ef4343";
  return "#71717a";
}

// Every drawn run takes the colour; the dashed reference baseline stays neutral.
function tintSparklineSvg(svg: string, colour: string): string {
  return svg.replace(/<path\b[^>]*>/g, (tag) =>
    tag.includes("stroke-dasharray")
      ? tag
      : tag.replace(/\b(fill|stroke)="(?!none")[^"]*"/g, `$1="${colour}"`),
  );
}

function tickerLineResponseFailure(headers: Headers): string | null {
  const code = headers.get("x-error-code");
  const status = headers.get("x-error-status");
  const message = headers.get("x-error-message") ?? headers.get("x-ticker-line-error");
  if (code || status || message) {
    return `Ticker Line unavailable: ${message ?? code ?? status}`;
  }
  return null;
}

function isTickerLineSvg(value: string): boolean {
  return /^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(value.trimStart());
}

async function readTickerLineTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ status: "ok"; text: string } | { status: "too_large" }> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    return { status: "too_large" };
  }
  if (!response.body) return { status: "ok", text: "" };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteLength += chunk.value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel();
        return { status: "too_large" };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return { status: "ok", text };
  } finally {
    reader.releaseLock();
  }
}

function normalizeStockSymbol(symbol: string): string {
  return symbol.replace(/^([A-Z]{1,5})-([A-Z])$/, "$1.$2");
}

function normalizeCurrencyPair(symbol: string): string | null {
  const compact = symbol.replace(/[\s/_-]/g, "");
  if (!/^[A-Z]{6}$/.test(compact)) return null;
  return `${compact.slice(0, 3)}/${compact.slice(3)}`;
}

function normalizeUsdPair(symbol: string): string {
  const compact = symbol.replace(/[\s/_-]/g, "");
  if (/^[A-Z0-9]{2,10}USD$/.test(compact)) {
    return `${compact.slice(0, -3)}/USD`;
  }
  return symbol;
}

function normalizeCryptoPair(symbol: string): string {
  const separated = symbol.match(/^([A-Z0-9]{2,10})[\s/_-]([A-Z0-9]{2,10})$/);
  if (separated) return `${separated[1]}/${separated[2]}`;
  return normalizeUsdPair(symbol);
}

function normalizeCommodity(symbol: string): string {
  if (symbol === "NATGAS") return symbol;
  return normalizeUsdPair(symbol);
}
