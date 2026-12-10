import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { COMPLETION_REPORT_PATH_ENV } from "./completion-report.js";

/**
 * Token usage and cost of eval model calls. Descriptive release evidence
 * only: nothing reads it to pass or fail a run.
 *
 * `measured: false` means the source reports no usage (a competitor CLI, or a
 * case whose session threw before its usage was read); its counts are zero and
 * never mean "free".
 */
export interface EvalUsage {
  measured: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costUsd: number;
}

/** Usage of one OpenCandle session run: everything, and the router's share of it. */
export interface SessionUsage {
  total: EvalUsage;
  router: EvalUsage;
}

export { ROUTER_USAGE_KIND } from "../../src/routing/router-llm-client.js";

export const NOT_MEASURED: EvalUsage = Object.freeze({
  measured: false,
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  costUsd: 0,
});

/** From Pi's `AgentSession.getSessionStats()`. */
export function usageFromSessionStats(stats: {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
}): EvalUsage {
  return {
    measured: true,
    inputTokens: stats.tokens.input,
    outputTokens: stats.tokens.output,
    cacheRead: stats.tokens.cacheRead,
    cacheWrite: stats.tokens.cacheWrite,
    totalTokens: stats.tokens.total,
    costUsd: stats.cost,
  };
}

/** Sum of pi-ai `Usage` records, the shape each model response reports. */
export function usageFromPiUsages(usages: readonly Usage[]): EvalUsage {
  return sumUsage(
    usages.map((usage) => ({
      measured: true,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite,
      costUsd: usage.cost.total,
    })),
  );
}

/** Sum of the measured records; measured when any record was. */
export function sumUsage(records: readonly EvalUsage[]): EvalUsage {
  const total = { ...NOT_MEASURED };
  for (const record of records) {
    if (!record.measured) continue;
    total.measured = true;
    total.inputTokens += record.inputTokens;
    total.outputTokens += record.outputTokens;
    total.cacheRead += record.cacheRead;
    total.cacheWrite += record.cacheWrite;
    total.totalTokens += record.totalTokens;
    total.costUsd += record.costUsd;
  }
  return total;
}

export const USAGE_SIDECAR_VERSION = 1;
const MAX_ID_LENGTH = 500;
const MAX_REASON_LENGTH = 300;
const MAX_ENTRIES = 1000;

/** One measured item: an eval case, or a model call outside the cases such as a judge. */
export interface UsageSidecarEntry {
  id: string;
  usage: EvalUsage;
  /** The router's share of `usage`, for suites that route. */
  router?: EvalUsage;
}

/**
 * Per-suite usage written beside the completion report. It is a separate file
 * so the strictly validated completion report keeps its schema, and so a
 * missing or malformed sidecar can never fail a release.
 */
export interface UsageSidecar {
  version: typeof USAGE_SIDECAR_VERSION;
  suite: string;
  cases: UsageSidecarEntry[];
  /** Model calls the suite made outside its cases (prompt generation, judge, baselines). */
  other: UsageSidecarEntry[];
  /** Sources that ran but report no usage, such as competitor CLIs. */
  notMeasured: Array<{ id: string; reason: string }>;
  total: EvalUsage;
  router?: EvalUsage;
}

/** `<suite>.completion.json` → `<suite>.usage.json`, in the same directory. */
export function usageSidecarPath(completionPath: string): string {
  return completionPath.endsWith(".completion.json")
    ? `${completionPath.slice(0, -".completion.json".length)}.usage.json`
    : `${completionPath}.usage.json`;
}

export function buildUsageSidecar(
  suite: string,
  cases: readonly UsageSidecarEntry[],
  extra: {
    other?: readonly UsageSidecarEntry[];
    notMeasured?: ReadonlyArray<{ id: string; reason: string }>;
  } = {},
): UsageSidecar {
  const other = [...(extra.other ?? [])];
  const routed = cases.filter((entry) => entry.router !== undefined);
  return {
    version: USAGE_SIDECAR_VERSION,
    suite,
    cases: [...cases],
    other,
    notMeasured: [...(extra.notMeasured ?? [])],
    total: sumUsage([...cases, ...other].map((entry) => entry.usage)),
    ...(routed.length > 0
      ? { router: sumUsage(routed.map((entry) => entry.router ?? NOT_MEASURED)) }
      : {}),
  };
}

/**
 * Write the sidecar next to the completion report when the front door asked
 * for one. Usage is descriptive, so a write failure is logged, never thrown.
 */
export function writeUsageSidecar(
  sidecar: UsageSidecar,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const completionPath = env[COMPLETION_REPORT_PATH_ENV]?.trim();
  if (!completionPath) return null;
  const path = usageSidecarPath(completionPath);
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(sidecar, null, 2)}\n`, "utf-8");
    renameSync(temporary, path);
    return path;
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The temporary file's directory may not exist; nothing to clean up.
    }
    console.warn(
      `usage sidecar not written: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

export type UsageSidecarRead = { sidecar: UsageSidecar } | { problem: string };

/**
 * Tolerant reader for release evidence: returns the sidecar, or a short
 * problem describing why it cannot be used. It never throws.
 */
export function parseUsageSidecar(value: unknown, expectedSuite: string): UsageSidecarRead {
  if (!isRecord(value)) return { problem: "usage sidecar is not an object" };
  if (value.version !== USAGE_SIDECAR_VERSION) {
    return { problem: `usage sidecar version is not ${USAGE_SIDECAR_VERSION}` };
  }
  if (value.suite !== expectedSuite) {
    return { problem: `usage sidecar names suite ${JSON.stringify(value.suite)}` };
  }
  const cases = parseEntries(value.cases);
  const other = parseEntries(value.other);
  const notMeasured = parseNotMeasured(value.notMeasured);
  const total = parseUsage(value.total);
  const router = value.router === undefined ? undefined : parseUsage(value.router);
  if (!cases || !other || !notMeasured || !total || router === null) {
    return { problem: "usage sidecar is malformed" };
  }
  return {
    sidecar: {
      version: USAGE_SIDECAR_VERSION,
      suite: expectedSuite,
      cases,
      other,
      notMeasured,
      total,
      ...(router ? { router } : {}),
    },
  };
}

function parseEntries(value: unknown): UsageSidecarEntry[] | null {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return null;
  const entries: UsageSidecarEntry[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !isBoundedString(entry.id, MAX_ID_LENGTH)) return null;
    const usage = parseUsage(entry.usage);
    const router = entry.router === undefined ? undefined : parseUsage(entry.router);
    if (!usage || router === null) return null;
    entries.push({ id: entry.id, usage, ...(router ? { router } : {}) });
  }
  return entries;
}

function parseNotMeasured(value: unknown): Array<{ id: string; reason: string }> | null {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return null;
  const entries: Array<{ id: string; reason: string }> = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !isBoundedString(entry.id, MAX_ID_LENGTH) ||
      !isBoundedString(entry.reason, MAX_REASON_LENGTH)
    ) {
      return null;
    }
    entries.push({ id: entry.id, reason: entry.reason });
  }
  return entries;
}

const USAGE_COUNT_FIELDS = [
  "inputTokens",
  "outputTokens",
  "cacheRead",
  "cacheWrite",
  "totalTokens",
  "costUsd",
] as const;

function parseUsage(value: unknown): EvalUsage | null {
  if (!isRecord(value) || typeof value.measured !== "boolean") return null;
  const usage = { measured: value.measured } as EvalUsage;
  for (const field of USAGE_COUNT_FIELDS) {
    const count = value[field];
    if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return null;
    usage[field] = count;
  }
  return usage;
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
