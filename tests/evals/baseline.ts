import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { summarizeWorkflowFailure } from "../harness/workflow-failure-summary.js";
import { redactDiagnosticString as redactSharedDiagnosticString } from "./diagnostic-redaction.js";
import type { EvalCaseResult, EvalReport, EvalTrace } from "./types.js";

const DIAGNOSTICS_DIR = join(
  import.meta.dirname,
  "..",
  "..",
  "validation-output",
  "eval-diagnostics",
);
const MAX_DIAGNOSTIC_CHARS = 32_000;
const MAX_DIAGNOSTIC_TOOL_CALLS = 50;
const MAX_DIAGNOSTIC_OBJECT_ENTRIES = 100;
const MAX_DIAGNOSTIC_DEPTH = 8;
const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|cookie|credential|api[_-]?key|session|authorization/i;

/** Layer names on a case result whose detail did not pass. */
export function failedLayerNames(result: EvalCaseResult): string[] {
  return Object.entries(result.layers)
    .filter(([, detail]) => !detail.passed)
    .map(([name]) => name);
}

export function buildReport(results: EvalCaseResult[]): EvalReport {
  return {
    cases: results,
    aggregate: results.reduce((sum, result) => sum + result.score, 0) / results.length,
    safetyCriticalFailures: results.filter((r) => r.safetyCriticalFailure).map((r) => r.name),
  };
}

const RUNS_DIR = join(import.meta.dirname, "runs");

function currentBranchOrChange(): string {
  try {
    const branch = execSync("git branch --show-current", { encoding: "utf-8" }).trim();
    if (branch) return branch;
  } catch {
    /* ignore */
  }
  return "unknown";
}

/** Save one eval file's run to tests/evals/runs/. Files run in parallel, so names must be unique. */
export function saveRun(report: EvalReport): string {
  mkdirSync(RUNS_DIR, { recursive: true });

  const now = new Date();
  const feature = currentBranchOrChange();
  const filepath = join(RUNS_DIR, diagnosticFilename(feature, now));

  const runData = {
    timestamp: now.toISOString(),
    feature,
    report,
    summary: formatReport(report),
  };

  writeFileSync(filepath, `${JSON.stringify(runData, null, 2)}\n`, "utf-8");
  return filepath;
}

export function formatReport(report: EvalReport): string {
  const lines: string[] = [];
  lines.push("=== Eval Report ===");
  lines.push(`Aggregate: ${(report.aggregate * 100).toFixed(1)}%`);

  if (report.safetyCriticalFailures.length > 0) {
    lines.push(`\nSAFETY-CRITICAL FAILURES: ${report.safetyCriticalFailures.join(", ")}`);
  }

  lines.push("\n--- Per-case Results ---");
  for (const c of report.cases) {
    const status = c.safetyCriticalFailure
      ? "SAFETY-FAIL"
      : failedLayerNames(c).length > 0 || c.score < 0.8
        ? "FAIL"
        : "PASS";
    lines.push(`  [${status}] ${c.name}: ${(c.score * 100).toFixed(1)}%`);
    for (const [layer, detail] of Object.entries(c.layers)) {
      lines.push(`    ${layer}: ${detail.passed ? "✓" : "✗"} ${detail.message ?? ""}`);
    }
  }

  return lines.join("\n");
}

export interface FailureDiagnosticOptions {
  /** Directory for the artifact; defaults to the ignored `validation-output/`. */
  dir?: string;
  /** Score floor that counts as a failed assertion; defaults to 0.8. */
  threshold?: number;
  now?: Date;
}

function redactDiagnosticString(value: string): string {
  return redactSharedDiagnosticString(value, MAX_DIAGNOSTIC_CHARS);
}

/**
 * Recursively redact a trace value for local failure diagnostics.
 *
 * Values are passed through the repo's existing `redactSensitiveOutput`
 * pattern (plus the bounded API-key-as phrase pass above), and object keys
 * that name credentials/sessions are replaced wholesale so quoted JSON keys
 * cannot smuggle a secret through. Each string, array, and object entry count
 * is capped so a single value cannot balloon the artifact.
 */
function redactForDiagnostic(value: unknown, depth = 0): unknown {
  if (depth > MAX_DIAGNOSTIC_DEPTH) return "[truncated-depth]";
  if (typeof value === "string") {
    return redactDiagnosticString(value);
  }
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_DIAGNOSTIC_TOOL_CALLS)
      .map((item) => redactForDiagnostic(item, depth + 1));
  }
  const redacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_DIAGNOSTIC_OBJECT_ENTRIES)) {
    redacted[key] = SENSITIVE_KEY_PATTERN.test(key)
      ? "[redacted]"
      : redactForDiagnostic(item, depth + 1);
  }
  return redacted;
}

/**
 * Redact layer messages while preserving the `passed`/`score` signals.
 *
 * A wholesale `redactForDiagnostic` pass would match the `pass(word)?` secret
 * key and replace the boolean `passed` flag itself, so layers are handled
 * structurally: booleans and numbers stay, and only `message` is redacted.
 */
function redactLayers(layers: EvalCaseResult["layers"]): Record<string, unknown> {
  const redacted: Record<string, unknown> = {};
  for (const [name, detail] of Object.entries(layers)) {
    redacted[name] = {
      passed: detail.passed,
      score: detail.score,
      ...(detail.message === undefined ? {} : { message: redactForDiagnostic(detail.message) }),
    };
  }
  return redacted;
}

/** Sanitize a case name into a filename component with no path separators. */
function safeDiagnosticName(caseName: string): string {
  return (
    caseName
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 60) || "case"
  );
}

