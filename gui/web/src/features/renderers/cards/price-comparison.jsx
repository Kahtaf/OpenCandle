import { Suspense, useMemo, useState } from "react";
import { formatAsOfLine } from "../../../../../../src/infra/freshness.js";
import { SERIES_COLORS } from "../../../lib/series-colors.js";
import { MarketChart, PlainOutput, ToolCard, WarningRow } from "./_shared.jsx";
import { barTime, extractDetails, formatPrice } from "./card-format.js";

export function PriceComparisonCard({ message, text }) {
  const details = extractDetails(message);
  const sourceSeries = Array.isArray(details?.series) ? details.series : [];
  const series = useMemo(
    () =>
      sourceSeries.map((item) => ({
        symbol: item.symbol,
        indexed: item.indexed,
        bars: Array.isArray(item.bars)
          ? item.bars.map((bar) => ({ ...bar, time: barTime(bar) }))
          : [],
      })),
    [sourceSeries],
  );
  const unavailableSymbols = Array.isArray(details?.unavailableSymbols)
    ? details.unavailableSymbols
    : [];
  const [hoverTime, setHoverTime] = useState(null);

  if (series.length < 2) {
    return (
      <ToolCard>
        <WarningRow
          items={
            unavailableSymbols.length
              ? [`Unavailable: ${unavailableSymbols.join(", ")}`]
              : undefined
          }
        />
        <PlainOutput text={text || "Price comparison unavailable."} />
      </ToolCard>
    );
  }

  const symbols = series.map((item) => item.symbol);
  const chartLabel = `Indexed price comparison of ${symbols.join(", ")} over ${details.range}`;
  const hovered = hoverTime === null ? null : tooltipAt(series, hoverTime);
  const endLabels = series.length <= 4 ? makeEndLabels(series) : [];

  return (
    <ToolCard>
      <div className="grid gap-0.5 text-xs tabular-nums text-muted-foreground">
        <div>{details.range}</div>
        <div>{formatFreshnessLine(details.freshness)}</div>
      </div>
      <div data-slot="comparison-subtitle" className="text-xs tabular-nums text-muted-foreground">
        % change, indexed to 100 at {details.baseDate}
      </div>
      <figure
        aria-label={chartLabel}
        className="relative h-[180px] overflow-hidden sm:h-[220px] [&_[data-slot=market-chart-line-label]]:hidden [&_[data-slot=market-chart-tooltip]]:hidden"
      >
        <Suspense fallback={null}>
          <MarketChart
            className="h-full w-full"
            height="100%"
            mode="indexed"
            series={series}
            onHoverTimeChange={setHoverTime}
          />
        </Suspense>
        {endLabels.map((label) => (
          <div
            key={label.symbol}
            data-slot="comparison-end-label"
            data-symbol={label.symbol}
            className="pointer-events-none absolute right-12 z-10 inline-flex -translate-y-1/2 items-center gap-1 rounded bg-card/90 px-1.5 py-0.5 text-[11px] tabular-nums text-foreground"
            style={{ top: `${label.top}%` }}
          >
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full"
              style={{ backgroundColor: label.color }}
            />
            <span>{label.symbol}</span>
          </div>
        ))}
        {hovered ? (
          <div
            data-slot="comparison-tooltip"
            className="pointer-events-none absolute bottom-2 left-2 z-20 rounded-md border border-border bg-card/95 px-2 py-1 text-xs tabular-nums text-foreground shadow-subtle-xs"
          >
            <div>{hovered.date}</div>
            {hovered.rows.map((row) => (
              <div key={row.symbol}>
                {row.symbol} {row.indexed.toFixed(1)} ({formatPrice(row.close, "", row.symbol)})
              </div>
            ))}
          </div>
        ) : null}
      </figure>
      <WarningRow
        items={
          unavailableSymbols.length ? [`Unavailable: ${unavailableSymbols.join(", ")}`] : undefined
        }
      />
    </ToolCard>
  );
}

// Stamps in older saved chats have no `marketTime`, so it is read off the provider time.
function formatFreshnessLine(freshness) {
  if (!freshness) return "As of unavailable";
  const known = freshness.providerDataAt || freshness.providerDataDate;
  return formatAsOfLine({ ...freshness, marketTime: known ? "known" : "unknown" });
}

function makeEndLabels(series) {
  const values = series.flatMap((item) => item.indexed ?? []).filter(Number.isFinite);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return series.flatMap((item, index) => {
    const value = item.indexed?.at(-1);
    if (!Number.isFinite(value)) return [];
    const top = Math.max(8, Math.min(92, 92 - ((value - min) / span) * 84));
    return [{ symbol: item.symbol, color: SERIES_COLORS[index], top }];
  });
}

function tooltipAt(series, time) {
  // Series are aligned bar for bar, but one day's bars can carry different open times.
  const index = series
    .map((item) => item.bars.findIndex((bar) => bar.time === time))
    .find((position) => position >= 0);
  const primaryBar = series[0]?.bars[index];
  if (!primaryBar) return null;
  const rows = series.flatMap((item) => {
    const indexed = item.indexed?.[index];
    const close = item.bars[index]?.close;
    return Number.isFinite(indexed) && Number.isFinite(close)
      ? [{ symbol: item.symbol, indexed, close }]
      : [];
  });
  return {
    date: primaryBar.date ?? new Date(primaryBar.time * 1000).toISOString().slice(0, 10),
    rows,
  };
}
