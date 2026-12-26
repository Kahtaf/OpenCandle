import { mkdtempSync, readdirSync } from "node:fs";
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

  it("still recovers a stale lock after another process died while writing its claim", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-half-claim-"));
    let killed = false;
    vi.doMock("node:fs", () => ({
      ...actualFs,
      writeFileSync: (...args: Parameters<typeof actualFs.writeFileSync>) => {
        if (killed) throw new Error("process killed");
        actualFs.writeFileSync(...args);
      },
      // A killed process cleans nothing up.
      rmSync: (...args: Parameters<typeof actualFs.rmSync>) => {
        if (!killed) actualFs.rmSync(...args);
      },
    }));

    try {
      const { acquireWriterLock, readWriterLock } = await import(
        "../../../gui/server/writer-lock.js"
      );
      const options = { staleGraceMs: 1, isPidAlive: (pid: number) => pid === 3 };
      await acquireWriterLock(dir, "gui", { ...options, pid: 1, ownerId: "crashed" });
      killed = true;
      await expect(
        acquireWriterLock(dir, "gui", { ...options, pid: 2, ownerId: "killed" }),
      ).rejects.toThrow("process killed");
      expect(readWriterLock(dir)?.ownerId).toBe("crashed");
      killed = false;

      const third = await acquireWriterLock(dir, "tui", { ...options, pid: 3, ownerId: "third" });

      expect(third.role).toBe("writer");
      expect(readWriterLock(dir)?.ownerId).toBe("third");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("recovers a stale lock on a file system without hard links", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-nolink-"));
    vi.doMock("node:fs", () => ({
      ...actualFs,
      linkSync: () => {
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      },
    }));

    try {
      const { acquireWriterLock } = await import("../../../gui/server/writer-lock.js");
      const options = { staleGraceMs: 1, isPidAlive: (pid: number) => pid === 2 };
      await acquireWriterLock(dir, "gui", { ...options, pid: 1, ownerId: "crashed" });

      const next = await acquireWriterLock(dir, "tui", { ...options, pid: 2, ownerId: "next" });

      expect(next.role).toBe("writer");
      expect(readdirSync(dir)).toEqual(["writer.lock"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("says why a new lock cannot be written", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-full-"));
    vi.doMock("node:fs", () => ({
      ...actualFs,
      writeFileSync: () => {
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
          code: "ENOSPC",
        });
      },
    }));

    try {
      const { acquireWriterLock } = await import("../../../gui/server/writer-lock.js");

      await expect(acquireWriterLock(dir, "tui", { staleGraceMs: 1 })).rejects.toThrow(
        /cannot write the session lock .*writer\.lock: ENOSPC: no space left on device/,
      );
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the held lock when a refresh fails on a full disk", async () => {
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
    // A full disk still lets the file be opened, which truncates it, before the write fails.
    const writeFileSync = vi.fn((...args: Parameters<typeof actualFs.writeFileSync>) => {
      if (typeof args[0] === "number") return actualFs.writeFileSync(...args);
      actualFs.writeFileSync(args[0], "");
      throw new Error("ENOSPC: no space left on device");
    });
    vi.doMock("node:fs", () => ({ ...actualFs, writeFileSync }));

    const { acquireWriterLock, readWriterLock, refreshWriterLock } = await import(
      "../../../gui/server/writer-lock.js"
    );
    const dir = mkdtempSync(join(tmpdir(), "opencandle-lock-full-"));

    try {
      const { lock } = await acquireWriterLock(dir, "gui");

      expect(() => refreshWriterLock(dir)).toThrow("ENOSPC");
      expect(readWriterLock(dir)).toEqual(lock);
      expect(readdirSync(dir)).toEqual(["writer.lock"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
