import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, vi } from "vitest";

/** Creates a folder that is removed when the current test ends. Works in `beforeEach` too. */
export function tempDir(prefix = "opencandle-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Gives the current test its own empty OpenCandle home. */
export function tempHome(): string {
  const home = tempDir("opencandle-test-home-");
  vi.stubEnv("OPENCANDLE_HOME", home);
  return home;
}
