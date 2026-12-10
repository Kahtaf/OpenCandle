import { describe, expect, it } from "vitest";
import { collectReleaseUsage, renderUsageMarkdown } from "../../scripts/release-usage.mjs";

function usage(input: number, output: number, costUsd: number) {
  return {
    measured: true,
    inputTokens: input,
    outputTokens: output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    costUsd,
  };
}

const NOT_MEASURED = { ...usage(0, 0, 0), measured: false };

const RAW = {
  "router-live": {
    status: "measured",
    cases: [{ id: "001.json", usage: usage(900, 100, 0.001), router: usage(900, 100, 0.001) }],
    other: [],
    notMeasured: [],
    total: usage(900, 100, 0.001),
    router: usage(900, 100, 0.001),
  },
  cases: { status: "not_measured", reason: "no usage sidecar" },
  product: {
    status: "measured",
    cases: [
      { id: "quote-check", usage: usage(12_000, 800, 0.0123), router: usage(1_000, 100, 0.001) },
      { id: "threw", usage: NOT_MEASURED },
    ],
    other: [],
    notMeasured: [],
    total: usage(12_000, 800, 0.0123),
    router: usage(1_000, 100, 0.001),
  },
  "competitive:frozen": {
    status: "measured",
    cases: [{ id: "frozen-1", usage: usage(5_000, 400, 0.005) }],
    other: [{ id: "judge", usage: usage(2_000, 200, 0.002) }],
    notMeasured: [
      { id: "competitor:claude", reason: "acpx/claude CLI does not report token usage" },
    ],
    total: usage(7_000, 600, 0.007),
  },
};

describe("collectReleaseUsage", () => {
  it("keeps per-suite totals and per-case usage for every required suite", () => {
    const collected = collectReleaseUsage(RAW);
    expect(Object.keys(collected)).toEqual([
      "router-live",
      "cases",
      "product",
      "competitive:frozen",
    ]);
    expect(collected.product).toMatchObject({
      status: "measured",
      total: usage(12_000, 800, 0.0123),
      cases: [
        { id: "quote-check", usage: usage(12_000, 800, 0.0123) },
        { id: "threw", usage: NOT_MEASURED },
      ],
    });
    expect(collected.cases).toEqual({ status: "not_measured", reason: "no usage sidecar" });
    expect(collected["competitive:frozen"]).toMatchObject({
      notMeasured: [{ id: "competitor:claude" }],
    });
  });

  it("shows a missing usage record as not measured and a malformed one as invalid, never throwing", () => {
    expect(collectReleaseUsage(undefined).product).toEqual({
      status: "not_measured",
      reason: "no usage recorded",
    });
    const malformed = collectReleaseUsage({
      ...RAW,
      product: { status: "measured", total: { measured: true, costUsd: "free" } },
      cases: "oops",
      "router-live": {
        status: "measured",
        cases: [{ id: "x".repeat(600), usage: usage(1, 1, 1) }],
      },
    });
    expect(malformed.product).toEqual({ status: "invalid", reason: "malformed usage record" });
    expect(malformed.cases).toEqual({ status: "invalid", reason: "malformed usage record" });
    expect(malformed["router-live"].status).toBe("invalid");
    expect(collectReleaseUsage("nope").product.status).toBe("not_measured");
  });

  it("rejects a negative count anywhere in a suite's usage", () => {
    const negative = { ...usage(1, 1, 0.1), outputTokens: -5 };
    const collected = collectReleaseUsage({
      ...RAW,
      product: { ...RAW.product, total: negative },
      "router-live": {
        ...RAW["router-live"],
        cases: [{ id: "001.json", usage: usage(1, 1, 0.1), router: { ...negative } }],
      },
      "competitive:frozen": {
        ...RAW["competitive:frozen"],
        other: [{ id: "judge", usage: negative }],
      },
    });
    expect(collected.product).toEqual({ status: "invalid", reason: "malformed usage record" });
    expect(collected["router-live"]).toEqual({
      status: "invalid",
      reason: "malformed usage record",
    });
    expect(collected["competitive:frozen"]).toEqual({
      status: "invalid",
      reason: "malformed usage record",
    });
  });

  it("does not carry fields or reasons it does not know", () => {
    const collected = collectReleaseUsage({
      ...RAW,
      cases: { status: "not_measured", reason: "r".repeat(1_000), apiKey: "leak" },
    });
    expect(JSON.stringify(collected)).not.toContain("leak");
    expect(collected.cases).toEqual({ status: "invalid", reason: "malformed usage record" });
  });
});

