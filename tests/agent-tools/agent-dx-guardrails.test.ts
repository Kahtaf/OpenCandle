import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AUTOREVIEW_BASE_ARGS } from "../../scripts/review-pr.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

function repoPath(path: string): string {
  return resolve(repoRoot, path);
}

const tempRoots: string[] = [];

function makeFixtureRoots(): { from: string; to: string } {
  const root = mkdtempSync(join(tmpdir(), "opencandle-agent-bootstrap-"));
  const from = join(root, "from");
  const to = join(root, "to");
  mkdirSync(from);
  mkdirSync(to);
  tempRoots.push(root);
  return { from, to };
}

function runBootstrap(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [repoPath("scripts/agent-bootstrap.mjs"), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
}

/** Put a fake `codex` that prints the given version first on PATH. */
function envWithFakeCodex(version: string): NodeJS.ProcessEnv {
  const root = mkdtempSync(join(tmpdir(), "opencandle-fake-codex-"));
  tempRoots.push(root);
  const codexPath = join(root, "codex");
  writeFileSync(codexPath, `#!/bin/sh\necho "codex-cli ${version}"\n`, { mode: 0o755 });
  return { ...process.env, PATH: `${root}${delimiter}${process.env.PATH ?? ""}` };
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("agent developer guardrails", () => {
  it("keeps AGENTS.md below the project-doc injection budget headroom", () => {
    const byteLength = readFileSync(repoPath("AGENTS.md")).byteLength;

    expect(
      byteLength,
      "AGENTS.md must stay at or below 24576 bytes so it retains headroom under the 32768-byte Codex project-doc injection budget",
    ).toBeLessThanOrEqual(24_576);
  });

  it("links the canonical agent commands and delegation contract from AGENTS.md", () => {
    const agents = readFileSync(repoPath("AGENTS.md"), "utf8");

    for (const requiredReference of [
      "npm run gates",
      "npm run bootstrap:agent",
      ".agents/delegation/subagent-contract.md",
    ]) {
      expect(agents).toContain(requiredReference);
    }
  });

  it("pins the canonical package scripts", () => {
    const packageJson = JSON.parse(readFileSync(repoPath("package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    for (const requiredScript of ["check", "gates", "gates:full", "bootstrap:agent", "typecheck"]) {
      expect(packageJson.scripts, `expected a "${requiredScript}" script`).toHaveProperty(
        requiredScript,
      );
    }

    expect(packageJson.scripts.typecheck).toBe("tsc --noEmit");
    expect(packageJson.scripts["relay:typecheck"]).toBe(
      "npm --workspace @opencandle/provider-relay run typecheck",
    );
    expect(packageJson.scripts["bootstrap:agent"]).toBe("node scripts/agent-bootstrap.mjs");

    // `gates` dispatches the shared core policy. Scripts may delegate through
    // an intermediate script (e.g. a shared `check` script bundling typecheck +
    // lint), so resolve the core policy steps and one level of `npm run <name>`
    // indirection before asserting on the composed text, rather than pinning
    // the exact composition string.
    const resolveScripts = (script: string): string => {
      let resolved = script;
      for (const match of script.matchAll(/npm run ([\w:-]+)/g)) {
        const referenced = packageJson.scripts[match[1]];
        if (referenced) resolved += ` && ${referenced}`;
      }
      return resolved;
    };

    expect(packageJson.scripts.gates).toBe("node scripts/test-gate.mjs core");
    expect(packageJson.scripts["gates:full"]).toBe("node scripts/test-gate.mjs full");

    const gatePolicy = JSON.parse(
      readFileSync(repoPath("scripts/test-gate-policy.json"), "utf8"),
    ) as { core: string[]; full: string[]; release: string[] };
    expect(gatePolicy.core).toEqual(["check", "test", "relay:test", "test:agent-tools"]);

    const gates = resolveScripts(
      gatePolicy.core.map((step) => packageJson.scripts[step]).join(" && "),
    );
    expect(gates, "gates must run typecheck").toMatch(/\btypecheck\b/);
    expect(gates, "gates must run lint (biome ci)").toMatch(/\bbiome ci\b/);
    expect(gates, "gates must run unit tests").toMatch(/vitest run --project unit/);
    expect(gates, "gates must run agent-tool tests").toMatch(/vitest run --project agent-tools/);
    // The eval/benchmark scripts live outside the main tsconfig, so their
    // typecheck has to be gated explicitly or it silently rots until a
    // release:check run trips over it.
    expect(gates, "gates must typecheck the test scripts").toMatch(/\btest:scripts:typecheck\b/);

    // review:pr runs its wrapper, which hands gates:full to autoreview's --parallel-tests.
    expect(packageJson.scripts["review:pr"]).toBe("node scripts/review-pr.mjs");
    const parallelTests = AUTOREVIEW_BASE_ARGS.indexOf("--parallel-tests");
    expect(AUTOREVIEW_BASE_ARGS[parallelTests + 1]).toBe("npm run gates:full");
  });

  it("pins the delegation contract fields and standing clauses", () => {
    const contractPath = repoPath(".agents/delegation/subagent-contract.md");
    expect(existsSync(contractPath)).toBe(true);
    if (!existsSync(contractPath)) return;

    // Collapse incidental line wrapping so clause checks are not whitespace-sensitive.
    const contract = readFileSync(contractPath, "utf8").replace(/\s+/g, " ");
    for (const requiredPhrase of [
      "Owned tasks",
      "Commit policy",
      "Branch",
      "Test scope",
      "Extra constraints",
      "bootstrap:agent",
      "stop and report",
      "failing test",
      "npm run gates",
      "do not check off",
      "evals pass",
      "credentials",
      "never print",
      "CHANGELOG",
      "Codex review",
      "diagnose the cause",
      "fix the actual cause",
      "focused run",
      "Preserve all failed evidence",
    ]) {
      expect(contract).toContain(requiredPhrase);
    }
  });

  it("pins the resume template handoff instructions", () => {
    const resumePath = repoPath(".agents/delegation/resume-template.md");
    expect(existsSync(resumePath)).toBe(true);
    if (!existsSync(resumePath)) return;

    // Collapse incidental line wrapping so clause checks are not whitespace-sensitive.
    const resumeTemplate = readFileSync(resumePath, "utf8").replace(/\s+/g, " ");
    expect(resumeTemplate).toContain("working tree");
    expect(resumeTemplate).toContain("npm run gates");
    for (const requiredPhrase of [
      "diagnose the cause",
      "fix the actual cause",
      "focused run",
      "Preserve all failed evidence",
    ]) {
      expect(resumeTemplate).toContain(requiredPhrase);
    }
  });

  describe("agent bootstrap", () => {
    it("copies a missing env file securely without printing its value", () => {
      const { from, to } = makeFixtureRoots();
      writeFileSync(join(from, ".env"), "SECRET=value1\n");

      const result = runBootstrap(["--from", from, "--to", to, "--skip-install"]);

      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(join(to, ".env"))).toBe(true);
      if (!existsSync(join(to, ".env"))) return;
      expect(readFileSync(join(to, ".env"), "utf8")).toBe("SECRET=value1\n");
      expect(statSync(join(to, ".env")).mode & 0o777).toBe(0o600);
      expect(result.stdout).toContain("env: copied");
      expect(result.stdout).not.toContain("value1");
    });

    it("preserves an existing env file byte-for-byte", () => {
      const { from, to } = makeFixtureRoots();
      writeFileSync(join(from, ".env"), "SECRET=value1\n");
      writeFileSync(join(to, ".env"), "SECRET=destination-value\n");
      const before = readFileSync(join(to, ".env"));

      const result = runBootstrap(["--from", from, "--to", to, "--skip-install"]);

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(to, ".env"))).toEqual(before);
      expect(result.stdout).toContain("env: present");
    });

    it("copies the env file with an atomically exclusive write", () => {
      // The check-then-copy race cannot be triggered deterministically from the
      // CLI, so pin the exclusive-copy implementation at the source level.
      const bootstrapSource = readFileSync(repoPath("scripts/agent-bootstrap.mjs"), "utf8");

      expect(bootstrapSource).toContain("COPYFILE_EXCL");
      expect(bootstrapSource).toContain("EEXIST");
    });

    it("skips dependency installation under an unsupported Node version", () => {
      // An unsupported runtime cannot be simulated from the test process, so
      // pin the guard at the source level: deps must not install when the
      // Node check already failed (native builds under the wrong Node leave a
      // worktree that needs rebuilding).
      const bootstrapSource = readFileSync(repoPath("scripts/agent-bootstrap.mjs"), "utf8");

      expect(bootstrapSource).toContain("skipped (unsupported node)");
      expect(bootstrapSource.indexOf("nodeError")).toBeGreaterThan(-1);
      expect(bootstrapSource.indexOf("nodeError")).toBeLessThan(
        bootstrapSource.indexOf("prepareDependencies(roots.currentRoot"),
      );
    });

    it("treats a missing source env as a warning", () => {
      const { from, to } = makeFixtureRoots();

      const result = runBootstrap(["--from", from, "--to", to, "--skip-install"]);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("env: missing-source");
    });

    it("reports a planned env copy without changing files in dry-run mode", () => {
      const { from, to } = makeFixtureRoots();
      writeFileSync(join(from, ".env"), "SECRET=value1\n");

      const result = runBootstrap(["--from", from, "--to", to, "--skip-install", "--dry-run"]);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("env: copied (planned, dry-run)");
      expect(existsSync(join(to, ".env"))).toBe(false);
    });

    it.skipIf(process.platform === "win32")(
      "warns without blocking when codex is older than the review:pr minimum",
      () => {
        const { from, to } = makeFixtureRoots();

        const result = runBootstrap(
          ["--from", from, "--to", to, "--skip-install"],
          envWithFakeCodex("0.157.1"),
        );

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(
          "tool: codex present 0.157.1 (update needed: >= 0.159.0 for review:pr)",
        );
        expect(result.stdout).toMatch(/^ready:/m);
      },
    );

    it.skipIf(process.platform === "win32")(
      "reports the codex version when it meets the review:pr minimum",
      () => {
        const { from, to } = makeFixtureRoots();

        const result = runBootstrap(
          ["--from", from, "--to", to, "--skip-install"],
          envWithFakeCodex("0.159.2"),
        );

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toMatch(/^tool: codex present 0\.159\.2$/m);
      },
    );

    it.skipIf(process.platform === "win32")(
      "reports a CODEX_BIN outside PATH instead of calling codex missing",
      () => {
        const { from, to } = makeFixtureRoots();
        const fakeEnv = envWithFakeCodex("0.159.2");
        const fakeDir = (fakeEnv.PATH ?? "").split(delimiter)[0];

        const result = runBootstrap(["--from", from, "--to", to, "--skip-install"], {
          ...process.env,
          PATH: (process.env.PATH ?? "")
            .split(delimiter)
            .filter((entry) => !existsSync(join(entry, "codex")))
            .join(delimiter),
          CODEX_BIN: join(fakeDir, "codex"),
        });

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toMatch(/^tool: codex present 0\.159\.2$/m);
      },
    );

    it("reports real-repo readiness and the canonical proof command", () => {
      const result = runBootstrap(["--skip-install", "--dry-run"]);

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(/^branch:/m);
      expect(result.stdout).toMatch(/^node:/m);
      expect(result.stdout).toMatch(/^env:/m);
      expect(result.stdout).toMatch(/^deps:/m);
      expect(result.stdout).toMatch(/^ready:.*npm run gates/m);
    });
  });
});
