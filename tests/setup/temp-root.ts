import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Gives the whole run one temporary root and removes it at the end. Workers and
 * their children inherit TMPDIR, so folders are gone even when a test fails, a
 * file does not load, or a worker is killed before its own cleanup.
 */
export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), "opencandle-test-run-"));
  const inherited = process.env.TMPDIR;
  process.env.TMPDIR = root;
  return () => {
    if (inherited === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = inherited;
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  };
}
