import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCompetitiveUsageSidecar,
  buildUsageSidecar,
  type EvalUsage,
  mergeUsageFragments,
  NOT_MEASURED,
  parseUsageSidecar,
  routerCallsEntry,
  sumUsage,
  usageFromPiUsages,
  usageFromSessionStats,
  usageSidecarPath,
  writeUsageFragment,
  writeUsageSidecar,
} from "../../evals/usage.js";
import { readSuiteUsage } from "../../scripts/release-eval-evidence.js";

function piUsage(input: number, output: number, cost: number): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

function usage(input: number, output: number, costUsd: number): EvalUsage {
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("usage aggregation", () => {
  it("sums only measured records and stays unmeasured when none were", () => {
    expect(sumUsage([usage(100, 10, 0.5), NOT_MEASURED, usage(50, 5, 0.25)])).toEqual(
      usage(150, 15, 0.75),
    );
    expect(sumUsage([NOT_MEASURED])).toEqual(NOT_MEASURED);
    expect(sumUsage([])).toEqual(NOT_MEASURED);
  });

  it("reads pi-ai response usage, cache tokens and catalog cost included", () => {
    const piUsage = {
      input: 800,
      output: 60,
      cacheRead: 200,
      cacheWrite: 40,
      totalTokens: 1_100,
      cost: { input: 0.001, output: 0.002, cacheRead: 0.0001, cacheWrite: 0.0002, total: 0.0033 },
    };
    expect(usageFromPiUsages([piUsage, piUsage])).toEqual({
      measured: true,
      inputTokens: 1_600,
      outputTokens: 120,
      cacheRead: 400,
      cacheWrite: 80,
      totalTokens: 2_200,
      costUsd: 0.0066,
    });
  });

  it("measures a session only when it recorded usage", () => {
    const idle = {
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    };
    expect(usageFromSessionStats(idle)).toEqual(NOT_MEASURED);
    expect(
      usageFromSessionStats({ ...idle, tokens: { ...idle.tokens, input: 10, total: 10 } }).measured,
    ).toBe(true);
  });

  it("measures a router-live fixture only when a router response came back", () => {
    expect(routerCallsEntry("027.json", [])).toEqual({
      id: "027.json",
      usage: NOT_MEASURED,
      router: NOT_MEASURED,
    });
    const reported = routerCallsEntry("001.json", [piUsage(900, 100, 0.001)]);
    expect(reported.usage).toEqual(usage(900, 100, 0.001));
    expect(reported.router).toEqual(reported.usage);
  });

  it("totals a suite's cases and other calls, and its router share", () => {
    const sidecar = buildUsageSidecar(
      "product",
      [
        { id: "a", usage: usage(1_000, 100, 0.01), router: usage(200, 20, 0.002) },
        { id: "b", usage: NOT_MEASURED },
      ],
      {
        other: [{ id: "judge", usage: usage(500, 50, 0.005) }],
        notMeasured: [{ id: "claude", reason: "competitor CLI does not report usage" }],
      },
    );
    expect(sidecar.total).toEqual(usage(1_500, 150, 0.015));
    expect(sidecar.router).toEqual(usage(200, 20, 0.002));
    expect(sidecar.notMeasured).toEqual([
      { id: "claude", reason: "competitor CLI does not report usage" },
    ]);
  });
});

describe("usage sidecar file", () => {
  it("sits beside the completion report as <suite>.usage.json", () => {
    expect(usageSidecarPath("/run/router-live.completion.json")).toBe(
      "/run/router-live.usage.json",
    );
    expect(usageSidecarPath("/run/custom.json")).toBe("/run/custom.json.usage.json");
  });

  it("writes only when a completion path is configured, and round-trips", () => {
    const sidecar = buildUsageSidecar("product", [{ id: "a", usage: usage(10, 1, 0.1) }]);
    expect(writeUsageSidecar(sidecar, {})).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), "oc-usage-sidecar-"));
    dirs.push(dir);
    const path = writeUsageSidecar(sidecar, {
      OPENCANDLE_EVAL_COMPLETION_PATH: join(dir, "product.completion.json"),
    });
    expect(path).toBe(join(dir, "product.usage.json"));
    const read = parseUsageSidecar(
      JSON.parse(readFileSync(join(dir, "product.usage.json"), "utf-8")),
      "product",
    );
    expect(read).toEqual({ sidecar });
  });

  it("logs instead of throwing when the sidecar cannot be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), "oc-usage-sidecar-"));
    dirs.push(dir);
    const blocked = join(dir, "not-a-dir");
    writeFileSync(blocked, "a file where the directory should be");
    const sidecar = buildUsageSidecar("product", []);
    expect(
      writeUsageSidecar(sidecar, {
        OPENCANDLE_EVAL_COMPLETION_PATH: join(blocked, "product.completion.json"),
      }),
    ).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/usage sidecar not written/));
  });

  it("reports a malformed, mismatched or unknown-version sidecar as a problem, never throwing", () => {
    const valid = buildUsageSidecar("product", [{ id: "a", usage: usage(10, 1, 0.1) }]);
    const cases: unknown[] = [
      null,
      [],
      "text",
      { ...valid, version: 2 },
      { ...valid, suite: "cases" },
      { ...valid, cases: [{ id: "a", usage: { ...usage(1, 1, 1), costUsd: -1 } }] },
      { ...valid, cases: [{ id: "", usage: usage(1, 1, 1) }] },
      { ...valid, total: { measured: "yes" } },
      { ...valid, notMeasured: [{ id: "claude" }] },
      { ...valid, router: "lots" },
    ];
    for (const value of cases) {
      const read = parseUsageSidecar(value, "product");
      expect(read, JSON.stringify(value)).toHaveProperty("problem");
    }
  });
});

