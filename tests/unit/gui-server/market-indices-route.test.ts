import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketIndicesSnapshotStore } from "../../../gui/server/market-indices-snapshot-store.js";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { startRouteServer } from "../../support/gui-server.js";

const { fetchTickerLineSparklineMock } = vi.hoisted(() => ({
  fetchTickerLineSparklineMock: vi.fn(),
}));

vi.mock("../../../gui/server/ticker-line-sparkline.js", () => ({
  fetchTickerLineSparkline: fetchTickerLineSparklineMock,
}));

const privateApiSessionToken = "market-indices-route-token";
const snapshot = {
  generatedAt: "2026-07-16T14:10:00.000Z",
  indices: ["^GSPC", "^NDX", "^DJI", "BTC-USD"].map((symbol) => ({
    symbol,
    assetType: symbol === "BTC-USD" ? ("crypto" as const) : ("index" as const),
    status: "ok" as const,
    price: 100,
    change: 1,
    changePercent: 1,
    currency: "USD",
  })),
};
const getIndicesSnapshot = vi.fn();

describe("market indices HTTP route", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    ({ endpoint, close: closeServer } = await startRouteServer({
      role: "follower",
      privateApiSessionToken,
      indicesSnapshotStore: { get: getIndicesSnapshot } as unknown as MarketIndicesSnapshotStore,
    }));
  });

  afterAll(async () => {
    await closeServer();
  });

  beforeEach(() => {
    getIndicesSnapshot.mockReset();
    getIndicesSnapshot.mockResolvedValue(snapshot);
    fetchTickerLineSparklineMock.mockReset();
  });

  it("ignores query parameters and returns the fixed snapshot", async () => {
    const response = await fetch(`${endpoint}/api/market-state/indices?symbols=AAPL`, {
      headers: { cookie: privateApiCookieHeader(privateApiSessionToken) },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(snapshot);
    expect(getIndicesSnapshot).toHaveBeenCalledOnce();
    expect(getIndicesSnapshot).toHaveBeenCalledWith();
  });

  it("serves a trusted sparkline in Ticker Line's own JSON shape", async () => {
    fetchTickerLineSparklineMock.mockResolvedValue({
      status: "ok",
      sparkline: { svg: "<svg></svg>", dataAsOf: "2026-08-01T00:00:00.000Z", stale: false },
    });

    const response = await fetch(
      `${endpoint}/api/market-state/sparkline?symbol=AAPL&assetType=equity`,
      { headers: { cookie: privateApiCookieHeader(privateApiSessionToken) } },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("x-cache")).toBeNull();
    await expect(response.json()).resolves.toEqual({
      dataAsOf: "2026-08-01T00:00:00.000Z",
      svg: "<svg></svg>",
    });
    expect(fetchTickerLineSparklineMock).toHaveBeenCalledWith("AAPL", "equity");
  });

  it("forwards Ticker Line's STALE marker so the browser reads it the hosted way", async () => {
    fetchTickerLineSparklineMock.mockResolvedValue({
      status: "ok",
      sparkline: { svg: "<svg></svg>", dataAsOf: "2026-08-01T00:00:00.000Z", stale: true },
    });

    const response = await fetch(
      `${endpoint}/api/market-state/sparkline?symbol=AAPL&assetType=equity`,
      { headers: { cookie: privateApiCookieHeader(privateApiSessionToken) } },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-cache")).toBe("STALE");
  });
});
