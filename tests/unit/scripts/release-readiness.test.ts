import { readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  bumpSemver,
  parseReleaseArgs,
  prepareReleaseCandidate,
} from "../../../scripts/release-lib.mjs";

const root = process.cwd();

function read(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

describe("release candidate preparation", () => {
  function preparation(branch = "release/next", clean = true, head = "main-tip") {
    const effects: string[] = [];
    const deps = {
      readVersion: () => "1.2.3",
      isWorkingTreeClean: () => clean,
      currentBranch: () => branch,
      fetchOriginMain: () => 0,
      headSha: () => head,
      originMainSha: () => "main-tip",
      tagExists: () => false,
      runBump: (bump: string) => {
        effects.push(`bump:${bump}`);
        return 0;
      },
      markChangelogReleased: (version: string) => effects.push(`changelog:${version}`),
      commitCandidate: (version: string) => {
        effects.push(`commit:${version}`);
        return 0;
      },
    };
    return { effects, deps };
  }

  it("prepares only the version PR commit and leaves publication to CI", () => {
    const { effects, deps } = preparation();
    expect(prepareReleaseCandidate({ bumpType: "patch", deps })).toBe("1.2.4");
    expect(effects).toEqual(["bump:patch", "changelog:1.2.4", "commit:1.2.4"]);
  });

  it.each([
    ["main", true, "main-tip"],
    ["release/next", false, "main-tip"],
    ["release/next", true, "stale"],
  ])("rejects unsuitable worktrees without mutating anything", (branch, clean, head) => {
    const { effects, deps } = preparation(branch, clean, head);
    expect(() => prepareReleaseCandidate({ bumpType: "patch", deps })).toThrow();
    expect(effects).toEqual([]);
  });

  it.each([false, true])(
    "rejects a bad changelog fragment before bumping (dryRun=%s)",
    (dryRun) => {
      const { effects, deps } = preparation();
      const checked = {
        ...deps,
        checkChangelogFragments: () => {
          throw new Error("Changelog fragment changelog.d/5-empty.md has no entries");
        },
      };
      expect(() => prepareReleaseCandidate({ bumpType: "patch", dryRun, deps: checked })).toThrow(
        /5-empty\.md/,
      );
      expect(effects).toEqual([]);
    },
  );

  it("supports a dry run and rejects old publish flags", () => {
    const { effects, deps } = preparation();
    expect(prepareReleaseCandidate({ bumpType: "minor", dryRun: true, deps })).toBe("1.3.0");
    expect(effects).toEqual([]);
    expect(parseReleaseArgs(["patch", "--dry-run"])).toMatchObject({ ok: true, dryRun: true });
    expect(parseReleaseArgs(["--resume"]).ok).toBe(false);
    expect(parseReleaseArgs(["patch", "--skip-eval-confirm"]).ok).toBe(false);
    expect(bumpSemver("1.2.3", "major")).toBe("2.0.0");
  });
});

describe("release workflow security contract", () => {
  const publishWorkflow = read(".github/workflows/publish.yml");

  it("pins a main dispatch to its commit and protects dry runs from publishing", () => {
    expect(publishWorkflow).toContain("workflow_dispatch:");
    expect(publishWorkflow).not.toContain("  push:");
    expect(publishWorkflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(publishWorkflow).toContain(`ref: \${{ github.sha }}`);
    expect(publishWorkflow).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
    expect(publishWorkflow).toContain("merge-base --is-ancestor HEAD origin/main");
    expect(publishWorkflow).toMatch(/publish:\n[\s\S]*?default: false/);
    expect(publishWorkflow).toMatch(/Publish exact verified tarball to npm\n +if: inputs.publish/);
    expect(publishWorkflow).toMatch(/Create GitHub Release\n +if: inputs.publish/);
    expect(publishWorkflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(publishWorkflow).toContain("environment: release");
    expect(publishWorkflow).toContain("id-token: write");
    expect(publishWorkflow).not.toContain("actions/download-artifact");
  });

  it("checks live access before the full gate and keeps judging outside publication", () => {
    const [publish, advisory] = publishWorkflow.split("\n  advisory:");
    const preflight = publish.indexOf("node scripts/release-preflight.mjs");
    const install = publish.indexOf("npm ci");
    const smoke = publish.indexOf("npm run test:providers:release");
    const gate = publish.indexOf("npm run release:check");
    const evals = publish.indexOf("npm run eval -- release");
    expect(preflight).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(preflight);
    expect(smoke).toBeGreaterThan(install);
    expect(gate).toBeGreaterThan(smoke);
    expect(evals).toBeGreaterThan(gate);
    expect(publish.slice(gate, evals)).not.toContain("secrets.");
    expect(publish).not.toContain("OPENAI_API_KEY");
    expect(advisory).toContain("competitive:frozen");
    expect(advisory).toContain("continue-on-error: true");
    expect(advisory).not.toContain("contents: write");
    expect(advisory).not.toContain("id-token: write");
    expect(publish).not.toContain("needs:");
  });

  it("prepares one release tarball and verifies it in the publish step", () => {
    const pkg = pkgScripts();
    expect(pkg["release:package:prepare"]).toBe(
      "node scripts/release-package.mjs prepare --out validation-output/release-package",
    );
    expect(JSON.parse(read("scripts/test-gate-policy.json")).release).toContain(
      "release:package:prepare",
    );
    expect(publishWorkflow).not.toContain("prepare --out");
    const upload = publishWorkflow.indexOf("actions/upload-artifact@v7");
    const verify = publishWorkflow.indexOf("verify --dir");
    const publish = publishWorkflow.indexOf('npm publish "$tarball"');
    expect(verify).toBeGreaterThan(upload);
    expect(publish).toBeGreaterThan(verify);
    expect(publishWorkflow.slice(verify, publish)).not.toContain("- name:");
    expect(publishWorkflow).toContain("package-proof.json");
    expect(publishWorkflow).toContain("--ignore-scripts");
    expect(publishWorkflow).toContain("--provenance");
    const remoteTag = publishWorkflow.indexOf("git ls-remote origin", verify);
    expect(remoteTag).toBeGreaterThan(verify);
    expect(remoteTag).toBeLessThan(publish);
    const tag = publishWorkflow.indexOf('git push origin "HEAD:refs/tags/$tag"');
    expect(tag).toBeGreaterThan(publish);
    expect(publishWorkflow.indexOf("gh release create")).toBeGreaterThan(tag);
  });

  it("uploads bounded release evidence always without masking an earlier failure", () => {
    expect(publishWorkflow).toContain("actions/upload-artifact@v7");
    expect(publishWorkflow).toContain("if: always()");
    expect(publishWorkflow).toContain("if-no-files-found: warn");
    expect(publishWorkflow).not.toContain("if-no-files-found: error");
    for (const artifact of [
      "validation-output/release-evals/**/release-eval-startup.json",
      "validation-output/release-evals/**/release-evidence.json",
      "validation-output/release-evals/**/release-eval-summary.json",
      "validation-output/release-evals/**/release-eval-incomplete.json",
      "validation-output/release-evals/**/attempts.jsonl",
      "validation-output/release-package/package-proof.json",
      "validation-output/release-package/*.tgz",
      "validation-output/provider-release/**/summary.json",
      "validation-output/gates/*.json",
      "validation-output/release-summary/**/summary.json",
      "validation-output/release-summary/**/summary.md",
      "coverage/coverage-summary.json",
    ]) {
      expect(publishWorkflow, artifact).toContain(artifact);
    }
    expect(publishWorkflow).not.toContain("\n            coverage-summary.json");
    // The upload step's own paths must not include raw completion files or
    // reporter traces (the workflow comment may name what is excluded).
    const uploadStart = publishWorkflow.indexOf("- name: Upload release evidence");
    const uploadEnd = publishWorkflow.indexOf("- name:", uploadStart + 1);
    const uploadStep = publishWorkflow.slice(uploadStart, uploadEnd);
    expect(uploadStep).not.toContain(".completion.json");
    expect(uploadStep).not.toMatch(/reporter/i);
  });

  it("matches the artifact globs against the real generated report path shapes", () => {
    const generated = [
      "validation-output/release-evals/v2/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/2026-09-24T18-00-00-000Z-1/release-eval-startup.json",
      "validation-output/release-evals/v2/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/2026-09-24T18-00-00-000Z-1/release-evidence.json",
      "validation-output/release-evals/v2/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/2026-09-24T18-00-00-000Z-1/release-eval-summary.json",
      "validation-output/release-evals/v2/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/2026-09-24T18-00-00-000Z-1/release-eval-incomplete.json",
      "validation-output/release-evals/v2/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/2026-09-24T18-00-00-000Z-1/attempts.jsonl",
      "validation-output/release-package/package-proof.json",
      "validation-output/release-package/opencandle-0.15.0.tgz",
      "validation-output/provider-release/2026-09-24T18-00-00-000Z-1/summary.json",
      "validation-output/gates/2026-09-24T18-51-51-864Z-1.json",
      "validation-output/release-summary/2026-09-24T18-00-00-000Z-1/summary.json",
      "validation-output/release-summary/2026-09-24T18-00-00-000Z-1/summary.md",
      "coverage/coverage-summary.json",
    ];
    const patterns = [
      "validation-output/release-evals/**/release-eval-startup.json",
      "validation-output/release-evals/**/release-evidence.json",
      "validation-output/release-evals/**/release-eval-summary.json",
      "validation-output/release-evals/**/release-eval-incomplete.json",
      "validation-output/release-evals/**/attempts.jsonl",
      "validation-output/release-package/package-proof.json",
      "validation-output/release-package/*.tgz",
      "validation-output/provider-release/**/summary.json",
      "validation-output/gates/*.json",
      "validation-output/release-summary/**/summary.json",
      "validation-output/release-summary/**/summary.md",
      "coverage/coverage-summary.json",
    ];
    for (const pattern of patterns) {
      expect(publishWorkflow, pattern).toContain(pattern);
      expect(
        generated.some((file) => matchesGlob(file, pattern)),
        `${pattern} should match a generated report path`,
      ).toBe(true);
    }
  });
});

// Split a workflow into its top-level jobs (two-space indented keys under
// `jobs:`). Enough structure to tie each assertion to one job without a YAML
// dependency.
function workflowJobs(workflow: string): Map<string, string> {
  const jobs = new Map<string, string>();
  const body = workflow.slice(workflow.indexOf("\njobs:\n") + "\njobs:\n".length);
  let current: string | null = null;
  for (const line of body.split("\n")) {
    const header = /^ {2}([\w-]+):\s*$/.exec(line);
    if (header) {
      current = header[1];
      jobs.set(current, "");
    } else if (current) {
      jobs.set(current, `${jobs.get(current)}${line}\n`);
    }
  }
  return jobs;
}

describe("CI workflow contract", () => {
  const ciWorkflow = read(".github/workflows/ci.yml");
  const jobs = workflowJobs(ciWorkflow);
  const policy = JSON.parse(read("scripts/test-gate-policy.json")) as {
    ci: Record<string, string[]>;
  };
  const shardJobs = Object.keys(policy.ci ?? {}).map((shard) => {
    const runners = [...jobs].filter(([, job]) =>
      job.includes(`node scripts/test-gate.mjs ci:${shard}\n`),
    );
    return { shard, runners };
  });

  it("keeps the supported-runtime matrix on Node 22 and 26 with packed proof", () => {
    const matrix = jobs.get("test") ?? "";
    expect(matrix).toContain('node-version: ["22.22.2", "26.x"]');
    expect(matrix).toContain("npm run test:packed-install");
    expect(matrix).toContain("node dist/cli.js --version");
    expect(matrix).not.toContain("test-gate.mjs");
  });

  it("runs every CI shard of the gate policy in exactly one Node 24 job", () => {
    expect(shardJobs.length).toBeGreaterThan(1);
    for (const { shard, runners } of shardJobs) {
      expect(
        runners.map(([name]) => name),
        `ci:${shard}`,
      ).toHaveLength(1);
      const [, job] = runners[0];
      expect(job, `ci:${shard} runtime`).toContain("node-version: 24.x");
      expect(job, `ci:${shard} check name`).toMatch(/(^|\n) {4}name: test \(24\.x\) [a-z]+\n/);
    }
    // The single-job full gate is gone from CI; the shards replace it.
    expect(ciWorkflow).not.toContain("npm run gates:full");
  });

  it("installs Chromium (with a cached download) for every shard that drives a browser", () => {
    for (const shard of ["unit", "browser", "package"]) {
      const [, job] = shardJobs.find((entry) => entry.shard === shard)?.runners[0] ?? [];
      expect(job, `ci:${shard}`).toContain("uses: ./.github/actions/setup-chromium");
    }
    const action = read(".github/actions/setup-chromium/action.yml");
    expect(action).toContain("actions/cache@v6");
    expect(action).toContain("~/.cache/ms-playwright");
    expect(action).toContain("npx playwright-core install --with-deps chromium");
  });

  it("keeps packed install and CLI boot proof on Node 24", () => {
    const node24 = [...jobs.values()].filter((job) => job.includes("node-version: 24.x"));
    const packed = node24.filter((job) => job.includes("npm run test:packed-install"));
    expect(packed).toHaveLength(1);
    expect(packed[0]).toContain("node dist/cli.js --version");
  });

  it("merges both coverage lanes after they pass and uploads one coverage artifact", () => {
    const [, coverage] = shardJobs.find((entry) => entry.shard === "coverage")?.runners[0] ?? [];
    expect(coverage).toBeDefined();
    const [unitName] = shardJobs.find((entry) => entry.shard === "unit")?.runners[0] ?? [];
    const [browserName] = shardJobs.find((entry) => entry.shard === "browser")?.runners[0] ?? [];
    expect(coverage).toContain(`needs: [${unitName}, ${browserName}]`);
    expect(coverage).toContain("actions/download-artifact@v8");
    expect(coverage).toContain("name: coverage-unit");
    expect(coverage).toContain("name: coverage-browser");
    expect(coverage).toMatch(/name: coverage\n/);
    expect(coverage).toContain("coverage/coverage-summary.json");
    expect(coverage).toContain("validation-output/gates/*.json");
    expect(coverage).toContain("if-no-files-found: error");
    expect(ciWorkflow).not.toContain("\n            coverage-summary.json");
  });

  it("uploads every shard's gate report even when the shard fails", () => {
    for (const { shard, runners } of shardJobs) {
      const [, job] = runners[0];
      const upload = job.slice(job.indexOf("actions/upload-artifact@v7") - 200);
      expect(upload, `ci:${shard}`).toContain("if: always()");
      expect(upload, `ci:${shard}`).toContain("validation-output/gates/*.json");
      expect(upload, `ci:${shard}`).toContain("if-no-files-found: error");
    }
  });

  it("does not skip infrastructure failures", () => {
    expect(ciWorkflow).not.toContain("continue-on-error");
  });
});

describe("package scripts", () => {
  const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };

  it("dispatches gates, gates:full, and release:check through the shared gate runner", () => {
    expect(pkg.scripts.gates).toBe("node scripts/test-gate.mjs core");
    expect(pkg.scripts["gates:full"]).toBe("node scripts/test-gate.mjs full");
    expect(pkg.scripts["release:check"]).toBe("node scripts/test-gate.mjs release");
    expect(pkg.scripts.prepublishOnly).toBe("npm run release:check");
    expect(pkg.scripts["publish:dry"]).toContain("npm run release:check");
  });
});

describe("preserved release-readiness contracts", () => {
  it("loads .env before GUI and monitor command handlers read process env", () => {
    const cliMain = read("src/cli-main.ts");

    expect(cliMain.indexOf("loadEnv();")).toBeLessThan(
      cliMain.indexOf("await handleGuiCommand(rawArgs, cwd)"),
    );
    expect(cliMain.indexOf("loadEnv();")).toBeLessThan(
      cliMain.indexOf("await handleMonitorCommand(rawArgs, cwd)"),
    );
  });

  it("keeps package-content validation machine-readable and denylist based", () => {
    const packageCheck = read("scripts/check-package-contents.mjs");

    expect(pkgScripts()["package:contents:check"]).toBe("node scripts/check-package-contents.mjs");
    expect(packageCheck).toContain("--dry-run");
    expect(packageCheck).toContain("--json");
    expect(packageCheck).not.toContain("--ignore-scripts");
    expect(packageCheck).toContain("deniedDirectorySegments");
    expect(packageCheck).toContain('"docs"');
    expect(packageCheck).toContain('"src"');
    expect(packageCheck).toContain('".agents"');
    expect(packageCheck).toContain('"graphify-out"');
    expect(packageCheck).toContain('"dist/gui/server/server.js"');
  });

  it("builds published runtime artifacts without source maps", () => {
    const tsconfig = read("tsconfig.json");
    const guiServerBuild = read("scripts/build-gui-server.mjs");

    expect(tsconfig).toContain('"sourceMap": false');
    expect(guiServerBuild).not.toContain('"--sourceMap"');
  });

  it("rejects denied package artifacts below published runtime directories", async () => {
    const { isDeniedPackagePath, parsePackDryRunJson } = (await import(
      pathToFileURL(join(root, "scripts/check-package-contents.mjs")).href
    )) as {
      isDeniedPackagePath: (path: string) => boolean;
      parsePackDryRunJson: (output: string) => unknown;
    };

    expect(isDeniedPackagePath("fixtures/provider/quote.json")).toBe(true);
    expect(isDeniedPackagePath("src/providers/yahoo/fixtures/quote.json")).toBe(true);
    expect(isDeniedPackagePath("src/tools/market/tests/quote.test.ts")).toBe(true);
    expect(isDeniedPackagePath("src/providers/yahoo-finance.ts")).toBe(true);
    expect(isDeniedPackagePath("gui/server/server.ts")).toBe(true);
    expect(isDeniedPackagePath("gui/shared/chat-events.ts")).toBe(true);
    expect(isDeniedPackagePath("gui/server/.env.local")).toBe(true);
    expect(isDeniedPackagePath("website/dist/index.html")).toBe(true);
    expect(isDeniedPackagePath("changelog.d/407-gui-server-crash.md")).toBe(true);
    expect(isDeniedPackagePath("dist/providers/yahoo-finance.js")).toBe(false);
    expect(isDeniedPackagePath("dist/gui/server/server.js")).toBe(false);
    expect(
      parsePackDryRunJson('> opencandle@0.7.0 prepare\n[{"files":[{"path":"dist/cli.js"}]}]'),
    ).toEqual([{ files: [{ path: "dist/cli.js" }] }]);
  });

  it("rewrites llms-full markdown links to absolute public URLs", () => {
    const websiteBuild = read("website/scripts/prerender.jsx");

    expect(websiteBuild).toContain("function rewriteMarkdownLinksForSite");
    expect(websiteBuild).toContain("rewriteMarkdownLinksForSite(page.body, page)");
    expect(websiteBuild).toContain("AGENTS.md");
  });

  it("adds dependency update automation and code ownership for sensitive surfaces", () => {
    const dependabot = read(".github/dependabot.yml");
    const codeowners = read(".github/CODEOWNERS");

    expect(dependabot).toContain("package-ecosystem: npm");
    expect(dependabot).toContain("package-ecosystem: github-actions");
    expect(dependabot).toContain('"@earendil-works/pi-*"');
    expect(codeowners).toContain("/.github/ @Kahtaf");
    expect(codeowners).toContain("/src/pi/ @Kahtaf");
    expect(codeowners).toContain("/src/providers/ @Kahtaf");
    expect(codeowners).toContain("/src/prompts/ @Kahtaf");
  });
});

function pkgScripts(): Record<string, string> {
  return (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
}
