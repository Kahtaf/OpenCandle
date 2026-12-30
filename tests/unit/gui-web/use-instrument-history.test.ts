// @vitest-environment jsdom

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInstrumentHistory } from "../../../gui/web/src/hooks/useInstrumentHistory.jsx";
import { root, usePageRoot } from "../../support/dom.js";

type HookResult = {
  snapshot: unknown;
  loading: boolean;
  error: unknown;
};

function response(body: unknown, init: { ok?: boolean; statusText?: string } = {}) {
  return {
    ok: init.ok ?? true,
    statusText: init.statusText ?? "",
    json: vi.fn().mockResolvedValue(body),
  } as Response;
}

let latestResult: HookResult | undefined;
const originalFetch = globalThis.fetch;

function Probe({ symbol, range }: { symbol: string; range: string }) {
  latestResult = useInstrumentHistory(symbol, range);
  return null;
}

async function renderProbe(symbol: string, range: string) {
  await act(async () => root.render(React.createElement(Probe, { symbol, range })));
}

beforeEach(() => {
  latestResult = undefined;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

usePageRoot();

describe("useInstrumentHistory", () => {
  it("fetches the requested instrument history and exposes pending and resolved state", async () => {
    const request = Promise.withResolvers<Response>();
    const body = { symbol: "AAPL", range: "1D", bars: [] };
    globalThis.fetch = vi.fn().mockReturnValue(request.promise);

    await renderProbe("AAPL", "1D");

    expect(globalThis.fetch).toHaveBeenCalledWith("/api/instruments/history?symbol=AAPL&range=1D");
    expect(latestResult).toMatchObject({ snapshot: null, loading: true });
    expect(latestResult?.error).toBeFalsy();

    await act(async () => request.resolve(response(body)));

    expect(latestResult).toEqual({ snapshot: body, loading: false, error: null });
  });

  it("clears same-symbol history while a new range loads", async () => {
    const oneDay = Promise.withResolvers<Response>();
    const oneYear = Promise.withResolvers<Response>();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(oneDay.promise)
      .mockReturnValueOnce(oneYear.promise);

    await renderProbe("AAPL", "1D");
    const oneDayBody = { symbol: "AAPL", range: "1D", bars: [{ time: 1 }] };
    await act(async () => oneDay.resolve(response(oneDayBody)));

    await renderProbe("AAPL", "1Y");

    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      "/api/instruments/history?symbol=AAPL&range=1Y",
    );
    expect(latestResult?.loading).toBe(true);
    expect(latestResult?.snapshot).toBeNull();

    const body = { symbol: "AAPL", range: "1Y", bars: [] };
    await act(async () => oneYear.resolve(response(body)));

    expect(latestResult).toEqual({ snapshot: body, loading: false, error: null });
  });

  it("does not expose the previous symbol after a replacement request fails", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ symbol: "AAPL", range: "1D", bars: [{ time: 1 }] }))
      .mockResolvedValueOnce(response({}, { ok: false, statusText: "provider unavailable" }));

    await renderProbe("AAPL", "1D");
    expect(latestResult?.snapshot).toMatchObject({ symbol: "AAPL" });

    await renderProbe("MSFT", "1D");

    expect(latestResult).toMatchObject({ snapshot: null, loading: false });
    expect(latestResult?.error).toContain("provider unavailable");
  });

  it("discards a superseded response that resolves out of order", async () => {
    const slowOneDay = Promise.withResolvers<Response>();
    const fastOneYear = Promise.withResolvers<Response>();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(slowOneDay.promise)
      .mockReturnValueOnce(fastOneYear.promise);

    await renderProbe("AAPL", "1D");
    await renderProbe("AAPL", "1Y");

    const oneYearBody = { symbol: "AAPL", range: "1Y", bars: [{ time: 2 }] };
    await act(async () => fastOneYear.resolve(response(oneYearBody)));
    expect(latestResult?.snapshot).toBe(oneYearBody);

    await act(async () =>
      slowOneDay.resolve(response({ symbol: "AAPL", range: "1D", bars: [{ time: 1 }] })),
    );

    expect(latestResult).toEqual({ snapshot: oneYearBody, loading: false, error: null });
  });
});
