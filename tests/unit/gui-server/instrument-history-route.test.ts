import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { startRouteServer } from "../../support/gui-server.js";

const { getInstrumentHistorySnapshotMock } = vi.hoisted(() => ({
  getInstrumentHistorySnapshotMock: vi.fn(),
}));

vi.mock("../../../gui/server/market-state-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../gui/server/market-state-api.js")>();
  return {
    ...actual,
    getInstrumentHistorySnapshot: getInstrumentHistorySnapshotMock,
  };
});

const privateApiSessionToken = "instrument-history-route-token";
const trustedHeaders = {
  cookie: privateApiCookieHeader(privateApiSessionToken),
};

describe("instrument history HTTP route", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    ({ endpoint, close: closeServer } = await startRouteServer({
      role: "follower",
      privateApiSessionToken,
    }));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    getInstrumentHistorySnapshotMock.mockReset();
  });

  it("ignores the reserved compare parameter", async () => {
    const snapshot = okSnapshot();
    getInstrumentHistorySnapshotMock.mockResolvedValue(snapshot);

    const response = await fetch(
      `${endpoint}/api/instruments/history?symbol=AAPL&range=1D&compare=MSFT`,
      { headers: trustedHeaders },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(snapshot);
    expect(getInstrumentHistorySnapshotMock).toHaveBeenCalledWith("AAPL", "1D");
  });

  it("returns an invalid range with HTTP 400", async () => {
    const invalidRange = { status: "invalid_request", reason: "Unknown history range: 7W" };
    getInstrumentHistorySnapshotMock.mockResolvedValueOnce(invalidRange);

    const rangeResponse = await fetch(`${endpoint}/api/instruments/history?symbol=AAPL&range=7W`, {
      headers: trustedHeaders,
    });

    expect(rangeResponse.status).toBe(400);
    await expect(rangeResponse.json()).resolves.toEqual(invalidRange);
    expect(getInstrumentHistorySnapshotMock).toHaveBeenCalledWith("AAPL", "7W");
  });

  it("defaults the range to 1D", async () => {
    getInstrumentHistorySnapshotMock.mockResolvedValue(okSnapshot());

    const response = await fetch(`${endpoint}/api/instruments/history?symbol=AAPL`, {
      headers: trustedHeaders,
    });

    expect(response.status).toBe(200);
    expect(getInstrumentHistorySnapshotMock).toHaveBeenCalledWith("AAPL", "1D");
  });
});

function okSnapshot() {
  return {
    status: "ok" as const,
    symbol: "AAPL",
    range: "1D",
    interval: "5m" as const,
    source: "Yahoo Finance" as const,
    fetchedAt: "2026-07-16T14:00:00.000Z",
    dataAsOf: "2026-07-16",
    stale: false,
    prevClose: 211.18,
    bars: [
      {
        time: 1_768_484_700,
        open: 212,
        high: 213,
        low: 211.5,
        close: 212.75,
        volume: 1_000,
      },
    ],
  };
}
