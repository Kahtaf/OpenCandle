import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  appendRunIndexEntry,
  diffRunReports,
  resolveChildExitCode,
  resolveEvalCommand,
} from "../../scripts/run-evals-table.js";

describe("eval front door dispatch table", () => {
  it("resolves suite ids to the delegated command without reimplementing suite logic", () => {
    expect(resolveEvalCommand("cases", [])).toMatchObject({
      command: "vitest",
      args: ["run", "--project", "evals"],
      env: { OPENCANDLE_RUN_PAID_EVALS: "1" },
    });
    expect(resolveEvalCommand("product", [])).toMatchObject({
      command: "tsx",
      args: ["tests/scripts/run-product-evals.ts"],
    });
    expect(resolveEvalCommand("competitive:frozen", [])).toMatchObject({
      command: "tsx",
      args: ["tests/scripts/run-competitive-finance-eval.ts"],
      env: { OPENCANDLE_COMPETITIVE_PANEL: "frozen" },
    });
    expect(resolveEvalCommand("router-live", [])).toMatchObject({
      command: "tsx",
      args: ["tests/scripts/run-live-router-eval.ts"],
    });
  });

  it("leaves the paid eval project out of a bare vitest run", async () => {
    const projects = async () => {
      vi.resetModules();
      const { default: config } = await import("../../../vitest.config.js");
      return JSON.stringify(config.test?.projects);
    };
    expect(await projects()).not.toContain("tests/evals");
    for (const [name, value] of Object.entries(resolveEvalCommand("cases", []).env)) {
      vi.stubEnv(name, value);
    }
    expect(await projects()).toContain("tests/evals");
  });

  it("prints the known suite list when an unknown suite is requested", () => {
    expect(() => resolveEvalCommand("missing", [])).toThrow(
      /Unknown eval suite "missing".*cases.*product.*release/s,
    );
  });

  // An ignored filter would run the full paid suite.
  it.each([
    ["product", ["--limit", "abc"]],
    ["product", ["--limit"]],
    ["product", ["--cases", "foo"]],
    ["product", ["foo"]],
    ["cases", ["--tier", "usualy"]],
    ["competitive:frozen", ["--count", "1"]],
  ])("refuses a mistyped filter for %s: %j", (suite, argv) => {
    expect(() => resolveEvalCommand(suite, argv)).toThrow(/option|argument|accept/i);
  });

  it("maps front-door options to existing env flags", () => {
    expect(resolveEvalCommand("cases", ["--tier", "usually"]).env).toEqual({
      OPENCANDLE_RUN_PAID_EVALS: "1",
      EVAL_TIER: "usually",
    });
    expect(resolveEvalCommand("cases", ["--known-fail", "e1"]).env).toEqual({
      OPENCANDLE_RUN_PAID_EVALS: "1",
      EVAL_TIER: "usually",
      OPENCANDLE_LIVE_MULTI_TURN_EVAL: "1",
      OPENCANDLE_RUN_KNOWN_FAIL_EVALS: "1",
    });
    expect(resolveEvalCommand("cases", ["--known-fail", "e2"]).env).toEqual({
      OPENCANDLE_RUN_PAID_EVALS: "1",
      EVAL_TIER: "usually",
      OPENCANDLE_EVAL_KNOWN_FAIL_E2: "1",
    });
    expect(
      resolveEvalCommand("product", [
        "--case",
        "portfolio-1",
        "--family",
        "portfolio",
        "--include-opt-in",
        "--limit=2",
      ]).env,
    ).toEqual({
      PRODUCT_EVAL_CASE: "portfolio-1",
      PRODUCT_EVAL_FAMILY: "portfolio",
      PRODUCT_EVAL_INCLUDE_OPT_IN: "1",
      PRODUCT_EVAL_LIMIT: "2",
    });
    expect(
      resolveEvalCommand("router-live", ["--provider", "google", "--model", "gemini"]).env,
    ).toEqual({
      OPENCANDLE_ROUTER_PROVIDER: "google",
      OPENCANDLE_ROUTER_MODEL: "gemini",
    });
  });
});

describe("child spawn exit codes", () => {
  it("treats clean, non-zero, signaled, and errored spawn results honestly", () => {
    expect(resolveChildExitCode({ status: 0, signal: null })).toBe(0);
    expect(resolveChildExitCode({ status: 2, signal: null })).toBe(2);
    // spawnSync reports a null status when a child is killed by a signal or
    // times out; that must never be mistaken for a clean exit.
    expect(resolveChildExitCode({ status: null, signal: "SIGTERM" })).toBe(1);
    expect(resolveChildExitCode({ status: null, signal: null })).toBe(1);
    expect(
      resolveChildExitCode({ status: null, signal: null, error: new Error("ETIMEDOUT") }),
    ).toBe(1);
  });

  it("does not mask a contradictory non-null signal behind a zero status", () => {
    expect(resolveChildExitCode({ status: 0, signal: "SIGKILL" })).toBe(1);
  });
});

describe("eval run index", () => {
  it("discovers new reports by directory diff and appends one JSONL index line", () => {
    const cwd = mkdtempSync(join(tmpdir(), "oc-eval-index-"));
    const runsDir = join(cwd, "tests", "evals", "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, "before.json"), "{}\n", "utf-8");
    const before = new Set(["before.json"]);
    writeFileSync(join(runsDir, "after_product-evals.json"), "{}\n", "utf-8");

    const reports = diffRunReports(runsDir, before, cwd);
    appendRunIndexEntry({
      cwd,
      suite: "product",
      startedAt: "2026-07-05T00:00:00.000Z",
      finishedAt: "2026-07-05T00:00:01.000Z",
      exitCode: 0,
      reports,
      argv: ["product"],
    });

    expect(reports).toEqual(["tests/evals/runs/after_product-evals.json"]);
    const [line] = readFileSync(join(runsDir, "index.jsonl"), "utf-8").trim().split("\n");
    expect(JSON.parse(line)).toEqual({
      suite: "product",
      startedAt: "2026-07-05T00:00:00.000Z",
      finishedAt: "2026-07-05T00:00:01.000Z",
      exitCode: 0,
      reports: ["tests/evals/runs/after_product-evals.json"],
      argv: ["product"],
    });
  });
});
