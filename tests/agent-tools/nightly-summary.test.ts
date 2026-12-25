import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("nightly canary summary", () => {
  it("claims only the checks its own job runs", () => {
    const workflow = readFileSync(resolve(".github/workflows/nightly.yml"), "utf8");
    const canary = workflow.slice(workflow.indexOf("  canary:"), workflow.indexOf("  flake-lane:"));

    // The live provider step blocks the job, so a later summary may say it passed.
    expect(canary).toContain("run: npm run test:e2e:providers");
    expect(canary).toContain("the blocking provider checks still passed");
    // Unit tests run only in the advisory flake lane, which this job never sees.
    expect(canary).not.toMatch(/npm (run )?test\s/);
    expect(canary).not.toMatch(/test gates/);
  });
});
