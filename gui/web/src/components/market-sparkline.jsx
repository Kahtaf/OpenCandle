import { useEffect, useMemo, useRef, useState } from "react";
import {
  readTickerLineSparkline,
  sparklineView,
  tickerLineProviderSparklineUrl,
  tickerLineProxySparklineUrl,
} from "../../../shared/ticker-line.ts";
import { useRuntimeTransport } from "../runtime/runtime-transport-context.js";
import { Skeleton } from "./ui/skeleton.jsx";

const SPARKLINE_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const SPARKLINE_REFRESH_INTERVAL_MS = 5 * 60_000;
const SPARKLINE_REQUEST_TIMEOUT_MS = 10_000;

/**
 * `change` and `dataAsOf` are the quote the row displays beside the
 * chart: the line takes the sign of that change, and a stale chart is kept
 * only while it covers that quote's session.
 */
export function MarketSparkline({ symbol, assetType, change, dataAsOf, className = "" }) {
  const transport = useRuntimeTransport();
  const sparklineUrl =
    transport.kind === "hosted"
      ? tickerLineProviderSparklineUrl(symbol, assetType)
      : tickerLineProxySparklineUrl(symbol, assetType);

  if (!sparklineUrl) {
    return <UnavailableSparkline className={className} kind="unsupported" />;
  }

  return (
    <TickerLineSparkline
      key={sparklineUrl}
      symbol={symbol}
      sparklineUrl={sparklineUrl}
      change={change}
      dataAsOf={dataAsOf}
      className={className}
    />
  );
}

function TickerLineSparkline({ symbol, sparklineUrl, change, dataAsOf, className }) {
  const [failureCount, setFailureCount] = useState(0);
  const [sparkline, setSparkline] = useState({ status: "loading" });
  const [isIntersecting, setIsIntersecting] = useState(false);
  const sparklineRef = useRef(null);
  const supportsVisibilityTracking = typeof IntersectionObserver !== "undefined";
  const isVisible = !supportsVisibilityTracking || isIntersecting;

  useEffect(() => {
    if (!supportsVisibilityTracking) return undefined;
    const observer = new IntersectionObserver(
      (entries) => setIsIntersecting(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "200px 0px" },
    );
    if (sparklineRef.current) observer.observe(sparklineRef.current);
    return () => observer.disconnect();
  }, [supportsVisibilityTracking]);

  useEffect(() => {
    if (!isVisible) return undefined;
    const controller = new AbortController();
    let refreshTimer;
    const refreshSparkline = async () => {
      try {
        const result = await fetchSparkline(sparklineUrl, controller.signal);
        if (!controller.signal.aborted) {
          setFailureCount(0);
          setSparkline({ status: "ok", sparkline: result });
        }
      } catch (error) {
        if (error?.name !== "AbortError") setSparkline({ status: "failed" });
      } finally {
        if (!controller.signal.aborted) {
          refreshTimer = window.setTimeout(refreshSparkline, SPARKLINE_REFRESH_INTERVAL_MS);
        }
      }
    };
    void refreshSparkline();
    return () => {
      window.clearTimeout(refreshTimer);
      controller.abort();
    };
  }, [isVisible, sparklineUrl]);

  const view = useMemo(
    () =>
      sparkline.status === "ok" ? sparklineView(sparkline.sparkline, { change, dataAsOf }) : null,
    [sparkline, change, dataAsOf],
  );

  let content;
  if (sparkline.status === "loading") {
    content = <PendingSparkline contained />;
  } else if (view?.status !== "ready" || failureCount > 1) {
    content = <UnavailableSparkline contained kind="provider" />;
  } else {
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(view.svg)}`;
    const imageUrl = failureCount === 0 ? svgUrl : `${svgUrl}#retry=${failureCount}`;
    const asOf = formatSparklineAsOf(view.dataAsOf);
    const staleNote = view.stale ? " (may be out of date)" : "";
    content = (
      // The per-row caption is deliberately gone; freshness for a saved list is
      // stated once by its quote badge. The as-of stays reachable on the chart
      // itself, by hover as well as by assistive technology, so it is not
      // available only to one of them. A stale chart is dimmed and says so.
      <div
        data-slot="market-sparkline"
        data-state="ready"
        data-freshness={view.stale ? "stale" : "current"}
        className="w-full"
        title={`Price chart as of ${asOf}${staleNote}`}
      >
        <img
          src={imageUrl}
          alt={`${symbol} 1-day price chart, data as of ${asOf}${staleNote}`}
          width="120"
          height="30"
          crossOrigin="anonymous"
          loading="lazy"
          decoding="async"
          onError={() => setFailureCount((count) => count + 1)}
          className={`block h-[29px] w-24 max-w-full object-contain sm:h-9 sm:w-[120px] ${
            view.stale ? "opacity-50" : ""
          }`.trim()}
        />
      </div>
    );
  }
  return (
    <div
      ref={sparklineRef}
      data-slot="market-sparkline-visibility"
      className={`w-24 max-w-full sm:w-[120px] ${className}`.trim()}
    >
      {content}
    </div>
  );
}

function PendingSparkline({ className = "", contained = false }) {
  return (
    <div
      data-slot="market-sparkline"
      data-state="loading"
      className={`${contained ? "w-full" : "w-24 max-w-full sm:w-[120px]"} ${className}`.trim()}
      role="status"
      aria-label="Loading price chart"
    >
      <Skeleton className="h-[29px] w-24 max-w-full sm:h-9 sm:w-[120px]" />
    </div>
  );
}

function UnavailableSparkline({ className = "", contained = false, kind }) {
  const providerFailure = kind === "provider";
  return (
    <div
      data-slot="market-sparkline"
      data-state="unavailable"
      className={`${contained ? "w-full" : "w-24 max-w-full sm:w-[120px]"} ${className}`.trim()}
      title={
        providerFailure
          ? "Price chart is temporarily unavailable"
          : "Price chart is not available for this instrument"
      }
    >
      <div className="flex h-[29px] items-center text-[10px] text-muted-foreground sm:h-9">
        Unavailable
      </div>
    </div>
  );
}

async function fetchSparkline(sparklineUrl, signal) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const request = createBoundedRequestSignal(signal);
    try {
      const response = await fetch(sparklineUrl, {
        headers: { accept: "application/json" },
        signal: request.signal,
      });
      return await readTickerLineSparkline(response);
    } catch (error) {
      if (signal.aborted || attempt === 1) throw error;
    } finally {
      request.dispose();
    }
  }
  throw new Error("Ticker Line request failed");
}

function createBoundedRequestSignal(parentSignal) {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(parentSignal.reason);
  if (parentSignal.aborted) abortFromParent();
  else parentSignal.addEventListener("abort", abortFromParent, { once: true });
  const timeout = window.setTimeout(
    () => controller.abort(new DOMException("Ticker Line request timed out", "TimeoutError")),
    SPARKLINE_REQUEST_TIMEOUT_MS,
  );
  return {
    signal: controller.signal,
    dispose() {
      window.clearTimeout(timeout);
      parentSignal.removeEventListener("abort", abortFromParent);
    },
  };
}

function formatSparklineAsOf(dataAsOf) {
  const parsed = new Date(dataAsOf);
  return Number.isNaN(parsed.getTime()) ? dataAsOf : SPARKLINE_DATE_FORMAT.format(parsed);
}
