import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

/**
 * From Pi's `AgentSession.getSessionStats()`. A session that recorded no
 * tokens and no cost made no model call that reported usage: not measured.
 */
export function usageFromSessionStats(stats: {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
}): EvalUsage {
  if (stats.tokens.total <= 0 && stats.cost <= 0) return NOT_MEASURED;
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

/**
 * A suite whose every call is a router call (router-live): its usage is its
 * router usage, measured only when a router response reported some.
 */
export function routerCallsEntry(id: string, usages: readonly Usage[]): UsageSidecarEntry {
  const usage = usageFromPiUsages(usages);
  return { id, usage, router: usage };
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

/** What the competitive runner recorded while it ran. */
export interface CompetitiveUsageRecord {
  /** OpenCandle's session usage per prompt id. */
  openCandle: ReadonlyMap<string, SessionUsage>;
  /** The runner's own model calls by purpose (prompt generation, judge, API competitors). */
  runnerCalls: ReadonlyMap<string, readonly Usage[]>;
  /** Competitors that ran as CLIs, by id, with the provider label. */
  cliCompetitors: ReadonlyMap<string, string>;
}

/** The competitive suite's sidecar: one case per prompt, in panel order. */
export function buildCompetitiveUsageSidecar(
  promptIds: readonly string[],
  record: CompetitiveUsageRecord,
): UsageSidecar {
  return buildUsageSidecar(
    "competitive:frozen",
    promptIds.map((id) => {
      const usage = record.openCandle.get(id);
      return {
        id,
        usage: usage?.total ?? NOT_MEASURED,
        ...(usage ? { router: usage.router } : {}),
      };
    }),
    {
      other: [...record.runnerCalls].map(([id, usages]) => ({
        id,
        usage: usageFromPiUsages(usages),
      })),
      notMeasured: [...record.cliCompetitors].map(([id, provider]) => ({
        id: `competitor:${id}`,
        reason: `${provider} CLI does not report token usage`,
      })),
    },
  );
}

/**
 * The `cases` suite runs each eval file in its own Vitest worker, so each
 * file writes its entries to a fragment and the evals project's global
 * teardown merges them into the one sidecar.
 */
function usageFragmentDir(env: NodeJS.ProcessEnv): string | null {
  const completionPath = env[COMPLETION_REPORT_PATH_ENV]?.trim();
  return completionPath ? `${usageSidecarPath(completionPath)}.parts` : null;
}

/** Write one eval file's case usage as a fragment; logged, never thrown. */
export function writeUsageFragment(
  entries: readonly UsageSidecarEntry[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const dir = usageFragmentDir(env);
  if (!dir) return null;
  const path = join(dir, `${process.pid}-${randomUUID()}.json`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(entries), "utf-8");
    renameSync(`${path}.tmp`, path);
    return path;
  } catch (error) {
    console.warn(`usage fragment not written: ${errorMessage(error)}`);
    return null;
  }
}

/** Remove fragments a previous run left behind. */
export function clearUsageFragments(env: NodeJS.ProcessEnv = process.env): void {
  const dir = usageFragmentDir(env);
  if (dir) rmSync(dir, { recursive: true, force: true });
}

/**
 * Merge every fragment into the suite's sidecar and remove them. A fragment
 * that cannot be read is skipped with a warning; usage never fails a run.
 */
export function mergeUsageFragments(
  suite: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const dir = usageFragmentDir(env);
  if (!dir) return null;
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    // No eval file ran a case (a listing pass): there is no usage to write.
    return null;
  }
  const entries: UsageSidecarEntry[] = [];
  for (const name of names.sort()) {
    try {
      const parsed = parseEntries(JSON.parse(readFileSync(join(dir, name), "utf-8")));
      if (!parsed) throw new Error("malformed entries");
      entries.push(...parsed);
    } catch (error) {
      console.warn(`usage fragment ${name} skipped: ${errorMessage(error)}`);
    }
  }
  const path = writeUsageSidecar(buildUsageSidecar(suite, entries), env);
  rmSync(dir, { recursive: true, force: true });
  return path;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