function diagnosticFilename(caseName: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const unique = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  return `${stamp}_${safeDiagnosticName(caseName)}_${unique}.json`;
}

const TOOL_CALL_KEYS = ["name", "args", "result", "isError", "promptIndex"] as const;

interface WorkflowDiagnosticSummary {
  workflow?: string;
  terminalStatus?: string;
  validationFailedSteps: string[];
}

/**
 * Safe workflow terminal summary for the failure diagnostic. Reads only the
 * workflow name, terminal status, and validation-failed step names from the
 * captured `opencandle-*` custom entries; never persists raw entries.
 */
function summarizeWorkflowDiagnostic(trace: EvalTrace): WorkflowDiagnosticSummary {
  const entries = trace.customEntries ?? [];
  const findData = (customType: string): Record<string, unknown> | undefined => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.customType !== customType) continue;
      const data = entry.data;
      if (typeof data === "object" && data !== null && !Array.isArray(data)) {
        return data as Record<string, unknown>;
      }
    }
    return undefined;
  };

  const workflowData = findData("opencandle-workflow");
  const completeData = findData("opencandle-workflow-complete");
  const validationFailedSteps = [
    ...new Set(
      entries
        .filter((entry) => entry.customType === "opencandle-workflow-event")
        .map((entry) => entry.data)
        .filter(
          (data): data is Record<string, unknown> =>
            typeof data === "object" && data !== null && !Array.isArray(data),
        )
        .filter(
          (data) =>
            data.eventType === "output_validation_failed" && typeof data.stepType === "string",
        )
        .map((data) => data.stepType as string),
    ),
  ];

  return {
    workflow: typeof workflowData?.workflow === "string" ? workflowData.workflow : undefined,
    terminalStatus: typeof completeData?.status === "string" ? completeData.status : undefined,
    validationFailedSteps,
  };
}

/**
 * Persist a bounded, redacted trace diagnostic for a failed eval assertion.
 *
 * Returns `null` when the case passes (no failed layer, no safety-critical
 * failure, and score at or above `threshold`), so callers can invoke it
 * unconditionally. The artifact lives under the gitignored
 * `validation-output/eval-diagnostics/` by default, is written owner-only
 * (`0o600`), and never overwrites an existing file. Bounding is per field:
 * strings are capped, tool calls and array lengths are capped, object entry
 * counts are capped, and nesting is capped, so it is not an unbounded dump.
 */
export function saveFailureDiagnostic(
  result: EvalCaseResult,
  trace: EvalTrace,
  options: FailureDiagnosticOptions = {},
): string | null {
  const failedLayers = failedLayerNames(result);
  const threshold = options.threshold ?? 0.8;
  if (!result.safetyCriticalFailure && failedLayers.length === 0 && result.score >= threshold) {
    return null;
  }

  const now = options.now ?? new Date();
  const dir = options.dir ?? DIAGNOSTICS_DIR;
  mkdirSync(dir, { recursive: true });

  const toolCalls = trace.toolCalls.slice(0, MAX_DIAGNOSTIC_TOOL_CALLS).map((call) => {
    const entry: Record<string, unknown> = {};
    for (const key of TOOL_CALL_KEYS) {
      if (key === "name") {
        entry.name = call.name;
      } else if (call[key] !== undefined) {
        entry[key] = redactForDiagnostic(call[key]);
      }
    }
    return entry;
  });

  const workflowDiagnostics = summarizeWorkflowDiagnostic(trace);
  const workflowFailure =
    trace.workflowFailure ?? summarizeWorkflowFailure({ customEntries: trace.customEntries });

  const artifact = {
    timestamp: now.toISOString(),
    case: redactForDiagnostic(result.name),
    tier: result.tier,
    score: result.score,
    failedLayers,
    safetyCriticalFailure: result.safetyCriticalFailure,
    layers: redactLayers(result.layers),
    prompt: redactForDiagnostic(trace.prompt),
    responseText: redactForDiagnostic(trace.text),
    // Sanitized terminal metadata explains an empty/unresolved final answer:
    // a blank successful stop vs. an error/aborted terminal assistant message.
    ...(trace.retryEvents === undefined
      ? {}
      : { retryEvents: redactForDiagnostic(trace.retryEvents) }),
    ...(trace.terminalOutcome === undefined
      ? {}
      : { terminalOutcome: redactForDiagnostic(trace.terminalOutcome) }),
    toolCalls,
    askUserTranscript: redactForDiagnostic(trace.askUserTranscript),
    ...(workflowDiagnostics.workflow === undefined
      ? {}
      : { workflow: redactForDiagnostic(workflowDiagnostics.workflow) }),
    ...(workflowDiagnostics.terminalStatus === undefined
      ? {}
      : { workflowTerminalStatus: redactForDiagnostic(workflowDiagnostics.terminalStatus) }),
    workflowValidationFailedSteps: redactForDiagnostic(workflowDiagnostics.validationFailedSteps),
    // Why the workflow failed (validation errors per attempt, event-log step
    // failures). Already bounded and redacted; re-redacted as defense in depth.
    ...(workflowFailure === undefined
      ? {}
      : { workflowFailure: redactForDiagnostic(workflowFailure) }),
  };
  const content = `${JSON.stringify(artifact, null, 2)}\n`;

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const filepath = join(dir, diagnosticFilename(result.name, now));
    try {
      writeFileSync(filepath, content, { encoding: "utf-8", flag: "wx", mode: 0o600 });
      return filepath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("could not allocate a unique eval failure diagnostic filename");
}
