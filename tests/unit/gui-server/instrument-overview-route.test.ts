import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { privateApiCookieHeader } from "../../../gui/server/private-api-access.js";
import { startRouteServer } from "../../support/gui-server.js";

const { getInstrumentOverviewSnapshotMock } = vi.hoisted(() => ({
  getInstrumentOverviewSnapshotMock: vi.fn(),
}));

vi.mock("../../../gui/server/market-state-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../gui/server/market-state-api.js")>();
  return {
    ...actual,
    getInstrumentOverviewSnapshot: getInstrumentOverviewSnapshotMock,
  };
});

const privateApiSessionToken = "instrument-overview-route-token";
const trustedHeaders = { cookie: privateApiCookieHeader(privateApiSessionToken) };

describe("instrument overview HTTP route", () => {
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
    getInstrumentOverviewSnapshotMock.mockReset();
  });

  it("returns the unavailable snapshot for a missing symbol", async () => {
    const snapshot = { symbol: "", status: "unavailable", reason: "symbol is required" };
    getInstrumentOverviewSnapshotMock.mockResolvedValue(snapshot);

    const response = await fetch(`${endpoint}/api/instruments/overview`, {
      headers: trustedHeaders,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(snapshot);
    expect(getInstrumentOverviewSnapshotMock).toHaveBeenCalledWith("");
  });

  it("returns the memoized overview snapshot as JSON", async () => {
    const snapshot = okSnapshot();
    getInstrumentOverviewSnapshotMock.mockResolvedValue(snapshot);

    const response = await fetch(`${endpoint}/api/instruments/overview?symbol=aapl`, {
      headers: trustedHeaders,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(snapshot);
    expect(getInstrumentOverviewSnapshotMock).toHaveBeenCalledWith("aapl");
  });
});

function okSnapshot() {
  return {
    symbol: "AAPL",
    status: "ok" as const,
    name: "Apple Inc.",
    description: "Consumer technology company.",
    exchange: "NasdaqGS",
    sector: "Technology",
    industry: "Consumer Electronics",
    marketCap: 3_200_000_000_000,
    pe: 31.5,
    forwardPe: 28.4,
    eps: 7.1,
    dividendYield: 0.0044,
    beta: 1.2,
    avgVolume: 55_000_000,
    profitMargin: 0.24,
    revenueGrowth: 0.05,
    week52High: 260.1,
    week52Low: 164.08,
    stale: false,
  };
}
