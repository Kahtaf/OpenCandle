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
