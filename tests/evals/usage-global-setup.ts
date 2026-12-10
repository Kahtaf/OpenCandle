import { clearUsageFragments, mergeUsageFragments } from "./usage.js";

/**
 * Global setup for the `cases` eval project: each eval file's worker writes a
 * usage fragment, and teardown merges them into `cases.usage.json` beside the
 * completion report. It does nothing unless the release front door set a
 * completion path.
 */
export default function setup(): () => void {
  clearUsageFragments();
  return () => {
    const path = mergeUsageFragments("cases");
    if (path) console.log(`Usage sidecar: ${path}`);
  };
}