describe("renderUsageMarkdown", () => {
  it("renders a descriptive suite table and per-case tables for product and competitive", () => {
    const markdown = renderUsageMarkdown(collectReleaseUsage(RAW)).join("\n");
    expect(markdown).toContain("## Usage and cost");
    expect(markdown).toMatch(/never gates/i);
    expect(markdown).toContain(
      "| router-live | measured (1/1 cases) | 900 | 100 | 0 | 0 | 1,000 | $0.0010 | $0.0010 |",
    );
    expect(markdown).toContain(
      "| cases | not measured: no usage sidecar | – | – | – | – | – | – | – |",
    );
    expect(markdown).toContain(
      "| product | measured (1/2 cases) | 12,000 | 800 | 0 | 0 | 12,800 | $0.0123 | $0.0010 |",
    );
    expect(markdown).toContain("### product per case");
    expect(markdown).toContain("| quote-check | 12,800 | $0.0123 | $0.0010 |");
    expect(markdown).toContain("| threw | not measured | – | – |");
    expect(markdown).toContain("### competitive:frozen per case");
    expect(markdown).toContain("| judge (outside cases) | 2,200 | $0.0020 | – |");
    expect(markdown).toContain(
      "- competitor:claude: not measured (acpx/claude CLI does not report token usage)",
    );
    expect(markdown).not.toContain("### router-live per case");
  });

  // Every product case threw: the sidecar exists but recorded no usage.
  it("shows a suite that recorded no usage as not measured, never as zero cost", () => {
    const markdown = renderUsageMarkdown(
      collectReleaseUsage({
        ...RAW,
        product: {
          status: "measured",
          cases: [
            { id: "threw-1", usage: NOT_MEASURED },
            { id: "threw-2", usage: NOT_MEASURED },
          ],
          other: [],
          notMeasured: [],
          total: NOT_MEASURED,
          router: NOT_MEASURED,
        },
      }),
    ).join("\n");
    expect(markdown).toContain(
      "| product | not measured: no case recorded usage (0/2 cases) | – | – | – | – | – | – | – |",
    );
    expect(markdown).not.toContain("$0.0000");
    expect(markdown).toContain("| threw-1 | not measured | – | – |");
  });

  it("shows an unmeasured router share as a dash, not $0", () => {
    const markdown = renderUsageMarkdown(
      collectReleaseUsage({
        ...RAW,
        product: {
          ...RAW.product,
          cases: [{ id: "quote-check", usage: usage(12_000, 800, 0.0123), router: NOT_MEASURED }],
          router: NOT_MEASURED,
        },
      }),
    ).join("\n");
    expect(markdown).toContain(
      "| product | measured (1/1 cases) | 12,000 | 800 | 0 | 0 | 12,800 | $0.0123 | – |",
    );
    expect(markdown).toContain("| quote-check | 12,800 | $0.0123 | – |");
  });

  it("escapes table-breaking characters in case ids", () => {
    const markdown = renderUsageMarkdown(
      collectReleaseUsage({
        ...RAW,
        product: {
          ...RAW.product,
          cases: [{ id: "a|b\nc", usage: usage(1, 1, 0.1) }],
        },
      }),
    ).join("\n");
    expect(markdown).toContain("| a\\|b c | 2 | $0.1000 | – |");
  });
});
