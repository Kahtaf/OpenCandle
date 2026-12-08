import { vi } from "vitest";

/** Serves each symbol's Yahoo chart fixture and 404s every other request. Callers restore fetch. */
export function serveYahooCharts(charts: Record<string, unknown>): void {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const symbol = /\/v8\/finance\/chart\/([^?]+)/.exec(String(input))?.[1];
    const chart = symbol === undefined ? undefined : charts[decodeURIComponent(symbol)];
    return chart === undefined
      ? new Response("not found", { status: 404 })
      : new Response(JSON.stringify(chart), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
  }) as typeof fetch;
}
