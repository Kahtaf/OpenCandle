import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { agentToolToPiTool } from "../../../src/pi/tool-adapter-core.js";
import { companyOverviewTool } from "../../../src/tools/fundamentals/company-overview.js";
import { fredDataTool } from "../../../src/tools/macro/fred-data.js";
import rateLimitFixture from "../../fixtures/alphavantage/rate-limit.json";
import rateLimitKeyEchoFixture from "../../fixtures/alphavantage/rate-limit-key-echo.json";

// Fake keys only. The Alpha Vantage fixture echoes the middle of FAKE_AV_KEY.
const FAKE_AV_KEY = "TESTKEY1234567890ABCD";
const FAKE_FRED_KEY = "FAKEFREDKEY0123456789";

/** Every run of 6 characters from the key: none may reach tool output. */
function keyFragments(key: string): string[] {
  return Array.from({ length: key.length - 5 }, (_, index) => key.slice(index, index + 6));
}

function expectNoKeyMaterial(output: unknown, key: string): void {
  const serialized = JSON.stringify(output).toLowerCase();
  for (const fragment of keyFragments(key)) {
    expect(serialized).not.toContain(fragment.toLowerCase());
  }
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

const ctx = {} as never;

describe("provider error text in tool output", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    cache.clear();
    resetConfigCache();
    rateLimiter.configure("alphavantage", 5, 0.083);
    vi.stubEnv("ALPHA_VANTAGE_API_KEY", FAKE_AV_KEY);
    vi.stubEnv("FRED_API_KEY", FAKE_FRED_KEY);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetConfigCache();
    vi.restoreAllMocks();
  });

  it("drops the key fragment that an Alpha Vantage rate-limit message echoes", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve(rateLimitKeyEchoFixture) });

    const result = await agentToolToPiTool(companyOverviewTool).execute(
      "call-1",
      { symbol: "AAPL" },
      undefined,
      undefined,
      ctx,
    );

    const text = textOf(result);
    expect(text).toContain("Alpha Vantage rate limited");
    expect(text).toContain("rate limit is 25 requests per day");
    expectNoKeyMaterial(result, FAKE_AV_KEY);
  });

  it("drops the key from a fetch failure that quotes the request URL", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(
        new TypeError(
          `Failed to parse URL from https://api.stlouisfed.org/fred/series?series_id=CPIAUCSL&api_key=${FAKE_FRED_KEY}&file_type=json`,
        ),
      );

    const result = await agentToolToPiTool(fredDataTool).execute(
      "call-2",
      { series_id: "CPIAUCSL" },
      undefined,
      undefined,
      ctx,
    );

    const text = textOf(result);
    expect(text).toContain("FRED data unavailable for CPIAUCSL");
    expect(text).toContain("Failed to parse URL from https://api.stlouisfed.org/fred/series");
    expectNoKeyMaterial(result, FAKE_FRED_KEY);
  });

  it("keeps provider error text that holds no secret unchanged", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve(rateLimitFixture) });

    const result = await agentToolToPiTool(companyOverviewTool).execute(
      "call-3",
      { symbol: "AAPL" },
      undefined,
      undefined,
      ctx,
    );

    expect(textOf(result)).toBe(
      "⚠ Company overview unavailable for AAPL (Alpha Vantage rate limited: Thank you for using Alpha Vantage! Our standard API rate limit is 25 requests per day.). Analysis will proceed without fundamentals.",
    );
  });
});
