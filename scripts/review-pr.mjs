// `npm run review:pr [-- autoreview args]`: the Codex version preflight, then
// autoreview. Args forwarded after `--` reach both, so the preflight runs only
// when the effective reviewer set (`--engine`, `--reviewers`, `--panel`,
// AUTOREVIEW_ENGINE) includes Codex, and probes a forwarded `--codex-bin`.

import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  checkCodexVersion,
  MIN_CODEX_VERSION,
  reviewCodexEnv,
  reviewUsesCodex,
} from "./check-codex-version.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const AUTOREVIEW = fileURLToPath(
  new URL("../.agents/skills/autoreview/scripts/autoreview", import.meta.url),
);

/** Fixed review:pr arguments; forwarded args follow, so autoreview lets them override. */
export const AUTOREVIEW_BASE_ARGS = [
  "--mode",
  "branch",
  "--model",
  "codex=gpt-6.1-sol",
  "--prompt-file",
  ".agents/skills/autoreview/references/opencandle-review.md",
  "--parallel-tests",
  "npm run gates:full",
];

/**
 * Run autoreview (`command`) and return its exit code: its own code, or 1 when
 * it could not start or was killed by a signal, so review:pr never passes a
 * review that did not finish.
 */
export function runAutoreviewCommand(command, args) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: "inherit" });
  if (result.error) {
    console.error(`Could not run autoreview: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

const defaults = {
  check: (env) => checkCodexVersion(MIN_CODEX_VERSION, { env }),
  runAutoreview: (args) => runAutoreviewCommand(AUTOREVIEW, args),
  logError: (message) => console.error(message),
};

/** Run the preflight when Codex reviews, then autoreview; returns the exit code. */
export function runReviewPr(args, env = process.env, deps = {}) {
  const { check, runAutoreview, logError } = { ...defaults, ...deps };
  if (reviewUsesCodex(env, args)) {
    try {
      const result = check(reviewCodexEnv(env, args));
      if (!result.ok) {
        logError(result.message);
        return 1;
      }
    } catch (error) {
      logError(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  return runAutoreview([...AUTOREVIEW_BASE_ARGS, ...args]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runReviewPr(process.argv.slice(2)));
}
