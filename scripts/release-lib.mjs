import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildNpmInvocation } from "./npm-command.mjs";

const BUMP_TYPES = new Set(["major", "minor", "patch"]);

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function bumpSemver(version, bumpType) {
  const parsed = parseSemver(version);
  if (!parsed) throw new Error(`Cannot bump non-semver version "${version}"`);
  const [major, minor, patch] = parsed;
  if (bumpType === "major") return `${major + 1}.0.0`;
  if (bumpType === "minor") return `${major}.${minor + 1}.0`;
  if (bumpType === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Unknown bump type "${bumpType}"`);
}

export const CHANGELOG_FRAGMENTS_DIR = "changelog.d";

function fragmentNumber(name) {
  const match = /^(\d+)/.exec(name);
  return match ? Number(match[1]) : null;
}

// Newest first, matching CHANGELOG.md: higher issue/PR numbers first, then
// unnumbered files, with ties broken by file name.
function compareFragmentNames(a, b) {
  const numberA = fragmentNumber(a);
  const numberB = fragmentNumber(b);
  if (numberA !== numberB) {
    if (numberA === null) return 1;
    if (numberB === null) return -1;
    return numberB - numberA;
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function parseFragmentEntries(content) {
  return content
    .split(/\r\n?|\n/)
    .map((line) => line.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean);
}

/**
 * Reads `changelog.d/*.md` (except README.md). Each non-blank line in a file
 * is one changelog entry. Any other file is rejected so it cannot sit in the
 * directory unreleased.
 */
export function readChangelogFragments(fragmentsDir) {
  if (!existsSync(fragmentsDir)) return [];
  return readdirSync(fragmentsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && !entry.name.startsWith(".") && entry.name.toLowerCase() !== "readme.md",
    )
    .map((entry) => entry.name)
    .sort(compareFragmentNames)
    .map((name) => {
      if (!name.endsWith(".md")) {
        throw new Error(
          `${CHANGELOG_FRAGMENTS_DIR}/${name} is not a changelog fragment; name it <number>-<slug>.md`,
        );
      }
      const entries = parseFragmentEntries(readFileSync(join(fragmentsDir, name), "utf-8"));
      if (entries.length === 0) {
        throw new Error(`Changelog fragment ${CHANGELOG_FRAGMENTS_DIR}/${name} has no entries`);
      }
      return { name, entries };
    });
}

export function updateChangelogForRelease(
  changelogPath,
  version,
  date = new Date().toISOString().split("T")[0],
  entries = [],
) {
  const content = readFileSync(changelogPath, "utf-8");
  if (!content.includes("## [Unreleased]")) {
    throw new Error(`Missing [Unreleased] section in ${changelogPath}`);
  }
  const bullets = entries.map((entry) => `\n\n- ${entry}`).join("");
  // Function replacement keeps `$` in entries literal.
  writeFileSync(
    changelogPath,
    content.replace("## [Unreleased]", () => `## [${version}] - ${date}${bullets}`),
  );
}

export function addUnreleasedSection(changelogPath) {
  const content = readFileSync(changelogPath, "utf-8");
  if (content.includes("## [Unreleased]")) {
    return;
  }
  const updated = content.replace(/^(# Changelog\n\n)/, "$1## [Unreleased]\n\n");
  if (updated === content) {
    throw new Error(`Missing changelog header in ${changelogPath}`);
  }
  writeFileSync(changelogPath, updated);
}

/**
 * Moves fragment entries and the existing [Unreleased] bullets under the
 * version heading, restores an empty [Unreleased], and deletes the folded
 * fragment files. Returns the deleted paths relative to `cwd`.
 */
export function releaseChangelog({ cwd, version, date }) {
  const changelogPath = join(cwd, "CHANGELOG.md");
  const fragmentsDir = join(cwd, CHANGELOG_FRAGMENTS_DIR);
  const fragments = readChangelogFragments(fragmentsDir);
  updateChangelogForRelease(
    changelogPath,
    version,
    date,
    fragments.flatMap((fragment) => fragment.entries),
  );
  addUnreleasedSection(changelogPath);
  for (const fragment of fragments) rmSync(join(fragmentsDir, fragment.name));
  return fragments.map((fragment) => `${CHANGELOG_FRAGMENTS_DIR}/${fragment.name}`);
}

export function parseReleaseArgs(argv) {
  const bumpTypes = argv.filter((arg) => arg !== "--dry-run");
  const [bumpType] = bumpTypes;
  if (bumpTypes.length !== 1 || !BUMP_TYPES.has(bumpType)) {
    return { ok: false, error: "Expected major|minor|patch and optional --dry-run" };
  }
  return { ok: true, bumpType, dryRun: argv.includes("--dry-run") };
}

export function prepareReleaseCandidate({
  bumpType,
  dryRun = false,
  deps,
  date = new Date().toISOString().split("T")[0],
}) {
  const version = bumpSemver(deps.readVersion(), bumpType);
  // A bad fragment must stop the release before the version bump, dry run included.
  deps.checkChangelogFragments?.();
  if (dryRun) return version;

  if (!deps.isWorkingTreeClean()) throw new Error("Release preparation requires a clean tree");
  const branch = deps.currentBranch();
  if (!branch || branch === "main") {
    throw new Error("Create a version PR branch from origin/main before preparing a release");
  }
  if (deps.fetchOriginMain() !== 0 || deps.headSha() !== deps.originMainSha()) {
    throw new Error("Release preparation requires the current origin/main commit");
  }
  if (deps.tagExists(`v${version}`)) throw new Error(`Tag v${version} already exists`);
  if (deps.runBump(bumpType) !== 0) throw new Error("Version bump failed");
  deps.markChangelogReleased(version, date);
  if (deps.commitCandidate(version) !== 0) throw new Error("Version commit failed");
  return version;
}

function defaultRunner(cwd) {
  return (command, args, options = {}) => {
    // Windows ships npm/npx as `.cmd` shims that a `shell: false` spawn cannot
    // execute; route them through the Node entrypoint. git/node commands and an
    // injected runner are passed through unchanged.
    const invocation =
      command === "npm" || command === "npx"
        ? buildNpmInvocation(command, args)
        : { command, args };
    const result = spawnSync(invocation.command, invocation.args, {
      cwd,
      encoding: "utf8",
      shell: false,
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    return {
      status: result.status,
      signal: result.signal,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  };
}

export function createReleaseDeps({ cwd = process.cwd(), runner } = {}) {
  const run = runner ?? defaultRunner(cwd);
  const status = (command, args) => run(command, args)?.status ?? 1;
  const capture = (command, args) => {
    const result = run(command, args, { capture: true });
    if (result.status !== 0) {
      throw new Error(`${command} ${args.join(" ")} failed with status ${result.status}`);
    }
    return (result.stdout ?? "").trim();
  };
  const packageJsonPath = join(cwd, "package.json");
  let foldedFragments = [];

  return {
    isWorkingTreeClean: () => capture("git", ["status", "--porcelain"]) === "",
    currentBranch: () => capture("git", ["branch", "--show-current"]),
    headSha: () => capture("git", ["rev-parse", "HEAD"]),
    originMainSha: () => capture("git", ["rev-parse", "origin/main"]),
    fetchOriginMain: () =>
      status("git", ["fetch", "origin", "main:refs/remotes/origin/main", "--tags"]),
    tagExists: (tag) =>
      status("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`]) === 0 ||
      status("git", ["ls-remote", "--exit-code", "--tags", "origin", `refs/tags/${tag}`]) === 0,
    readVersion: () => JSON.parse(readFileSync(packageJsonPath, "utf-8")).version,
    checkChangelogFragments: () => {
      readChangelogFragments(join(cwd, CHANGELOG_FRAGMENTS_DIR));
    },
    runBump: (bumpType) => status("npm", ["run", `version:${bumpType}`]),
    markChangelogReleased: (version, date) => {
      foldedFragments = releaseChangelog({ cwd, version, date });
    },
    commitCandidate: (version) => {
      const added = status("git", [
        "add",
        "--",
        "package.json",
        "package-lock.json",
        "CHANGELOG.md",
        ...foldedFragments,
      ]);
      if (added !== 0) return added;
      return status("git", ["commit", "-m", `Release v${version}`]);
    },
  };
}