describe("cases suite usage fragments", () => {
  // Vitest runs each eval file in its own worker, so each file writes a
  // fragment and the evals project's global teardown merges them.
  it("merges every eval file's fragment into one cases sidecar", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-usage-fragments-"));
    dirs.push(dir);
    const env = { OPENCANDLE_EVAL_COMPLETION_PATH: join(dir, "cases.completion.json") };
    expect(writeUsageFragment([{ id: "a", usage: usage(10, 1, 0.1) }], env)).not.toBeNull();
    expect(
      writeUsageFragment(
        [
          { id: "b", usage: usage(20, 2, 0.2), router: usage(5, 1, 0.05) },
          { id: "threw", usage: NOT_MEASURED },
        ],
        env,
      ),
    ).not.toBeNull();

    expect(mergeUsageFragments("cases", env)).toBe(join(dir, "cases.usage.json"));
    const read = readSuiteUsage("cases", env.OPENCANDLE_EVAL_COMPLETION_PATH, (path) =>
      readFileSync(path, "utf-8"),
    );
    expect(read).toMatchObject({
      status: "measured",
      total: { ...usage(30, 3, 0.3), costUsd: expect.closeTo(0.3, 9) },
      router: usage(5, 1, 0.05),
    });
    expect(read.status === "measured" && read.cases.map((entry) => entry.id).sort()).toEqual([
      "a",
      "b",
      "threw",
    ]);
  });

  it("writes nothing without a completion path, and skips an unreadable fragment", () => {
    expect(writeUsageFragment([{ id: "a", usage: usage(1, 1, 1) }], {})).toBeNull();
    expect(mergeUsageFragments("cases", {})).toBeNull();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), "oc-usage-fragments-"));
    dirs.push(dir);
    const env = { OPENCANDLE_EVAL_COMPLETION_PATH: join(dir, "cases.completion.json") };
    const good = writeUsageFragment([{ id: "a", usage: usage(10, 1, 0.1) }], env);
    writeFileSync(join(good as string, "..", "broken.json"), "{oops");
    mergeUsageFragments("cases", env);
    const read = readSuiteUsage("cases", env.OPENCANDLE_EVAL_COMPLETION_PATH, (path) =>
      readFileSync(path, "utf-8"),
    );
    expect(read).toMatchObject({ status: "measured", total: usage(10, 1, 0.1) });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/usage fragment .*broken\.json/));
  });
});

describe("competitive:frozen usage sidecar", () => {
  // Recorded shapes: OpenCandle sessions as Pi's getSessionStats reports
  // them, runner calls as pi-ai responses report usage, and an acpx CLI
  // competitor that reports none.
  it("writes per-prompt OpenCandle usage, runner calls and unmeasured CLIs the release reads back", () => {
    const stats = (input: number, output: number, cost: number) =>
      usageFromSessionStats({
        tokens: { input, output, cacheRead: 0, cacheWrite: 0, total: input + output },
        cost,
      });
    const sidecar = buildCompetitiveUsageSidecar(["frozen-1", "frozen-2", "frozen-3"], {
      openCandle: new Map([
        ["frozen-1", { total: stats(4_000, 300, 0.004), router: usage(500, 50, 0.0005) }],
        ["frozen-2", { total: stats(6_000, 500, 0.006), router: NOT_MEASURED }],
      ]),
      runnerCalls: new Map([["judge", [piUsage(2_000, 150, 0.002), piUsage(1_000, 50, 0.001)]]]),
      cliCompetitors: new Map([["claude", "acpx/claude"]]),
    });
    const dir = mkdtempSync(join(tmpdir(), "oc-usage-competitive-"));
    dirs.push(dir);
    const completionPath = join(dir, "competitive-frozen.completion.json");
    writeUsageSidecar(sidecar, { OPENCANDLE_EVAL_COMPLETION_PATH: completionPath });

    const read = readSuiteUsage("competitive:frozen", completionPath, (path) =>
      readFileSync(path, "utf-8"),
    );
    expect(read).toEqual({
      status: "measured",
      cases: [
        { id: "frozen-1", usage: usage(4_000, 300, 0.004), router: usage(500, 50, 0.0005) },
        { id: "frozen-2", usage: usage(6_000, 500, 0.006), router: NOT_MEASURED },
        { id: "frozen-3", usage: NOT_MEASURED },
      ],
      other: [{ id: "judge", usage: usage(3_000, 200, 0.003) }],
      notMeasured: [
        { id: "competitor:claude", reason: "acpx/claude CLI does not report token usage" },
      ],
      total: { ...usage(13_000, 1_000, 0.013), costUsd: expect.closeTo(0.013, 9) },
      router: usage(500, 50, 0.0005),
    });
  });
});
