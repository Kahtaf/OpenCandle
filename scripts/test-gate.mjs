#!/usr/bin/env node

// Shared proof-gate runner. `gates`, `gates:full`, and `release:check` all
// dispatch here so the policy lives in one auditable file
// (`scripts/test-gate-policy.json`) instead of three drifting shell strings.
//
// Each step is a package script, spawned sequentially through `npm run <name>`
// with `shell: false`. There is no retry, no failure swallowing, and no signal
// swallowing: the first non-zero status or terminating signal stops the gate.
//
// CI runs the `full` gate as parallel shards (`ci:<shard>`, from the policy's
// `ci` object). `ciCoveredBy` names full-gate steps that CI runs only inside
// another step (for example `test` inside the unit coverage run), so each suite
// runs once. Validation refuses any split that drops a full-gate step.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildNpmInvocation } from "./npm-command.mjs";

const GATE_KEYS = ["core", "full", "release"];
const CI_KEYS = ["ci", "ciCoveredBy"];
const CI_GATE_PREFIX = "ci:";
const DEFAULT_POLICY_PATH = fileURLToPath(new URL("./test-gate-policy.json", import.meta.url));

export function loadGatePolicy(path = DEFAULT_POLICY_PATH) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return validateGatePolicy(parsed);
}

export function validateGatePolicy(policy) {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    throw new Error("gate policy must be an object keyed by gate name");
  }
  const keys = Object.keys(policy);
  for (const key of keys) {
    if (!GATE_KEYS.includes(key) && !CI_KEYS.includes(key)) {
      throw new Error(`gate policy has unknown gate "${key}"`);
    }
  }
  for (const gate of GATE_KEYS) {
    const steps = policy[gate];
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error(`gate "${gate}" must be a non-empty array of package script names`);
    }
    if (steps.some((step) => typeof step !== "string" || step.trim() === "")) {
      throw new Error(`gate "${gate}" must contain only non-empty script names`);
    }
    if (new Set(steps).size !== steps.length) {
      throw new Error(`gate "${gate}" contains duplicate script names`);
    }
  }
  for (const step of policy.core) {
    if (!policy.full.includes(step)) throw new Error(`full gate is missing core step "${step}"`);
  }
  for (const step of policy.full) {
    if (!policy.release.includes(step))
      throw new Error(`release gate is missing full step "${step}"`);
  }
  validateCiSplit(policy);
  return policy;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateCiSplit(policy) {
  const { ci, ciCoveredBy } = policy;
  if (!isPlainObject(ci) || Object.keys(ci).length === 0) {
    throw new Error('gate policy "ci" must be a non-empty object of shard name to steps');
  }
  if (!isPlainObject(ciCoveredBy)) {
    throw new Error('gate policy "ciCoveredBy" must be an object of full step to steps');
  }

  const shardOf = new Map();
  for (const [shard, steps] of Object.entries(ci)) {
    if (!/^[a-z][a-z0-9-]*$/.test(shard))
      throw new Error(`ci shard "${shard}" has an invalid name`);
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error(`ci shard "${shard}" must be a non-empty array of package script names`);
    }
    for (const step of steps) {
      if (typeof step !== "string" || step.trim() === "") {
        throw new Error(`ci shard "${shard}" must contain only non-empty script names`);
      }
      if (shardOf.has(step)) {
        throw new Error(
          `ci step "${step}" runs in more than one shard ("${shardOf.get(step)}", "${shard}")`,
        );
      }
      shardOf.set(step, shard);
    }
  }

  const replacements = new Set();
  for (const [step, coveredBy] of Object.entries(ciCoveredBy)) {
    if (!policy.full.includes(step)) {
      throw new Error(`ciCoveredBy names "${step}", which is not a full gate step`);
    }
    if (!Array.isArray(coveredBy) || coveredBy.length === 0) {
      throw new Error(`ciCoveredBy "${step}" must be a non-empty array of script names`);
    }
    if (shardOf.has(step)) {
      throw new Error(`ci step "${step}" is covered by ${coveredBy.join(", ")} and must not rerun`);
    }
    for (const replacement of coveredBy) replacements.add(replacement);
  }

  for (const step of policy.full) {
    if (shardOf.has(step)) continue;
    const coveredBy = ciCoveredBy[step];
    if (!coveredBy) throw new Error(`ci shards are missing full step "${step}"`);
    const missing = coveredBy.filter((replacement) => !shardOf.has(replacement));
    if (missing.length > 0) {
      throw new Error(
        `ci shards are missing full step "${step}": ${missing.join(", ")} does not run in a shard`,
      );
    }
  }

  // Bound the CI split to release-gate steps and declared replacements so a
  // shard cannot quietly pick up unrelated (for example live) work.
  for (const step of shardOf.keys()) {
    if (!policy.release.includes(step) && !replacements.has(step)) {
      throw new Error(`ci step "${step}" is neither a release gate step nor a ciCoveredBy step`);
    }
  }
}

