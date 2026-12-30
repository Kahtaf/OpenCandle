import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../support/temp-dir.js";

const nodeBinDir = dirname(process.execPath);

const helperPath = resolve(".agents/skills/autoreview/scripts/autoreview");
const opencandlePromptPath = resolve(".agents/skills/autoreview/references/opencandle-review.md");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** A repo on `main` whose first commit holds `files`. */
function initRepo(files: Record<string, string | Buffer>, repo = tempDir("autoreview-")): string {
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "--quiet");
  git(repo, "checkout", "--quiet", "-B", "main");
  git(repo, "config", "user.name", "Autoreview Test");
  git(repo, "config", "user.email", "autoreview-test@example.com");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "-m", "initial");
  return repo;
}

/** Commits `content` over a tracked file and returns the new commit. */
function commitChange(repo: string, name: string, content: string): string {
  writeFileSync(join(repo, name), content);
  git(repo, "add", name);
  git(repo, "commit", "--quiet", "-m", `change ${name}`);
  return git(repo, "rev-parse", "HEAD");
}

function writeExecutable(path: string, content: string): string {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
  return path;
}

/**
 * Engine stub: runs `body` with the prompt in `stdin`, then reports `findings`, a JavaScript
 * expression that can use what `body` declared. Codex answers through its output file, Claude
 * on stdout.
 */
function writeEngine(path: string, body = "", findings = "[]"): string {
  return writeExecutable(
    path,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const finding = (title, file_path) => ({
  title, body: "Fake finding.", priority: "P2", confidence: 0.9, category: "bug",
  code_location: { file_path, line: 1 },
});
${body}
const findings = ${findings};
const report = JSON.stringify({
  findings,
  overall_correctness: findings.length ? "patch is incorrect" : "patch is correct",
  overall_explanation: "Fake review.",
  overall_confidence: 0.9
});
const outputIndex = args.indexOf("--output-last-message");
if (outputIndex === -1) process.stdout.write(report);
else fs.writeFileSync(args[outputIndex + 1], report);
`,
  );
}

const fakeCodex = (repo: string, body?: string, findings?: string) =>
  writeEngine(join(repo, ".git", "fake-codex.js"), body, findings);

const HEAD_COMMIT = ["--mode", "commit", "--commit", "HEAD"];

function review(repo: string, codex: string, target = HEAD_COMMIT, extra: string[] = [], env = {}) {
  return spawnSync(helperPath, [...target, "--codex-bin", codex, "--no-web-search", ...extra], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

/** Runs a HEAD commit review that also writes its JSON report. */
function reviewToJson(repo: string, codex: string, extra: string[] = []) {
  const jsonPath = join(repo, "review.json");
  const result = review(repo, codex, HEAD_COMMIT, ["--json-output", jsonPath, ...extra]);
  return { result, json: JSON.parse(readFileSync(jsonPath, "utf8")) };
}

/** A bin directory holding only the real git and python3. */
function writeToolShims(bin: string): void {
  mkdirSync(bin);
  for (const tool of ["git", "python3"]) {
    const real = execFileSync("which", [tool], { encoding: "utf8" }).trim();
    writeExecutable(join(bin, tool), `#!/bin/sh\nexec "${real}" "$@"\n`);
  }
}

const VALUE_1 = "export const value = 1;\n";
const VALUE_2 = "export const value = 2;\n";

