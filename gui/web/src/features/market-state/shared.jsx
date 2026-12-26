import { Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button.jsx";
import { Card } from "../../components/ui/card.jsx";
import { Input } from "../../components/ui/input.jsx";
import {
  formatMoney,
  formatPercent,
  formatSignedMoney,
  formatSignedUnitChange,
  formatUnitMoney,
} from "../../lib/financial-format.js";
import { cn } from "../../lib/utils.js";
import { quoteChangeDirections } from "./format.js";

export function Panel({
  title,
  count,
  meta,
  actions,
  children,
  className,
  fill = false,
  headingLevel = "h2",
  headingId,
  headingClassName,
}) {
  const hasDetails = title || count !== undefined || meta;
  const hasHeader = hasDetails || actions;
  const Heading = headingLevel;

  return (
    <section className={cn(fill && "flex min-w-0 flex-col xl:min-h-0 xl:flex-1", className)}>
      <Card
        data-slot="panel-card"
        className={cn(
          "overflow-hidden rounded-xl shadow-subtle-xs",
          fill && "flex min-w-0 flex-col xl:min-h-0 xl:flex-1",
        )}
      >
        {hasHeader ? (
          <div
            data-slot="panel-header"
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5",
              fill && "shrink-0",
            )}
          >
            {hasDetails ? (
              <div className="flex min-w-0 items-center gap-2">
                {title ? (
                  <Heading
                    id={headingId}
                    className={cn(
                      "text-balance text-sm font-semibold text-foreground",
                      headingClassName,
                    )}
                  >
                    {title}
                  </Heading>
                ) : null}
                {count !== undefined ? (
                  <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                    {count}
                  </span>
                ) : null}
                {meta ? <p className="text-xs text-muted-foreground">{meta}</p> : null}
              </div>
            ) : null}
            {actions ? (
              // Controls share the header line once there is room for them, and
              // take their own full-width line below the title before that.
              <div className="flex w-full min-w-0 items-center justify-end gap-2 sm:w-auto sm:flex-1">
                {actions}
              </div>
            ) : null}
          </div>
        ) : null}
        {fill ? (
          <div className="flex min-w-0 flex-col xl:min-h-0 xl:flex-1">{children}</div>
        ) : (
          children
        )}
      </Card>
    </section>
  );
}

export function InspectorSection({ title, children }) {
  return (
    <section className="border-b border-border p-4 last:border-0">
      <h3 className="mb-2 text-balance text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function PanelSearch({ label, filter, setFilter, className }) {
  const inputId = useId();
  return (
    <label htmlFor={inputId} className={cn("relative block", className ?? "w-44")}>
      <span className="sr-only">{label}</span>
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        id={inputId}
        className="h-8 w-full pl-8 text-xs"
        placeholder={label}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
    </label>
  );
}

export function EmptyState({ icon: Icon, title, action, cta }) {
  return (
    <div className="flex min-h-[120px] flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">{title}</div>
        <div className="text-xs leading-5 text-muted-foreground">{action}</div>
      </div>
      {cta ? (
        <Button
          type="button"
          variant="bordered"
          size="sm"
          disabled={cta.disabled}
          onClick={cta.onClick}
        >
          {cta.label}
        </Button>
      ) : null}
    </div>
  );
}

export function StatusBand({ tone = "default", children }) {
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2 text-xs",
        tone === "error"
          ? "border-destructive/40 bg-destructive/10 text-destructive"
          : "border-border bg-secondary text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

export function Sym({ symbol, name }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] font-semibold text-foreground">{symbol}</div>
      {name ? <div className="truncate text-[11px] text-muted-foreground">{name}</div> : null}
    </div>
  );
}

export function SignedPercent({ value, decimals = 2, className }) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <span
      className={cn(
        "tabular-nums font-medium",
        value > 0 ? "text-success" : value < 0 ? "text-destructive" : "text-muted-foreground",
        className,
      )}
    >
      {formatPercent(value, { decimals, signed: true })}
    </span>
  );
}

/** Pass `price` when the value is a change in it, so a small move is not rounded away. */
export function SignedMoney({
  value,
  percent,
  currency,
  price,
  symbol,
  percentDecimals = 1,
  className,
}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <span
      className={cn(
        "tabular-nums font-medium",
        value > 0 ? "text-success" : value < 0 ? "text-destructive" : "text-muted-foreground",
        className,
      )}
    >
      {price === undefined
        ? formatSignedMoney(value, currency)
        : formatSignedUnitChange(value, price, currency, symbol)}
      {typeof percent === "number" && Number.isFinite(percent)
        ? ` (${formatPercent(percent, { decimals: percentDecimals, signed: true })})`
        : ""}
    </span>
  );
}