export function resolveGateSteps(gate, policy) {
  if (typeof gate === "string" && gate.startsWith(CI_GATE_PREFIX)) {
    const shard = gate.slice(CI_GATE_PREFIX.length);
    if (isPlainObject(policy.ci) && Object.hasOwn(policy.ci, shard)) return [...policy.ci[shard]];
  }
  if (!GATE_KEYS.includes(gate)) {
    const ciGates = isPlainObject(policy.ci)
      ? Object.keys(policy.ci).map((shard) => `${CI_GATE_PREFIX}${shard}`)
      : [];
    throw new Error(`unknown gate "${gate}"; expected ${[...GATE_KEYS, ...ciGates].join(" | ")}`);
  }
  return [...policy[gate]];
}

function defaultSpawn(command, args, options) {
  return spawnSync(command, args, {
    cwd: process.cwd(),
    stdio: "inherit",
    shell: false,
    ...options,
  });
}

function formatDuration(durationMs) {
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function readGitState() {
  const workTree = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
    shell: false,
  });
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", shell: false });
  return {
    insideWorkTree: workTree.status === 0 && workTree.stdout.trim() === "true",
    head: head.status === 0 ? head.stdout.trim() : null,
  };
}

function digestPolicyFile(policyPath) {
  return `sha256:${createHash("sha256").update(readFileSync(policyPath)).digest("hex")}`;
}

// Compact command-level gate report: bounded fields only, no environment values
// and no raw logs. Written even when the gate fails so failure evidence survives.
function writeGateReport({ gate, result, startedAt, finishedAt, before, after, overall }) {
  const headChanged = before.head !== after.head;
  const report = {
    schemaVersion: 1,
    gate,
    candidateCommit: before.head,
    headBefore: before.head,
    headAfter: after.head,
    headChanged,
    insideWorkTree: after.insideWorkTree,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    startedAt,
    finishedAt,
    policyDigest: digestPolicyFile(DEFAULT_POLICY_PATH),
    steps: result.steps.map(({ step, status, signal, durationMs }) => ({
      step,
      status,
      signal,
      durationMs,
    })),
    failedStep: result.failedStep,
    overall,
  };
  const dir = join(process.cwd(), "validation-output", "gates");
  mkdirSync(dir, { recursive: true });
  const base = `${startedAt.replace(/[:.]/g, "-")}-${process.pid}`;
  for (let suffix = 0; ; suffix += 1) {
    const path = join(dir, suffix === 0 ? `${base}.json` : `${base}-${suffix}.json`);
    try {
      writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
      return { path, headChanged };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

export function runGate(
  gate,
  {
    policy = loadGatePolicy(),
    spawn = defaultSpawn,
    log = console.log,
    npmArgv = (args) => buildNpmInvocation("npm", args),
  } = {},
) {
  const steps = resolveGateSteps(gate, policy);
  const results = [];
  const gateStartedAt = Date.now();
  for (const step of steps) {
    log(`\n▶ npm run ${step}`);
    const startedAt = Date.now();
    const invocation = npmArgv(["run", step]);
    const outcome = spawn(invocation.command, invocation.args, { shell: false }) ?? {};
    const durationMs = Date.now() - startedAt;
    const status = outcome.status ?? null;
    const signal = outcome.signal ?? null;
    results.push({ step, status, signal, durationMs });
    if (signal) {
      log(`✖ npm run ${step} (${formatDuration(durationMs)}) terminated by ${signal}`);
      return { ok: false, code: 1, signal, failedStep: step, steps: results };
    }
    if (status !== 0) {
      log(`✖ npm run ${step} (${formatDuration(durationMs)}) exited with ${status}`);
      return { ok: false, code: status, signal: null, failedStep: step, steps: results };
    }
    log(`✔ npm run ${step} (${formatDuration(durationMs)})`);
  }
  log(`\n✔ ${gate} gate passed in ${formatDuration(Date.now() - gateStartedAt)}`);
  return { ok: true, code: 0, signal: null, failedStep: null, steps: results };
}

export function handleGateResult(result, { exit = process.exit, kill = process.kill } = {}) {
  if (result.ok) return;
  if (result.signal) {
    kill(process.pid, result.signal);
    return;
  }
  exit(result.code ?? 1);
}

function main(argv) {
  if (argv.includes("--list")) {
    const policy = loadGatePolicy();
    const gate = argv.find((arg) => !arg.startsWith("--"));
    const payload = gate ? { gate, steps: resolveGateSteps(gate, policy) } : policy;
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  const gate = argv[0];
  if (!gate) {
    process.stderr.write(
      "Usage: node scripts/test-gate.mjs <core|full|release|ci:<shard>> [--list]\n",
    );
    process.exit(1);
  }
  const startedAt = new Date().toISOString();
  const before = readGitState();
  const result = runGate(gate, { policy: loadGatePolicy() });
  const finishedAt = new Date().toISOString();
  const after = readGitState();
  const headChanged = before.head !== after.head;
  const missingHead = after.insideWorkTree && after.head === null;
  const overall = result.ok && !headChanged && !missingHead ? "passed" : "failed";
  const report = writeGateReport({ gate, result, startedAt, finishedAt, before, after, overall });
  console.log(`gate report: ${report.path}`);
  if (headChanged) {
    console.error("::error:: HEAD changed while the gate ran; refusing to report success");
  }
  if (missingHead) {
    console.error("::error:: HEAD could not be resolved inside a git work tree");
  }
  if (result.ok && overall === "failed") process.exit(1);
  handleGateResult(result);
}

/** Whether the module at `moduleUrl` is the script Node was started with. */
export function isMainModule(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2));
}
