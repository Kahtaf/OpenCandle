import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildUsageSidecar,
  type EvalUsage,
  NOT_MEASURED,
  parseUsageSidecar,
  sumUsage,
  usageFromPiUsages,
  usageSidecarPath,
  writeUsageSidecar,
} from "../../evals/usage.js";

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
