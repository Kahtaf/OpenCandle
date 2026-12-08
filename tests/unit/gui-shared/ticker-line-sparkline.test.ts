import { describe, expect, it } from "vitest";
import {
  readTickerLineSparkline,
  sparklineView,
  tickerLineProviderSparklineUrl,
} from "../../../gui/shared/ticker-line.js";

// A Ticker Line chart whose window starts above its own reference and ends
// below it, so it carries both a green and a red run, as served live.
const MIXED_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 48" width="160" height="48" role="img">' +
  '<path d="M 4 40 L 50 24 Z" fill="#17854b" fill-opacity="0.16" stroke="none"/>' +
  '<path d="M 50 24 L 156 30 Z" fill="#d13c43" fill-opacity="0.16" stroke="none"/>' +
  '<path d="M 4 24 L 156 24" fill="none" stroke="#9ca3af" stroke-width="1" stroke-dasharray="2 3"/>' +
  '<path d="M 4 10 L 50 24" fill="none" stroke="#17854b" stroke-width="2"/>' +
  '<path d="M 50 24 L 156 30" fill="none" stroke="#d13c43" stroke-width="2"/>' +
  "</svg>";

function tickerLineJson(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function lineStrokes(svg: string): string[] {
  return [...svg.matchAll(/<path\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => !tag.includes("stroke-dasharray") && !tag.includes('stroke="none"'))
    .map((tag) => tag.match(/stroke="([^"]+)"/)?.[1] ?? "");
}

describe("readTickerLineSparkline", () => {
  it("asks Ticker Line for the JSON representation", () => {
    expect(tickerLineProviderSparklineUrl("AAPL", "equity")).toContain("format=json");
  });

  it("reads a fresh chart", async () => {
    await expect(
      readTickerLineSparkline(
        tickerLineJson(
          { dataAsOf: "2026-09-30T19:45:00.000Z", svg: MIXED_SVG, direction: "down" },
          { "x-cache": "MISS" },
        ),
      ),
    ).resolves.toEqual({ svg: MIXED_SVG, dataAsOf: "2026-09-30T19:45:00.000Z", stale: false });
  });

  it("keeps a STALE answer as stale data instead of failing it", async () => {
    await expect(
      readTickerLineSparkline(
        tickerLineJson(
          { dataAsOf: "2026-09-30T19:45:00.000Z", svg: MIXED_SVG },
          { "x-cache": "STALE" },
        ),
      ),
    ).resolves.toEqual({ svg: MIXED_SVG, dataAsOf: "2026-09-30T19:45:00.000Z", stale: true });
  });

  it("still fails Ticker Line's semantic error answers", async () => {
    await expect(
      readTickerLineSparkline(
        tickerLineJson(
          { dataAsOf: "2026-09-30T19:45:00.000Z", svg: MIXED_SVG },
          { "x-error-code": "INSUFFICIENT_DATA", "x-error-status": "422" },
        ),
      ),
    ).rejects.toThrow("Ticker Line unavailable: INSUFFICIENT_DATA");
    await expect(
      readTickerLineSparkline(tickerLineJson({ error: { code: "SERVICE_UNAVAILABLE" } }, {}, 503)),
    ).rejects.toThrow("HTTP 503");
  });

  it("fails a response without an as-of timestamp or a valid SVG", async () => {
    await expect(readTickerLineSparkline(tickerLineJson({ svg: MIXED_SVG }))).rejects.toThrow(
      "as-of",
    );
    await expect(
      readTickerLineSparkline(
        tickerLineJson({ dataAsOf: "2026-09-30T19:45:00.000Z", svg: "not an svg" }),
      ),
    ).rejects.toThrow("SVG");
  });
});

describe("sparklineView", () => {
  const fresh = { svg: MIXED_SVG, dataAsOf: "2026-09-30T19:45:00.000Z", stale: false };

  it.each([
    [0.54, "#1a9948"],
    [-1.02, "#ef4343"],
    [0, "#71717a"],
    [null, "#71717a"],
  ])("draws the whole line in the colour of the displayed change %s", (change, colour) => {
    const view = sparklineView(fresh, {
      change,
      dataAsOf: "2026-09-30T20:00:00.000Z",
    });
    expect(view.status).toBe("ready");
    if (view.status !== "ready") return;
    expect(lineStrokes(view.svg)).toEqual([colour, colour]);
    expect(view.svg).not.toMatch(/#17854b|#d13c43/);
    // The reference baseline keeps its neutral dashed stroke.
    expect(view.svg).toContain('stroke="#9ca3af" stroke-width="1" stroke-dasharray="2 3"');
  });

  it("shows a stale chart, marked stale, while it still covers the quote's session", () => {
    const view = sparklineView(
      { ...fresh, stale: true, dataAsOf: "2026-09-30T14:00:00.000Z" },
      { change: 0.54, dataAsOf: "2026-09-30T20:00:00.000Z" },
    );
    expect(view).toMatchObject({ status: "ready", stale: true });
  });

  it("shows a weekend chart whose data ends where the quote's does", () => {
    // Sunday: both the quote and the chart end at Friday's close.
    const view = sparklineView(
      { ...fresh, stale: true, dataAsOf: "2026-10-02T20:00:00.000Z" },
      { change: -0.3, dataAsOf: "2026-10-02T20:00:00.000Z" },
    );
    expect(view).toMatchObject({ status: "ready", stale: true });
  });

  it("drops a stale chart that ends more than one chart window before the quote", () => {
    expect(
      sparklineView(
        { ...fresh, stale: true, dataAsOf: "2026-09-29T19:59:00.000Z" },
        { change: 0.54, dataAsOf: "2026-09-30T20:00:00.000Z" },
      ),
    ).toEqual({ status: "unavailable" });
  });

  it("drops a stale chart when the quote carries no timestamp to check it against", () => {
    expect(sparklineView({ ...fresh, stale: true }, { change: 0.54, dataAsOf: undefined })).toEqual(
      { status: "unavailable" },
    );
  });
});