export function ExtendedHoursQuote({
  quote,
  currency,
  chip = false,
  showChange = true,
  className,
}) {
  if (
    !quote ||
    (quote.marketState !== "PRE" && quote.marketState !== "POST") ||
    typeof quote.extendedPrice !== "number" ||
    !Number.isFinite(quote.extendedPrice)
  ) {
    return null;
  }
  const isPreMarket = quote.marketState === "PRE";
  const hasChange =
    showChange &&
    (Number.isFinite(quote.extendedChangePercent) || Number.isFinite(quote.extendedChange));
  return (
    <div
      data-slot="extended-hours-quote"
      data-session={isPreMarket ? "pre" : "post"}
      className={cn(
        "mt-1 flex max-w-full items-center gap-1 whitespace-nowrap text-[11px] leading-4",
        chip
          ? cn(
              "ml-auto h-5 w-fit rounded px-1.5 text-[10.5px]",
              isPreMarket ? "bg-warning/10" : "bg-info/10",
            )
          : "justify-end",
        className,
      )}
    >
      <span
        data-slot="extended-session-dot"
        className={cn("size-1.5 shrink-0 rounded-full", isPreMarket ? "bg-warning" : "bg-info")}
        aria-hidden="true"
      />
      <span
        className={cn(
          "truncate",
          chip ? (isPreMarket ? "text-warning" : "text-info") : "text-muted-foreground",
        )}
      >
        {isPreMarket ? "Pre-market" : "After hours"}{" "}
        {formatUnitMoney(quote.extendedPrice, currency)}
      </span>
      {hasChange ? (
        <span className="text-muted-foreground" aria-hidden="true">
          ·
        </span>
      ) : null}
      {hasChange ? (
        <ExtendedHoursChange
          change={quote.extendedChange}
          changePercent={quote.extendedChangePercent}
          price={quote.extendedPrice}
          currency={currency}
        />
      ) : null}
    </div>
  );
}

function ExtendedHoursChange({ change, changePercent, price, currency }) {
  const signedValue = Number.isFinite(change) ? change : changePercent;
  const tone =
    signedValue > 0
      ? "text-success"
      : signedValue < 0
        ? "text-destructive"
        : "text-muted-foreground";
  return (
    <span className={cn("tabular-nums font-medium", tone)}>
      {Number.isFinite(changePercent)
        ? formatPercent(changePercent, { decimals: 2, signed: true })
        : formatSignedUnitChange(change, price, currency)}
    </span>
  );
}

export function StatusDot({ tone, label }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className={cn(
          "size-[7px] rounded-full",
          tone === "armed" ? "bg-success" : tone === "degraded" ? "bg-warning" : "bg-hard",
        )}
      />
      {label}
    </span>
  );
}

export function Badge({ tone = "neutral", children, className, ...props }) {
  return (
    <span
      {...props}
      className={cn(
        "inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-[11px] font-medium",
        tone === "warn"
          ? "border-warning/30 bg-warning/10 text-warning"
          : tone === "ok"
            ? "border-success/30 bg-success/10 text-success"
            : tone === "info"
              ? "border-info/30 bg-info/10 text-info"
              : "border-transparent bg-secondary text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function useQuoteChangeFlash(quotes) {
  const previousQuotes = useRef(null);
  const [directions, setDirections] = useState(() => new Map());

  useEffect(() => {
    const previous = previousQuotes.current;
    previousQuotes.current = quotes;
    if (!previous) return undefined;

    const nextDirections = quoteChangeDirections(previous, quotes);
    if (nextDirections.size === 0) return undefined;
    setDirections(nextDirections);
    const timer = window.setTimeout(() => setDirections(new Map()), 200);
    return () => window.clearTimeout(timer);
  }, [quotes]);

  return directions;
}

export function quoteFlashClass(direction) {
  if (!direction) return "";
  return cn(
    "number-cross-fade transition-colors duration-200 ease-out motion-reduce:transition-none motion-reduce:bg-transparent",
    direction === "up" ? "bg-success/[0.08]" : "bg-destructive/[0.08]",
  );
}

export function moneyOrDash(value, currency) {
  return typeof value === "number" ? formatMoney(value, currency) : "—";
}

export function unitMoneyOrDash(value, currency) {
  return typeof value === "number" ? formatUnitMoney(value, currency) : "—";
}

export function countBy(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return counts;
}

export function groupBy(items, key) {
  const map = new Map();
  for (const item of items || []) {
    const id = item?.[key];
    if (id == null) continue;
    const existing = map.get(id) || [];
    existing.push(item);
    map.set(id, existing);
  }
  return map;
}

export function groupByOne(items, key) {
  const map = new Map();
  for (const item of items || []) {
    const id = item?.[key];
    if (id == null) continue;
    map.set(id, item);
  }
  return map;
}

export function filterItems(items, filter, keys) {
  const query = filter.trim().toLowerCase();
  if (!query) return items;
  return items.filter((item) =>
    keys.some((key) => {
      const value = item?.[key];
      if (Array.isArray(value)) return value.join(" ").toLowerCase().includes(query);
      return String(value ?? "")
        .toLowerCase()
        .includes(query);
    }),
  );
}
