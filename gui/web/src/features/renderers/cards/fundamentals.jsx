import { Badge } from "../../../components/ui/badge.jsx";
import { DeltaChip, MoneyTile, PlainOutput, StatRow, ToolCard } from "./_shared.jsx";
import {
  currencyPrefix,
  extractDetails,
  formatDateShort,
  formatEps,
  formatLargeNumber,
  formatPercent,
  formatPrice,
  growthPercent,
} from "./card-format.js";

export function CompanyOverviewCard({ message }) {
  const d = extractDetails(message);
  if (!d?.symbol)
    return (
      <ToolCard>
        <PlainOutput text="Company overview unavailable." />
      </ToolCard>
    );
  const prefix = currencyPrefix(d.currency);
  return (
    <ToolCard>
      <div>
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-lg font-semibold tracking-tight text-foreground">
            {d.name || d.symbol}
          </span>
          <span className="font-mono text-xs text-muted-foreground">{d.symbol}</span>
          {d.exchange ? <Badge variant="outline">{d.exchange}</Badge> : null}
        </div>
        {d.sector || d.industry ? (
          <div className="mt-1 text-xs text-muted-foreground">
            {[d.sector, d.industry].filter(Boolean).join(" · ")}
          </div>
        ) : null}
      </div>
      {d.description ? (
        <p className="line-clamp-3 text-[13px] leading-relaxed text-muted-foreground">
          {d.description}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <MoneyTile
          label="Market cap"
          value={d.marketCap > 0 ? `${prefix}${formatLargeNumber(d.marketCap)}` : "—"}
        />
        <MoneyTile label="P/E" value={Number.isFinite(d.pe) && d.pe ? d.pe.toFixed(2) : "—"} />
        <MoneyTile
          label="Forward P/E"
          value={Number.isFinite(d.forwardPe) && d.forwardPe ? d.forwardPe.toFixed(2) : "—"}
        />
        <MoneyTile label="EPS" value={Number.isFinite(d.eps) ? d.eps.toFixed(2) : "—"} />
        <MoneyTile label="Beta" value={Number.isFinite(d.beta) ? d.beta.toFixed(2) : "—"} />
        <MoneyTile
          label="Dividend yield"
          value={Number.isFinite(d.dividendYield) ? `${(d.dividendYield * 100).toFixed(2)}%` : "—"}
        />
        <MoneyTile
          label="Profit margin"
          value={Number.isFinite(d.profitMargin) ? `${(d.profitMargin * 100).toFixed(2)}%` : "—"}
        />
        <MoneyTile
          label="Revenue growth"
          value={Number.isFinite(d.revenueGrowth) ? `${(d.revenueGrowth * 100).toFixed(2)}%` : "—"}
          tone={d.revenueGrowth > 0 ? "success" : d.revenueGrowth < 0 ? "destructive" : "default"}
        />
        <MoneyTile label="Avg volume" value={formatLargeNumber(d.avgVolume)} />
      </div>
      {Number.isFinite(d.week52Low) && Number.isFinite(d.week52High) ? (
        <div className="text-xs text-muted-foreground">
          52-week range{" "}
          <span className="tabular-nums text-foreground">
            {formatPrice(d.week52Low, prefix)} – {formatPrice(d.week52High, prefix)}
          </span>
        </div>
      ) : null}
      {d.withheldNote ? (
        <div className="text-xs text-muted-foreground">{d.withheldNote}</div>
      ) : null}
      {d.dataSource ? (
        <div className="text-xs text-muted-foreground">Source: {d.dataSource}</div>
      ) : null}
    </ToolCard>
  );
}

export function FinancialsCard({ message, text }) {
  const d = extractDetails(message);
  const statements = Array.isArray(d) ? d : Array.isArray(d?.statements) ? d.statements : null;
  if (!statements || statements.length === 0) {
    return (
      <ToolCard>
        <PlainOutput text={text} />
      </ToolCard>
    );
  }
  const latest = statements[0];
  const prior = statements[1];
  // A missing figure is null, or 0 in chats stored by older versions, so a change to or from
  // either is not shown.
  const reported = (n) => Number.isFinite(n) && n !== 0;
  const revGrowth = reported(latest.revenue) ? growthPercent(latest.revenue, prior?.revenue) : null;
  const epsChange = reported(latest.eps) && reported(prior?.eps) ? latest.eps - prior.eps : null;
  const epsGrowth = growthPercent(latest.eps, prior?.eps);
  // Statement figures are in the reporting currency; none is shown when it is unknown.
  const prefix = currencyPrefix(latest.currency);
  // Chats stored by older versions hold EPS from a separate source, with its own currency.
  const epsPrefix = currencyPrefix(
    latest.epsCurrency !== undefined ? latest.epsCurrency : latest.currency,
  );
  const money = (n) => (Number.isFinite(n) ? `${prefix}${formatLargeNumber(n)}` : "—");
  return (
    <ToolCard>
      <div>
        <div className="text-xs text-muted-foreground">Latest filing</div>
        <div className="mt-0.5 text-base font-medium text-foreground">
          {formatDateShort(latest.fiscalDate)}
        </div>
      </div>
      {latest.currency ? null : (
        <div className="text-xs text-muted-foreground">
          Reporting currency not stated by the provider, so figures carry no currency label.
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MoneyTile label="Revenue" value={money(latest.revenue)} />
        <MoneyTile
          label="Net income"
          value={money(latest.netIncome)}
          tone={latest.netIncome > 0 ? "success" : latest.netIncome < 0 ? "destructive" : "default"}
        />
        <MoneyTile label="Operating income" value={money(latest.operatingIncome)} />
        <MoneyTile label="EPS" value={formatEps(latest.eps, epsPrefix)} />
        <MoneyTile label="Free cash flow" value={money(latest.freeCashFlow)} />
        <MoneyTile label="Operating cash flow" value={money(latest.operatingCashFlow)} />
        <MoneyTile label="Total assets" value={money(latest.totalAssets)} />
        <MoneyTile label="Total debt" value={money(latest.totalDebt)} />
      </div>
      {revGrowth !== null || epsChange !== null ? (
        <div className="grid gap-1.5 rounded-md bg-secondary px-3 py-2">
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Year over year
          </div>
          {revGrowth !== null ? (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Revenue</span>
              <DeltaChip percent={revGrowth} />
            </div>
          ) : null}
          {epsChange !== null ? (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">EPS</span>
              {/* From a loss there is no meaningful percent, so show the change itself. */}
              <DeltaChip
                value={epsGrowth === null ? epsChange : undefined}
                percent={epsGrowth}
                prefix={epsPrefix}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </ToolCard>
  );
}

export function EarningsCard({ message, text }) {
  const d = extractDetails(message);
  const quarters = Array.isArray(d?.quarterly) ? d.quarterly : Array.isArray(d) ? d : null;
  if (!quarters || quarters.length === 0) {
    return (
      <ToolCard>
        <PlainOutput text={text} />
      </ToolCard>
    );
  }
  const latest = quarters[0];
  const symbol = d?.symbol;
  const prefix = currencyPrefix(d?.currency);
  const eps = (value) => formatEps(value, prefix);
  return (
    <ToolCard>
      <div>
        <div className="text-xs text-muted-foreground">
          {symbol ? `${symbol} · ` : ""}Latest fiscal quarter end
        </div>
        <div className="mt-0.5 text-base font-medium text-foreground">
          {formatDateShort(latest.date)}
        </div>
      </div>
      {prefix ? null : (
        <div className="text-xs text-muted-foreground">
          EPS currency not stated by the provider, so EPS carries no currency label.
        </div>
      )}
      <div className="text-xs text-muted-foreground">
        Reported EPS may exclude one-off items, so it can differ from GAAP EPS.
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MoneyTile label="Reported EPS" value={eps(latest.reportedEPS)} />
        <MoneyTile label="Estimated EPS" value={eps(latest.estimatedEPS)} />
        <MoneyTile
          label="Surprise"
          value={eps(latest.surprise)}
          tone={latest.surprise > 0 ? "success" : latest.surprise < 0 ? "destructive" : "default"}
        />
        <MoneyTile
          label="Surprise %"
          value={formatPercent(latest.surprisePercent)}
          tone={
            latest.surprisePercent > 0
              ? "success"
              : latest.surprisePercent < 0
                ? "destructive"
                : "default"
          }
        />
      </div>
      {quarters.length > 1 ? (
        <div className="rounded-md border border-border">
          <div className="border-b border-border px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Recent quarters, by fiscal quarter end
          </div>
          <ul>
            {quarters.slice(0, 5).map((q) => (
              <li
                key={q.date}
                className="flex items-center justify-between gap-3 border-b border-border px-3 py-1.5 last:border-b-0"
              >
                <span className="text-xs text-muted-foreground">{formatDateShort(q.date)}</span>
                <span className="text-xs tabular-nums text-foreground">
                  EPS {eps(q.reportedEPS)}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  est {eps(q.estimatedEPS)}
                </span>
                {Number.isFinite(q.surprisePercent) ? (
                  <DeltaChip percent={q.surprisePercent} prefix="" />
                ) : (
                  <span className="text-xs text-muted-foreground">—</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </ToolCard>
  );
}

const percentOfFraction = (value) => `${(value * 100).toFixed(1)}%`;

const DCF_ASSUMPTIONS = {
  fcf: { label: "Free cash flow" },
  growthRate: { label: "Growth rate, first year", format: percentOfFraction },
  finalGrowthRate: { label: "Growth rate, last year", format: percentOfFraction },
  discountRate: { label: "Discount rate", format: percentOfFraction },
  terminalGrowth: { label: "Terminal growth", format: percentOfFraction },
  years: { label: "Projection years" },
};

export function DcfCard({ message, text }) {
  const d = extractDetails(message);
  const fairValue = d.intrinsicValue;
  const currentPrice = d.currentPrice;
  // compute_dcf sends upside as a fraction, and null when its currencies differ.
  const upside = Number.isFinite(d.upside) ? d.upside * 100 : null;
  if (!Number.isFinite(fairValue) && !Number.isFinite(currentPrice)) {
    return (
      <ToolCard>
        <PlainOutput text={text} />
      </ToolCard>
    );
  }
  return (
    <ToolCard>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Fair value
          </div>
          <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-foreground">
            {formatPrice(fairValue, currencyPrefix(d.currency))}
          </div>
          {d.fx && Number.isFinite(d.intrinsicValueInPriceCurrency) ? (
            <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
              ≈ {formatPrice(d.intrinsicValueInPriceCurrency, currencyPrefix(d.priceCurrency))}
            </div>
          ) : null}
        </div>
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Current price
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums tracking-tight text-muted-foreground">
              {formatPrice(currentPrice, currencyPrefix(d.priceCurrency))}
            </span>
            {Number.isFinite(upside) ? <DeltaChip percent={upside} /> : null}
          </div>
        </div>
      </div>
      {d.assumptions || d.inputs ? (
        <div className="rounded-md bg-secondary px-3 py-2">
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Assumptions
          </div>
          <div className="mt-1.5 grid gap-1">
            {Object.entries(d.assumptions || d.inputs || {}).map(([k, v]) => {
              const { label = k, format = (value) => value.toLocaleString() } =
                DCF_ASSUMPTIONS[k] ?? {};
              return (
                <StatRow
                  key={k}
                  label={label}
                  value={typeof v === "number" ? format(v) : String(v)}
                />
              );
            })}
          </div>
          {d.growthBasis?.note ? (
            <div className="mt-1.5 text-xs text-muted-foreground">
              Growth rate basis: {d.growthBasis.note}
            </div>
          ) : null}
        </div>
      ) : null}
    </ToolCard>
  );
}
