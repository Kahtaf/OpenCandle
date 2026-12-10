// Descriptive token usage and cost for the release summary.
//
// Reads the per-suite `usage` record that tests/scripts/release-eval-evidence.ts
// folds into release-eval-summary.json from each runner's `<suite>.usage.json`
// sidecar. Usage never gates a release: a missing record shows as "not
// measured" and a malformed one as "invalid", and neither is an error. Only
// known fields are copied, each bounded, so the summary cannot carry
// arbitrary runner output.

import { REQUIRED_SUITE_IDS } from "./release-evidence.mjs";

const MAX_ENTRIES = 1000;
const MAX_ID_LENGTH = 500;
const MAX_REASON_LENGTH = 300;
const COUNT_FIELDS = Object.freeze([
  "inputTokens",
  "outputTokens",
  "cacheRead",
  "cacheWrite",
  "totalTokens",
  "costUsd",
]);
const PER_CASE_SUITES = Object.freeze(["product", "competitive:frozen"]);
const MALFORMED = Object.freeze({ status: "invalid", reason: "malformed usage record" });

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value, max) {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

function cleanUsage(value) {
  if (!isPlainObject(value) || typeof value.measured !== "boolean") return null;
  const usage = { measured: value.measured };
  for (const field of COUNT_FIELDS) {
    const count = value[field];
    if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return null;
    usage[field] = count;
  }
  return usage;
}

function cleanEntries(value) {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return null;
  const entries = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) return null;
    const id = boundedString(entry.id, MAX_ID_LENGTH);
    const usage = cleanUsage(entry.usage);
    const router = entry.router === undefined ? undefined : cleanUsage(entry.router);
    if (id === null || usage === null || router === null) return null;
    entries.push({ id, usage, ...(router ? { router } : {}) });
  }
  return entries;
}

function cleanNotMeasured(value) {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) return null;
  const entries = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) return null;
    const id = boundedString(entry.id, MAX_ID_LENGTH);
    const reason = boundedString(entry.reason, MAX_REASON_LENGTH);
    if (id === null || reason === null) return null;
    entries.push({ id, reason });
  }
  return entries;
}

function cleanSuiteUsage(value) {
  if (value === undefined || value === null) {
    return { status: "not_measured", reason: "no usage recorded" };
  }
  if (!isPlainObject(value)) return MALFORMED;
  if (value.status === "not_measured" || value.status === "invalid") {
    const reason = boundedString(value.reason, MAX_REASON_LENGTH);
    if (reason === null || Object.keys(value).some((key) => key !== "status" && key !== "reason")) {
      return MALFORMED;
    }
    return { status: value.status, reason };
  }
  if (value.status !== "measured") return MALFORMED;
  const total = cleanUsage(value.total);
  const router = value.router === undefined ? undefined : cleanUsage(value.router);
  const cases = cleanEntries(value.cases);
  const other = cleanEntries(value.other ?? []);
  const notMeasured = cleanNotMeasured(value.notMeasured ?? []);
  if (total === null || router === null || !cases || !other || !notMeasured) return MALFORMED;
  return { status: "measured", total, ...(router ? { router } : {}), cases, other, notMeasured };
}

/** Bounded, known-field usage per required suite; never throws, never an error. */
export function collectReleaseUsage(raw) {
  const source = isPlainObject(raw) ? raw : {};
  return Object.fromEntries(
    REQUIRED_SUITE_IDS.map((suite) => [suite, cleanSuiteUsage(source[suite])]),
  );
}

const DASH = "–";

function tokens(value) {
  return value.toLocaleString("en-US");
}

function dollars(value) {
  return `$${value.toFixed(4)}`;
}

function cell(text) {
  return String(text)
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

function suiteRow(suite, record) {
  if (record.status !== "measured") {
    const label = record.status === "invalid" ? "invalid" : "not measured";
    return `| ${suite} | ${cell(`${label}: ${record.reason}`)} |${` ${DASH} |`.repeat(7)}`;
  }
  const { total, router, cases } = record;
  const measured = cases.filter((entry) => entry.usage.measured).length;
  // A sidecar can exist with nothing measured (every case threw); its zero
  // counts are not a reading, so they are never shown as tokens or $0.
  if (!total.measured) {
    return `| ${suite} | ${cell(
      `not measured: no case recorded usage (${measured}/${cases.length} cases)`,
    )} |${` ${DASH} |`.repeat(7)}`;
  }
  return [
    suite,
    `measured (${measured}/${cases.length} cases)`,
    tokens(total.inputTokens),
    tokens(total.outputTokens),
    tokens(total.cacheRead),
    tokens(total.cacheWrite),
    tokens(total.totalTokens),
    dollars(total.costUsd),
    routerCost(router),
  ]
    .map(cell)
    .reduce((line, value) => `${line} ${value} |`, "|");
}

function caseRow(label, entry) {
  if (!entry.usage.measured) return `| ${cell(label)} | not measured | ${DASH} | ${DASH} |`;
  return `| ${cell(label)} | ${tokens(entry.usage.totalTokens)} | ${dollars(entry.usage.costUsd)} | ${routerCost(
    entry.router,
  )} |`;
}

function routerCost(router) {
  return router?.measured ? dollars(router.costUsd) : DASH;
}

/** Markdown lines for the release summary's "Usage and cost" section. */
export function renderUsageMarkdown(usage) {
  const lines = [
    "## Usage and cost",
    "",
    "Descriptive only; usage never gates a release. Costs are catalog-derived estimates.",
    "",
    "| Suite | Status | Input tokens | Output tokens | Cache read | Cache write | Total tokens | Cost (USD) | Router cost (USD) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...REQUIRED_SUITE_IDS.map((suite) => suiteRow(suite, usage[suite])),
  ];
  for (const suite of PER_CASE_SUITES) {
    const record = usage[suite];
    if (record?.status !== "measured") continue;
    lines.push(
      "",
      `### ${suite} per case`,
      "",
      "| Case | Total tokens | Cost (USD) | Router cost (USD) |",
      "| --- | ---: | ---: | ---: |",
      ...record.cases.map((entry) => caseRow(entry.id, entry)),
      ...record.other.map((entry) => caseRow(`${entry.id} (outside cases)`, entry)),
    );
    for (const entry of record.notMeasured) {
      lines.push(`- ${cell(entry.id)}: not measured (${cell(entry.reason)})`);
    }
  }
  lines.push("");
  return lines;
}