describe("autoreview helper", () => {
  it("validates findings against files changed by a merge commit", () => {
    const repo = initRepo({ "app.js": VALUE_1 });
    git(repo, "checkout", "--quiet", "-b", "feature");
    commitChange(repo, "app.js", VALUE_2);
    git(repo, "checkout", "--quiet", "main");
    git(repo, "merge", "--quiet", "--no-ff", "feature", "-m", "merge feature");
    const mergeCommit = git(repo, "rev-parse", "HEAD");

    const codex = fakeCodex(repo, "", '[finding("Changed app behavior needs review", "app.js")]');
    const result = review(repo, codex, ["--mode", "commit", "--commit", mergeCommit]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Changed app behavior needs review");
    expect(result.stderr).not.toContain("out-of-scope");
  });

  it("reviews the diff between an explicit base and head commit", () => {
    const repo = initRepo({ "app.js": VALUE_1 });
    const base = git(repo, "rev-parse", "HEAD");
    const middle = commitChange(repo, "app.js", VALUE_2);
    const head = commitChange(repo, "ignored.js", "export const ignored = true;\n");

    const codex = fakeCodex(
      repo,
      `if (!stdin.includes("base: ${base}") || !stdin.includes("head: ${middle}")) {
  throw new Error("range metadata missing from review bundle");
}
if (!stdin.includes("export const value = 2;")) {
  throw new Error("range patch missing changed app.js content");
}
if (stdin.includes("ignored.js")) {
  throw new Error("range bundle included commits after the requested head");
}
if (stdin.includes("origin/main...HEAD")) {
  throw new Error("OpenCandle prompt file contains branch-only review scope");
}`,
      '[finding("Changed app behavior needs review", "app.js")]',
    );
    const result = review(
      repo,
      codex,
      ["--mode", "range", "--base", base, "--head", middle],
      ["--prompt-file", opencandlePromptPath, "--commit", head],
    );

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Changed app behavior needs review");
    expect(result.stderr).not.toContain("out-of-scope");
  });

  it("refuses to resolve a bare-name engine binary that lives inside the repo", () => {
    const dir = tempDir("autoreview-");
    const repo = join(dir, "repo");
    const safeBin = join(dir, "safebin");
    writeToolShims(safeBin);
    initRepo({ "app.js": VALUE_1 }, repo);
    writeExecutable(join(repo, "codex"), "#!/bin/sh\necho hijacked\n");

    const result = spawnSync(helperPath, [...HEAD_COMMIT, "--no-web-search"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${repo}:${safeBin}:/bin:/usr/bin` },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("executable not found: codex");
  });

  it("skips a node_modules/.bin shim and resolves the global engine binary from PATH", () => {
    // Reproduces the real npm bug: `npm run review:pr` prepends node_modules/.bin
    // for the cwd *and every ancestor directory* to PATH (verified: a worktree
    // nested under the main checkout still sees the main checkout's
    // node_modules/.bin). A devDependency (e.g. @agentclientprotocol/codex-acp
    // pulling in an old @openai/codex) can then shadow the user's real global
    // `codex` even when that node_modules/.bin lives outside the reviewed
    // repo/worktree root, so repo-containment alone does not catch it.
    const dir = tempDir("autoreview-");
    const repo = join(dir, "repo");
    // Simulate an ancestor directory's node_modules/.bin (outside the repo
    // root, the way the main checkout's node_modules/.bin sits above a
    // worktree) so this test fails if the fix only checked repo containment.
    const shadowNodeModulesBin = join(dir, "node_modules", ".bin");
    const globalBin = join(dir, "globalbin");
    mkdirSync(shadowNodeModulesBin, { recursive: true });
    writeToolShims(globalBin);
    initRepo({ "app.js": VALUE_1 }, repo);
    writeExecutable(
      join(shadowNodeModulesBin, "codex"),
      "#!/bin/sh\necho 'shadowed node_modules/.bin codex must not run' >&2\nexit 99\n",
    );
    writeEngine(join(globalBin, "codex"));

    const result = spawnSync(helperPath, [...HEAD_COMMIT, "--no-web-search"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${shadowNodeModulesBin}:${globalBin}:${nodeBinDir}:/bin:/usr/bin`,
      },
    });

    expect(result.stderr).not.toContain("shadowed node_modules/.bin codex must not run");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("clean");
  });

  function repoWithUnchangedFile(): string {
    const repo = initRepo({ "app.js": VALUE_1, "other.js": "export const other = 1;\n" });
    commitChange(repo, "app.js", VALUE_2);
    return repo;
  }

  it("keeps out-of-scope findings as advisories in the report and JSON output", () => {
    const repo = repoWithUnchangedFile();
    const codex = fakeCodex(
      repo,
      "",
      `[finding("In-scope app change issue", "app.js"),
  finding("Blast radius risk in unchanged file", "other.js")]`,
    );
    const { result, json } = reviewToJson(repo, codex);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("In-scope app change issue");
    expect(result.stdout).toContain("out-of-scope advisory findings: 1");
    expect(result.stdout).toContain("Blast radius risk in unchanged file");
    expect(json.findings).toHaveLength(1);
    expect(json.out_of_scope_findings).toHaveLength(1);
    expect(json.out_of_scope_findings[0].title).toBe("Blast radius risk in unchanged file");
  });

  it("exits clean but reports the advisory when only out-of-scope findings exist", () => {
    const repo = repoWithUnchangedFile();
    const codex = fakeCodex(
      repo,
      "",
      '[finding("Blast radius risk in unchanged file", "other.js")]',
    );
    const result = review(repo, codex);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("out-of-scope advisory findings: 1");
    expect(result.stdout).toContain("Blast radius risk in unchanged file");
  });

  function repoWithTwoBatches(): string {
    const lines = (name: string) =>
      Array.from({ length: 60 }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");
    const repo = initRepo({ "alpha.js": "", "beta.js": "" });
    writeFileSync(join(repo, "alpha.js"), lines("alpha"));
    writeFileSync(join(repo, "beta.js"), lines("beta"));
    git(repo, "commit", "--quiet", "-am", "grow both files");
    return repo;
  }

  it("splits an over-budget diff into file batches and merges the batch reports", () => {
    const repo = repoWithTwoBatches();
    const codex = fakeCodex(
      repo,
      `const hasAlpha = stdin.includes("export const alpha7 = 7;");
const hasBeta = stdin.includes("export const beta7 = 7;");
if (hasAlpha && hasBeta) {
  throw new Error("batch contained both files despite the batch budget");
}
if (!hasAlpha && !hasBeta) {
  throw new Error("batch contained neither changed file");
}
if (!stdin.includes("Review Batch")) {
  throw new Error("batch preamble missing from prompt");
}
if (!stdin.includes("alpha.js") || !stdin.includes("beta.js")) {
  throw new Error("shared diffstat header missing full changed-file list");
}
const file = hasAlpha ? "alpha.js" : "beta.js";`,
      '[finding("Issue in " + file, file)]',
    );
    const result = review(repo, codex, HEAD_COMMIT, ["--batch-budget", "2500"]);

    expect(result.stderr).not.toContain("engine failed");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("batches: 2");
    expect(result.stdout).toContain("Issue in alpha.js");
    expect(result.stdout).toContain("Issue in beta.js");
  });

  const LOCAL = ["--mode", "local"];

  it("reviews files whose names are not ASCII under their real paths", () => {
    const repo = initRepo({ "naïve.ts": "export const old = 1;\n" });
    writeFileSync(join(repo, "naïve.ts"), "export const changed = 2;\n");
    writeFileSync(join(repo, "é.ts"), "export const untracked = 3;\n");
    const codex = fakeCodex(
      repo,
      `for (const expected of [
  "## Unstaged: naïve.ts", "changed = 2", "## Untracked: é.ts", "untracked = 3",
]) {
  if (!stdin.includes(expected)) throw new Error("bundle is missing " + expected);
}`,
      '[finding("Issue in naïve.ts", "naïve.ts"), finding("Issue in é.ts", "é.ts")]',
    );
    const result = review(repo, codex, LOCAL);

    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Issue in naïve.ts");
    expect(result.stdout).toContain("Issue in é.ts");
    expect(result.stdout).not.toContain("out-of-scope");
    expect(result.status).toBe(1);
  });

  it("warns when an untracked file cannot be read", () => {
    const repo = initRepo({ "app.js": VALUE_1 });
    symlinkSync("missing-target", join(repo, "dangling.js"));
    const result = review(repo, fakeCodex(repo), LOCAL);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/notices[\s\S]*dangling\.js[\s\S]*review coverage is partial/);
  });

  it("reviews a diff that contains text in another encoding", () => {
    const repo = initRepo({ "latin1.txt": Buffer.from("caf\xe9 one\n", "latin1") });
    writeFileSync(join(repo, "latin1.txt"), Buffer.from("caf\xe9 two\n", "latin1"));
    const codex = fakeCodex(
      repo,
      `if (!stdin.includes("+caf\\ufffd two")) throw new Error("bundle is missing the change");`,
    );
    const result = review(repo, codex, LOCAL);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  // Codex fails every batch that contains beta.js; Claude, when used, reviews everything.
  function runPartialPanel(extraArgs: string[]) {
    const repo = repoWithTwoBatches();
    const codex = fakeCodex(
      repo,
      `if (stdin.includes("export const beta7 = 7;")) {
  console.error("beta batch down");
  process.exit(3);
}`,
    );
    const claude = writeEngine(join(repo, ".git", "fake-claude.js"));
    return review(repo, codex, HEAD_COMMIT, [
      "--claude-bin",
      claude,
      "--batch-budget",
      "2500",
      "--allow-partial-panel",
      ...extraArgs,
    ]);
  }

  it("fails a partial panel when no reviewer covered part of the diff", () => {
    const result = runPartialPanel([]);

    expect(result.stdout).toContain("batches: 2");
    expect(result.stdout).not.toContain("patch is correct");
    expect(result.stderr).toContain("beta batch down");
    expect(result.status).toBe(1);
  });

  it("notes a failed reviewer when the rest of the panel covered the whole diff", () => {
    const result = runPartialPanel(["--reviewers", "codex,claude"]);

    expect(result.stdout).toMatch(/notices[\s\S]*panel reviewer failed[\s\S]*beta batch down/);
    expect(result.status).toBe(0);
  });

  it("keeps the loud truncation path when batching is off", () => {
    const repo = initRepo({ "app.js": VALUE_1 });
    const big = Array.from({ length: 120 }, (_, i) => `export const value${i} = ${i};`).join("\n");
    commitChange(repo, "app.js", `${big}\n`);

    const codex = fakeCodex(
      repo,
      `if (!stdin.includes("[truncated at")) {
  throw new Error("expected inline truncation marker in bundle");
}`,
    );
    const { result, json } = reviewToJson(repo, codex, [
      "--batch",
      "off",
      "--batch-budget",
      "1500",
    ]);

    expect(result.stderr).not.toContain("engine failed");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("notices: 1");
    expect(result.stdout).toContain("truncated");
    expect(json.notices).toHaveLength(1);
    expect(json.notices[0]).toContain("truncated");
  });

  it("splits patches at file and hunk boundaries with greedy packing", () => {
    const pythonProbe = `
import json
ns = {"__name__": "autoreview_under_test"}
path = ${JSON.stringify(helperPath)}
exec(compile(open(path).read(), path, "exec"), ns)

patch = (
    "diff --git a/one.js b/one.js\\n"
    "index 111..222 100644\\n"
    "--- a/one.js\\n"
    "+++ b/one.js\\n"
    "@@ -1,2 +1,2 @@\\n"
    "-old one\\n"
    "+new one\\n"
    "diff --git a/two.js b/two.js\\n"
    "index 333..444 100644\\n"
    "--- a/two.js\\n"
    "+++ b/two.js\\n"
    "@@ -1,2 +1,2 @@\\n"
    "-old two\\n"
    "+new two\\n"
    "@@ -50,2 +50,2 @@\\n"
    "-old tail\\n"
    "+new tail\\n"
)
segments = ns["split_patch_by_file"](patch)
assert [p for p, _ in segments] == ["one.js", "two.js"], segments
assert segments[0][1].startswith("diff --git a/one.js"), segments[0]
assert "new tail" in segments[1][1]

pieces = ns["split_segment_by_hunk"]("two.js", segments[1][1], 140)
assert len(pieces) == 2, pieces
assert all(p == "two.js" for p, _ in pieces)
assert "new two" in pieces[0][1] and "new tail" not in pieces[0][1]
assert "new tail" in pieces[1][1]
assert pieces[1][1].startswith("diff --git a/two.js"), pieces[1][1]

batches = ns["plan_batches"]("HEADER", segments, 1200)
assert len(batches) == 1, batches
assert "Review Batch" not in batches[0]

batches = ns["plan_batches"]("HEADER", segments, 600)
assert len(batches) == 2, [len(b) for b in batches]
assert all(b.startswith("HEADER") for b in batches)
assert "Review Batch 1 of 2" in batches[0]
print("ok")
`;
    const result = spawnSync("python3", ["-c", pythonProbe], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe("ok");
  });

  function setupSignalRepo(opts: { suppressed: boolean; changelogPath?: string }): string {
    const base = initRepo({ "README.md": "# fixture\n" });

    mkdirSync(join(base, "gui", "server"), { recursive: true });
    mkdirSync(join(base, "src", "memory"), { recursive: true });
    mkdirSync(join(base, "src", "providers"), { recursive: true });
    mkdirSync(join(base, "src", "prompts"), { recursive: true });
    const guardLine = opts.suppressed
      ? "  if (!isTrustedPrivateApiRequest(req)) return deny();\n"
      : "";
    // The unsuppressed variant pairs a guarded route with an unguarded one:
    // guard text elsewhere in the file must not mute the per-route signal.
    const guardedSibling = opts.suppressed
      ? ""
      : 'app.get("/api/safe", (req, res) => {\n  if (!isTrustedPrivateApiRequest(req)) return deny();\n  res.json({ ok: true });\n});\n';
    writeFileSync(
      join(base, "gui", "server", "http-routes.ts"),
      `${guardedSibling}app.get("/api/things", (req, res) => {\n${guardLine}  res.json([]);\n});\n`,
    );
    writeFileSync(join(base, "src", "memory", "sqlite.ts"), "const CURRENT_SCHEMA_VERSION = 9;\n");
    const infraLine = opts.suppressed
      ? 'import { rateLimiter } from "../infra/rate-limiter.js";\n'
      : "";
    writeFileSync(
      join(base, "src", "providers", "quotes.ts"),
      `${infraLine}export async function getQuote(url: string) {\n  return fetch(url);\n}\n`,
    );
    writeFileSync(join(base, "src", "prompts", "policy.ts"), "export const policy = 'x';\n");
    const files = [
      "gui/server/http-routes.ts",
      "src/memory/sqlite.ts",
      "src/providers/quotes.ts",
      "src/prompts/policy.ts",
    ];
    if (opts.suppressed) {
      mkdirSync(join(base, "tests", "unit", "memory"), { recursive: true });
      mkdirSync(join(base, "tests", "unit", "prompts"), { recursive: true });
      writeFileSync(
        join(base, "tests", "unit", "memory", "sqlite.test.ts"),
        "// migration coverage\n",
      );
      writeFileSync(
        join(base, "tests", "unit", "prompts", "policy.test.ts"),
        "// prompt coverage\n",
      );
      const changelogPath = opts.changelogPath ?? "changelog.d/77-fixture-change.md";
      mkdirSync(join(base, "changelog.d"), { recursive: true });
      writeFileSync(join(base, changelogPath), "Fixture change.\n");
      files.push(
        "tests/unit/memory/sqlite.test.ts",
        "tests/unit/prompts/policy.test.ts",
        changelogPath,
      );
    }
    git(base, "add", ...files);
    git(base, "commit", "--quiet", "-m", "feature change");
    return base;
  }

  const SIGNALS_PRESENT = `const ids = ["gui-server-trust-boundary", "direct-fetch-bypass", "sqlite-migration", "prompt-routing-fixtures", "changelog-missing"];
if (!stdin.includes("# Diff Signals")) throw new Error("diff signals block missing");
for (const id of ids) {
  if (!stdin.includes(id)) throw new Error("missing signal: " + id);
}`;
  const SIGNALS_ABSENT = `if (stdin.includes("# Diff Signals")) throw new Error("diff signals block should be absent");`;

  it("injects advisory diff signals without affecting the exit code", () => {
    const repo = setupSignalRepo({ suppressed: false });
    const { result, json } = reviewToJson(repo, fakeCodex(repo, SIGNALS_PRESENT));

    expect(result.stderr).not.toContain("engine failed");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("pre-check signals: 5");
    expect(json.signals).toHaveLength(5);
    expect(json.signals.map((signal: { id: string }) => signal.id)).toContain(
      "gui-server-trust-boundary",
    );
  });

  it("suppresses diff signals when guards, fixtures, and changelog updates are present", () => {
    const repo = setupSignalRepo({ suppressed: true });
    const result = review(repo, fakeCodex(repo, SIGNALS_ABSENT));

    expect(result.stderr).not.toContain("engine failed");
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("pre-check signals");
  });

  it.each(["CHANGELOG.md", "changelog.d/README.md"])(
    "still flags product changes whose only changelog edit is %s",
    (changelogPath) => {
      const repo = setupSignalRepo({ suppressed: true, changelogPath });
      const { result, json } = reviewToJson(repo, fakeCodex(repo));

      expect(result.stderr).not.toContain("engine failed");
      expect(result.status).toBe(0);
      expect(json.signals.map((signal: { id: string }) => signal.id)).toEqual([
        "changelog-missing",
      ]);
      expect(json.signals[0].message).toContain("changelog.d/");
    },
  );

  it("disables diff signals with --diff-signals off", () => {
    const repo = setupSignalRepo({ suppressed: false });
    const codex = fakeCodex(repo, SIGNALS_ABSENT);
    const result = review(repo, codex, HEAD_COMMIT, ["--diff-signals", "off"]);

    expect(result.stderr).not.toContain("engine failed");
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("pre-check signals");
  });

  it.each([
    ["range reviews whose head", "range"],
    ["commit reviews whose commit", "commit"],
  ])(
    "skips React Doctor for %s is not checked out",
    (_name, mode) => {
      const app = "gui/web/src/App.jsx";
      const repo = initRepo({ [app]: "export function App() { return null; }\n" });
      const base = git(repo, "rev-parse", "HEAD");
      const reviewed = commitChange(
        repo,
        app,
        "export function App() { return <main>changed</main>; }\n",
      );
      commitChange(repo, "README.md", "later unrelated checkout change\n");

      const codex = fakeCodex(
        repo,
        `if (!stdin.includes("# React Doctor")) {
  throw new Error("React Doctor evidence missing");
}
if (!stdin.includes('"status": "skipped"')) {
  throw new Error("React Doctor skip status missing");
}
if (!stdin.includes('"headRef": "${reviewed}"')) {
  throw new Error("React Doctor skip head ref missing");
}`,
      );
      writeExecutable(
        join(repo, "npx"),
        "#!/bin/sh\necho react doctor should have been skipped >&2\nexit 99\n",
      );
      const target =
        mode === "range"
          ? ["--mode", "range", "--base", base, "--head", reviewed]
          : ["--mode", "commit", "--commit", reviewed];
      const result = review(repo, codex, target, [], { PATH: `${repo}:${process.env.PATH}` });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("react-doctor: skipped");
      expect(result.stderr).not.toContain("react doctor should have been skipped");
    },
    15_000,
  );

  it("fails forced branch review when the worktree has uncommitted changes", () => {
    const repo = initRepo({ "app.js": VALUE_1 });
    writeFileSync(join(repo, "app.js"), VALUE_2);

    const result = spawnSync(helperPath, ["--mode", "branch", "--base", "HEAD", "--dry-run"], {
      cwd: repo,
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("branch review requires a clean worktree");
  });
});
