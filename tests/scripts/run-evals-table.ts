import { appendFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { PAID_EVALS_FLAG } from "../../vitest.projects.js";

export interface ResolvedEvalCommand {
  suite: string;
  description: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface EvalSuiteInfo {
  id: string;
  description: string;
  envFlags: string[];
}

export interface SuiteResult {
  suite: string;
  exitCode: number;
}

interface EvalSuite extends EvalSuiteInfo {
  resolve(argv: string[]): ResolvedEvalCommand;
}

const SUITES: EvalSuite[] = [
  {
    id: "cases",
    description: "Vitest eval cases",
    envFlags: [
      "EVAL_TIER",
      "OPENCANDLE_LIVE_MULTI_TURN_EVAL",
      "OPENCANDLE_RUN_KNOWN_FAIL_EVALS",
      "OPENCANDLE_EVAL_KNOWN_FAIL_E2",
    ],
    resolve(argv) {
      const options = parseOptions(argv, ["tier", "known-fail"]);
      const env: Record<string, string> = { [PAID_EVALS_FLAG]: "1" };
      if (options.tier) env.EVAL_TIER = options.tier;
      if (options["known-fail"] === "e1") {
        env.EVAL_TIER = "usually";
        env.OPENCANDLE_LIVE_MULTI_TURN_EVAL = "1";
        env.OPENCANDLE_RUN_KNOWN_FAIL_EVALS = "1";
      } else if (options["known-fail"] === "e2") {
        env.EVAL_TIER = "usually";
        env.OPENCANDLE_EVAL_KNOWN_FAIL_E2 = "1";
      } else if (options["known-fail"]) {
        throw new Error(`Unknown known-fail "${options["known-fail"]}". Expected e1 or e2.`);
      }
      return command("cases", "vitest", ["run", "--project", "evals"], env);
    },
  },
  {
    id: "product",
    description: "Full-session product evals",
    envFlags: [
      "PRODUCT_EVAL_CASE",
      "PRODUCT_EVAL_FAMILY",
      "PRODUCT_EVAL_INCLUDE_OPT_IN",
      "PRODUCT_EVAL_LIMIT",
    ],
    resolve(argv) {
      const options = parseOptions(argv, ["case", "family", "limit"], ["include-opt-in"]);
      return command("product", "tsx", ["tests/scripts/run-product-evals.ts"], {
        ...valueEnv(options, "case", "PRODUCT_EVAL_CASE"),
        ...valueEnv(options, "family", "PRODUCT_EVAL_FAMILY"),
        ...(options["include-opt-in"] === "1" ? { PRODUCT_EVAL_INCLUDE_OPT_IN: "1" } : {}),
        ...valueEnv(options, "limit", "PRODUCT_EVAL_LIMIT"),
      });
    },
  },
  {
    id: "competitive",
    description: "Competitive finance benchmark",
    envFlags: [
      "COMPETITIVE_PROMPT_COUNT",
      "COMPETITIVE_PROMPT_SEED",
      "OPENCANDLE_COMPETITIVE_PROVIDER",
      "OPENCANDLE_COMPETITIVE_MODEL",
      "OPENCANDLE_COMPETITIVE_PANEL",
    ],
    resolve(argv) {
      const options = parseOptions(argv, ["provider", "model", "count", "seed"]);
      return command("competitive", "tsx", ["tests/scripts/run-competitive-finance-eval.ts"], {
        ...valueEnv(options, "provider", "OPENCANDLE_COMPETITIVE_PROVIDER"),
        ...valueEnv(options, "model", "OPENCANDLE_COMPETITIVE_MODEL"),
        ...valueEnv(options, "count", "COMPETITIVE_PROMPT_COUNT"),
        ...valueEnv(options, "seed", "COMPETITIVE_PROMPT_SEED"),
      });
    },
  },
  {
    id: "competitive:frozen",
    description: "Frozen competitive release panel",
    envFlags: [
      "OPENCANDLE_COMPETITIVE_PANEL",
      "OPENCANDLE_COMPETITIVE_PROVIDER",
      "OPENCANDLE_COMPETITIVE_MODEL",
    ],
    resolve(argv) {
      const options = parseOptions(argv, ["provider", "model"]);
      return command(
        "competitive:frozen",
        "tsx",
        ["tests/scripts/run-competitive-finance-eval.ts"],
        {
          OPENCANDLE_COMPETITIVE_PANEL: "frozen",
          ...valueEnv(options, "provider", "OPENCANDLE_COMPETITIVE_PROVIDER"),
          ...valueEnv(options, "model", "OPENCANDLE_COMPETITIVE_MODEL"),
        },
      );
    },
  },
  {
    id: "router-live",
    description: "Live router fixture eval",
    envFlags: ["OPENCANDLE_ROUTER_PROVIDER", "OPENCANDLE_ROUTER_MODEL"],
    resolve(argv) {
      const options = parseOptions(argv, ["provider", "model"]);
      return command("router-live", "tsx", ["tests/scripts/run-live-router-eval.ts"], {
        ...valueEnv(options, "provider", "OPENCANDLE_ROUTER_PROVIDER"),
        ...valueEnv(options, "model", "OPENCANDLE_ROUTER_MODEL"),
      });
    },
  },
  {
    id: "release",
    description: "Run the release eval cadence",
    envFlags: [],
    resolve() {
      return command("release", "node", ["<internal-release-sequence>"]);
    },
  },
];

export const RELEASE_SEQUENCE = ["router-live", "cases", "product", "competitive:frozen"] as const;

export function listEvalSuites(): EvalSuiteInfo[] {
  return SUITES.map(({ id, description, envFlags }) => ({ id, description, envFlags }));
}

export function suiteListText(): string {
  return listEvalSuites()
    .map((suite) => {
      const flags = suite.envFlags.length > 0 ? ` [${suite.envFlags.join(", ")}]` : "";
      return `${suite.id.padEnd(24)} ${suite.description}${flags}`;
    })
    .join("\n");
}

export function resolveEvalCommand(suiteId: string, argv: string[]): ResolvedEvalCommand {
  const suite = SUITES.find((entry) => entry.id === suiteId);
  if (!suite) {
    throw new Error(`Unknown eval suite "${suiteId}". Available suites:\n${suiteListText()}`);
  }
  return suite.resolve(argv);
}

export function snapshotRunReports(runsDir: string): Set<string> {
  try {
    return new Set(
      readdirSync(runsDir)
        .filter((name) => name !== "index.jsonl")
        .sort(),
    );
  } catch {
    return new Set();
  }
}

export function diffRunReports(
  runsDir: string,
  before: Set<string>,
  cwd = process.cwd(),
): string[] {
  return [...snapshotRunReports(runsDir)]
    .filter((name) => !before.has(name))
    .map((name) => relative(cwd, join(runsDir, name)))
    .sort();
}

export function appendRunIndexEntry(input: {
  cwd: string;
  suite: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number;
  reports: string[];
  argv: string[];
}): string {
  const runsDir = join(input.cwd, "tests", "evals", "runs");
  mkdirSync(runsDir, { recursive: true });
  const path = join(runsDir, "index.jsonl");
  appendFileSync(
    path,
    `${JSON.stringify({
      suite: input.suite,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      exitCode: input.exitCode,
      reports: input.reports,
      argv: input.argv,
    })}\n`,
    "utf-8",
  );
  return path;
}

export interface ReleaseSummary {
  exitCode: number;
  rows: Array<SuiteResult & { status: "PASS" | "FAIL" }>;
  problems: string[];
}

export function summarizeReleaseResults(results: SuiteResult[]): ReleaseSummary {
  const rows = results.map((result) => ({
    ...result,
    status: isCleanExit(result.exitCode) ? ("PASS" as const) : ("FAIL" as const),
  }));

  const problems: string[] = [];
  if (results.length === 0) {
    problems.push("no suite results were provided");
  }

  const counts = new Map<string, number>();
  for (const result of results) {
    counts.set(result.suite, (counts.get(result.suite) ?? 0) + 1);
    if (!Number.isInteger(result.exitCode)) {
      problems.push(
        `suite "${result.suite}" returned a non-integer exit code (${String(result.exitCode)})`,
      );
    }
  }

  const expected = new Set<string>(RELEASE_SEQUENCE);
  for (const suite of RELEASE_SEQUENCE) {
    const count = counts.get(suite) ?? 0;
    if (count === 0) {
      problems.push(`missing result for suite "${suite}"`);
    } else if (count > 1) {
      problems.push(`duplicate results for suite "${suite}" (${count} found)`);
    }
  }
  for (const suite of counts.keys()) {
    if (!expected.has(suite)) {
      problems.push(`unexpected suite "${suite}"`);
    }
  }

  return {
    rows,
    problems,
    exitCode: problems.length === 0 && rows.every((row) => row.status === "PASS") ? 0 : 1,
  };
}

function isCleanExit(exitCode: number): boolean {
  return Number.isInteger(exitCode) && exitCode === 0;
}

/**
 * Collapses a `spawnSync` result into the exit code the front door should
 * propagate. A null status means the child was signaled, timed out, or failed
 * to spawn; every one of those is a failure, never a clean exit. A non-null
 * signal is authoritative even if a contradictory status of 0 is present.
 */
export function resolveChildExitCode(result: {
  status: number | null;
  signal?: NodeJS.Signals | null;
  error?: unknown;
}): number {
  if (result.error) return 1;
  if (result.signal) return 1;
  return result.status ?? 1;
}

function command(
  suite: string,
  commandName: string,
  args: string[],
  env: Record<string, string> = {},
): ResolvedEvalCommand {
  const info = SUITES.find((entry) => entry.id === suite);
  return {
    suite,
    description: info?.description ?? suite,
    command: commandName,
    args,
    env,
  };
}

const OPTION_VALUES: Record<string, RegExp> = {
  tier: /^(always|usually)$/,
  limit: /^[1-9]\d*$/,
  count: /^[1-9]\d*$/,
};

/** Refuses anything it does not know: an ignored filter would run the full paid suite. */
function parseOptions(
  argv: string[],
  valueNames: string[],
  flagNames: string[] = [],
): Record<string, string | undefined> {
  const { values } = parseArgs({
    args: argv,
    options: {
      ...Object.fromEntries(valueNames.map((name) => [name, { type: "string" as const }])),
      ...Object.fromEntries(flagNames.map((name) => [name, { type: "boolean" as const }])),
    },
  });
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      const valid = OPTION_VALUES[name] ?? /\S/;
      if (typeof value === "string" && !valid.test(value)) {
        throw new Error(`Option '--${name}' does not accept "${value}"`);
      }
      return [name, value === true ? "1" : (value as string)];
    }),
  );
}

function valueEnv(
  options: Record<string, string | undefined>,
  optionName: string,
  envName: string,
): Record<string, string> {
  const value = options[optionName];
  return value !== undefined ? { [envName]: value } : {};
}
