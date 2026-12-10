import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCliExecutable } from "../../../scripts/make-cli-executable.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function nonExecutableCli(): string {
  const dir = mkdtempSync(join(tmpdir(), "oc-make-cli-executable-"));
  tempDirs.push(dir);
  const path = join(dir, "cli.js");
  writeFileSync(path, "#!/usr/bin/env node\n");
  chmodSync(path, 0o644);
  return path;
}

describe("make-cli-executable", () => {
  it.skipIf(process.platform === "win32")(
    "makes the built CLI executable for owner, group and others on POSIX",
    () => {
      const path = nonExecutableCli();
      expect(statSync(path).mode & 0o111).toBe(0);

      makeCliExecutable({ platform: "linux", path });

      expect(statSync(path).mode & 0o777).toBe(0o755);
    },
  );

  it("leaves the file mode alone on Windows", () => {
    const path = nonExecutableCli();
    const chmod = vi.fn();

    makeCliExecutable({ platform: "win32", chmod, path });

    expect(chmod).not.toHaveBeenCalled();
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o644);
  });
});
