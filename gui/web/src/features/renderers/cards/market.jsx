import { Suspense } from "react";
import { plainUsTickerCurrency } from "../../../lib/financial-format.js";
import { cn } from "../../../lib/utils.js";
import {
  Caveats,
  DeltaChip,
  MarketChart,
  MoneyTile,
  PlainOutput,
  RangeBar,
  ToolCard,
} from "./_shared.jsx";
import {
  barTime,
  currencyPrefix,
  extractDetails,
  formatCalendarDate,
  formatDateShort,
  formatDateTime,
  formatLargeNumber,
  formatPrice,
  isDateOnly,
} from "./card-format.js";

export function StockQuoteCard({ message }) {
  const d = extractDetails(message);
  const observedAt = d?.freshness?.providerDataDate ?? d?.freshness?.providerDataAt ?? d?.asOf;
  const retrievedAt = d?.freshness?.fetchedAt ?? d?.timestamp;
  const unit = currencyPrefix(d?.currency);
  if (!d || !Number.isFinite(d.price)) {
    return (
      <ToolCard>
        <PlainOutput text="Quote unavailable." />
      </ToolCard>
    );
  }
  return (
    <ToolCard>
      <div>
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="font-mono text-[13px] tracking-tight text-muted-foreground">
            {d.symbol}
          </span>
          <span className="text-[2rem] font-semibold leading-none tabular-nums tracking-tight text-foreground">
            {formatPrice(d.price, unit, d.symbol)}
          </span>
          <DeltaChip
            value={d.change}
            percent={d.changePercent}
            price={d.price}
            symbol={d.symbol}
            prefix={unit}
            size="lg"
          />
        </div>
        <div className="mt-1.5 text-xs text-muted-foreground">
          Prev close{" "}
          <span className="tabular-nums">{formatPrice(d.previousClose, unit, d.symbol)}</span>
        </div>
      </div>
      <PriceTiles
        tiles={[
          { label: "Open", value: formatPrice(d.open, unit, d.symbol) },
          { label: "High", value: formatPrice(d.high, unit, d.symbol) },
          { label: "Low", value: formatPrice(d.low, unit, d.symbol) },
          { label: "Volume", value: formatLargeNumber(d.volume) },
        ]}
      />
      <RangeBar
        low={d.week52Low}
        high={d.week52High}
        current={d.price}
        label="52-week range"
        symbol={d.symbol}
        prefix={unit}
      />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <MoneyTile
          label="Market cap"
          value={d.marketCap > 0 ? `${unit}${formatLargeNumber(d.marketCap)}` : "—"}
        />
        <MoneyTile label="P/E" value={Number.isFinite(d.pe) && d.pe ? d.pe.toFixed(2) : "—"} />
        <MoneyTile label="As of" value={<DateTime value={observedAt} />} />
      </div>
      {retrievedAt ? (
        <div className="text-xs text-muted-foreground">
          Retrieved <DateTime value={retrievedAt} />
        </div>
      ) : null}
    </ToolCard>
  );
}

export function CryptoPriceCard({ message }) {
  const d = extractDetails(message);
  if (!d || !Number.isFinite(d.price)) {
    return (
      <ToolCard>
        <PlainOutput text="Crypto price unavailable." />
      </ToolCard>
    );
  }
  return (
    <ToolCard>
      <div>
        <div className="flex flex-wrap items-baseline gap-3">
          <span className="font-mono text-[13px] tracking-tight text-muted-foreground">
            {d.symbol}
          </span>
          <span className="text-[2rem] font-semibold leading-none tabular-nums tracking-tight text-foreground">
            {formatPrice(d.price)}
          </span>
          <DeltaChip value={d.change24h} percent={d.changePercent24h} price={d.price} size="lg" />
        </div>
        <div className="mt-1.5 text-xs text-muted-foreground">{d.name} · 24h change</div>
      </div>
      <PriceTiles
        tiles={[
          { label: "High 24h", value: formatPrice(d.high24h) },
          { label: "Low 24h", value: formatPrice(d.low24h) },
          { label: "Volume 24h", value: d.volume24h ? `$${formatLargeNumber(d.volume24h)}` : "—" },
          { label: "Market cap", value: d.marketCap ? `$${formatLargeNumber(d.marketCap)}` : "—" },
        ]}
      />
      <div className="grid grid-cols-2 gap-2">
        <MoneyTile label="All-time high" value={formatPrice(d.ath)} />
        <MoneyTile label="ATH date" value={d.athDate ? formatDateShort(d.athDate) : "—"} />
      </div>
      {d.circulatingSupply ? (
        <div className="grid grid-cols-2 gap-2">
          <MoneyTile label="Circulating supply" value={formatLargeNumber(d.circulatingSupply)} />
          <MoneyTile
            label="Total supply"
            value={d.totalSupply ? formatLargeNumber(d.totalSupply) : "—"}
          />
        </div>
      ) : null}
    </ToolCard>
  );
}

