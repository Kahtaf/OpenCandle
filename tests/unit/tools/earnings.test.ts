import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { earningsTool } from "../../../src/tools/fundamentals/earnings.js";
import tmEarnings from "../../fixtures/alphavantage/TM-earnings.json";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  cache.clear();
  vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(tmEarnings), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("get_earnings currency labels", () => {
  it("prints EPS without a currency, because Alpha Vantage earnings state none", async () => {
    // TM is a Tokyo-reported ADR: its EPS may be per ADR in dollars or per share in yen.
    const result = await earningsTool.execute("tm", { symbol: "TM" });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";

    expect(text).toContain("2025-09-30 | Reported: 4.97 | Est: 4.62 | Surprise: +7.6%");
    expect(text).toContain("2025-06-30 | Reported: 4.13 | Est: 4.41 | Surprise: -6.3%");
    expect(text).toContain(
      "EPS currency: not stated by Alpha Vantage, so EPS figures carry no currency label.",
    );
    expect(text).not.toContain("$");
  });
});
