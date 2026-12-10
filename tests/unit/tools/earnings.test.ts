import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { earningsTool } from "../../../src/tools/fundamentals/earnings.js";
import tmEarnings from "../../fixtures/alphavantage/TM-earnings.json";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  cache.clear();
  rateLimiter.configure("alphavantage", 1000, 1000);
  vi.stubEnv("ALPHA_VANTAGE_API_KEY", "av-test-key");
  globalThis.fetch = vi.fn().mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(tmEarnings), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(symbol: string) {
  const result = await earningsTool.execute(symbol, { symbol });
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  return { text, details: result.details as { currency?: string | null } | null };
}

describe("get_earnings currency labels", () => {
  it("prints a plain US ticker's EPS exactly as before, in dollars", async () => {
    const { text, details } = await run("AAPL");

    expect(text).toBe(
      [
        "AAPL — Quarterly Earnings (last 2 quarters)",
        "2025-09-30 | Reported: $4.97 | Est: $4.62 | Surprise: +7.6%",
        "2025-06-30 | Reported: $4.13 | Est: $4.41 | Surprise: -6.3%",
      ].join("\n"),
    );
    expect(details?.currency).toBe("USD");
  });

  it("keeps dollars for a hyphenated US share class", async () => {
    const { text } = await run("BRK-B");

    expect(text).toContain("2025-09-30 | Reported: $4.97 | Est: $4.62 | Surprise: +7.6%");
    expect(text).not.toContain("EPS currency");
  });

  it("prints bare EPS with a note for a symbol with a non-US exchange suffix", async () => {
    const { text, details } = await run("7203.T");

    expect(text).toContain("2025-09-30 | Reported: 4.97 | Est: 4.62 | Surprise: +7.6%");
    expect(text).toContain("2025-06-30 | Reported: 4.13 | Est: 4.41 | Surprise: -6.3%");
    expect(text).toContain(
      "EPS currency: not stated by Alpha Vantage, so EPS figures carry no currency label.",
    );
    expect(text).not.toContain("$");
    expect(details?.currency).toBeNull();
  });
});
