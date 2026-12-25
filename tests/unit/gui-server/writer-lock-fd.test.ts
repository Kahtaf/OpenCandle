import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("writer lock fd lifecycle", () => {
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  it("closes the exclusive lock file descriptor after writing", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const closeSync = vi.fn(actualFs.closeSync);
    vi.doMock("node:fs", () => ({ ...actualFs, closeSync }));

    const { acquireWriterLock } = await import("../../../gui/server/writer-lock.js");
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-fd-"));

    try {
      const acquired = await acquireWriterLock(dir, "gui", {
        pid: process.pid,
        staleGraceMs: 1000,
      });

      expect(acquired.role).toBe("writer");
      expect(closeSync).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("still recovers a stale lock after another recovery died halfway", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-claim-"));
    let abandonedClaim: { path: string; content: string } | undefined;
    vi.doMock("node:fs", () => ({
      ...actualFs,
      renameSync: (from: string, to: string) => {
        if (abandonedClaim) return actualFs.renameSync(from, to);
        abandonedClaim = { path: from, content: actualFs.readFileSync(from, "utf8") };
        throw new Error("process killed before the takeover finished");
      },
    }));

    try {
      const { acquireWriterLock, readWriterLock } = await import(
        "../../../gui/server/writer-lock.js"
      );
      const options = { staleGraceMs: 1, isPidAlive: (pid: number) => pid === 3 };
      await acquireWriterLock(dir, "gui", { ...options, pid: 1, ownerId: "crashed" });
      await expect(
        acquireWriterLock(dir, "gui", { ...options, pid: 2, ownerId: "half-recovered" }),
      ).rejects.toThrow("process killed");
      expect(readWriterLock(dir)?.ownerId).toBe("crashed");
      // A killed process cleans nothing up.
      actualFs.writeFileSync(abandonedClaim!.path, abandonedClaim!.content);

      const third = await acquireWriterLock(dir, "tui", { ...options, pid: 3, ownerId: "third" });

      expect(third.role).toBe("writer");
      expect(readWriterLock(dir)?.ownerId).toBe("third");
      expect(actualFs.readdirSync(dir)).toEqual(["writer.lock"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