/**
 * The history's currency: the one its details state, USD for CoinGecko crypto,
 * else $ only for a plain US ticker named in the tool's summary line.
 */
function historyCurrency(message, raw, text) {
  if (raw && !Array.isArray(raw) && "currency" in raw) return raw.currency ?? null;
  if (message?.toolName === "get_crypto_history") return "USD";
  const symbol = raw?.symbol ?? String(text ?? "").match(/^(\S+) — \d+ bars/)?.[1];
  return plainUsTickerCurrency(symbol);
}

export function HistoryCard({ message, text }) {
  const raw = extractDetails(message);
  const bars = Array.isArray(raw) ? raw : Array.isArray(raw?.bars) ? raw.bars : [];
  if (bars.length === 0) {
    return (
      <ToolCard>
        <PlainOutput text="No price history returned." />
      </ToolCard>
    );
  }
  const first = bars[0];
  const last = bars[bars.length - 1];
  const high = Math.max(...bars.map((b) => b.high ?? b.close));
  const low = Math.min(...bars.map((b) => b.low ?? b.close));
  const change = last.close - first.close;
  const changePct = first.close ? (change / first.close) * 100 : 0;
  const volumes = bars.map((b) => b.volume).filter(Number.isFinite);
  const avgVolume = volumes.length ? volumes.reduce((a, b) => a + b, 0) / volumes.length : 0;
  const volumeAvailable = raw?.volumeAvailable !== false;
  const symbol = message?.details?.args?.symbol ?? raw?.symbol ?? "Price";
  const unit = currencyPrefix(historyCurrency(message, raw, text));
  const chartBars = bars.map(({ volume, ...bar }) => ({
    ...bar,
    ...(volumeAvailable ? { volume } : {}),
    time: barTime(bar),
  }));
  return (
    <ToolCard>
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">
          {formatPrice(last.close, unit, symbol)}
        </span>
        <DeltaChip
          value={change}
          percent={changePct}
          price={last.close}
          symbol={symbol}
          prefix={unit}
        />
        <span className="text-xs text-muted-foreground">over {bars.length} bars</span>
      </div>
      <div className="text-xs tabular-nums text-muted-foreground">
        <time dateTime={epochSecondsToIso(chartBars[0].time)}>{first.date}</time>
        {" → "}
        <time dateTime={epochSecondsToIso(chartBars.at(-1).time)}>{last.date}</time>
      </div>
      <div className="h-[180px] overflow-hidden sm:h-[220px]">
        <Suspense fallback={null}>
          <MarketChart
            className="h-full w-full"
            height="100%"
            mode="area"
            series={[{ symbol, bars: chartBars }]}
          />
        </Suspense>
      </div>
      <PriceTiles
        tiles={[
          { label: "Period high", value: formatPrice(high, unit, symbol) },
          { label: "Period low", value: formatPrice(low, unit, symbol) },
          { label: "First close", value: formatPrice(first.close, unit, symbol) },
          {
            label: "Avg volume",
            value: volumeAvailable ? formatLargeNumber(avgVolume) : "Unavailable",
          },
        ]}
      />
      <Caveats items={raw?.caveats} />
    </ToolCard>
  );
}

// The longest figure a four-column tile shows whole in the tool drawer.
const NARROW_TILE_CHARS = 10;

function PriceTiles({ tiles }) {
  const fits = tiles.every(({ value }) => value.length <= NARROW_TILE_CHARS);
  return (
    <div className={cn("grid grid-cols-2 gap-2", fits && "sm:grid-cols-4")}>
      {tiles.map((tile) => (
        <MoneyTile key={tile.label} {...tile} />
      ))}
    </div>
  );
}

function DateTime({ value }) {
  if (isDateOnly(value)) return <time dateTime={value}>{formatCalendarDate(value)}</time>;
  const date = value == null ? null : new Date(value);
  if (!date || Number.isNaN(date.getTime())) return "—";
  return <time dateTime={date.toISOString()}>{formatDateTime(date)}</time>;
}

function epochSecondsToIso(time) {
  return Number.isFinite(time) ? new Date(time * 1000).toISOString() : undefined;
}
