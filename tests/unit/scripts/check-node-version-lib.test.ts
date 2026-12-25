import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { getUnsupportedNodeVersionMessage } from "../../../scripts/check-node-version-lib.mjs";
import { ensureNativeDependency } from "../../../src/infra/native-dependencies.js";
import { getUnsupportedNodeVersionMessage as getRuntimeUnsupportedNodeVersionMessage } from "../../../src/infra/node-version.js";

const staleAbiError = () =>
  new Error(
    "was compiled against a different Node.js version using NODE_MODULE_VERSION 127. This version of Node.js requires NODE_MODULE_VERSION 141.",
  );

describe("repo default Node version", () => {
  const pinned = (file: string) =>
    readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8").trim();

  it.each([".nvmrc", ".node-version"])("%s pins a version both guards accept", (file) => {
    expect(getUnsupportedNodeVersionMessage(pinned(file))).toBeNull();
    expect(getRuntimeUnsupportedNodeVersionMessage(pinned(file))).toBeNull();
  });

  it("names the pinned version in both unsupported-version messages", () => {
    const advice = `the repo default is Node ${pinned(".nvmrc")} via \`nvm use\``;
    expect(getUnsupportedNodeVersionMessage("20.19.0")).toContain(advice);
    expect(getRuntimeUnsupportedNodeVersionMessage("20.19.0")).toContain(advice);
  });
});

describe("native dependency repair", () => {
  it("rebuilds the named dependency once and retries when a native binding has a stale Node ABI", async () => {
    const load = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(staleAbiError())
      .mockResolvedValueOnce(undefined);
    const rebuild = vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined);
    const log = vi.fn<(message: string) => void>();

    await expect(
      ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log }),
    ).resolves.toBeUndefined();

    expect(rebuild.mock.calls).toEqual([["better-sqlite3"]]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain(
      "Attempting `npm rebuild better-sqlite3` before continuing",
    );
  });

  it("does not rebuild when the binding already loads", async () => {
    const load = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const rebuild = vi.fn<(name: string) => Promise<void>>();

    await ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log: vi.fn() });

    expect(load).toHaveBeenCalledTimes(1);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("rethrows a non-ABI load error unchanged without rebuilding", async () => {
    const original = new Error("Cannot find module 'better-sqlite3'");
    const load = vi.fn<() => Promise<void>>().mockRejectedValue(original);
    const rebuild = vi.fn<(name: string) => Promise<void>>();
    const log = vi.fn();

    await expect(
      ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log }),
    ).rejects.toBe(original);

    expect(rebuild).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("fails with repair guidance when the rebuild does not fix the ABI mismatch", async () => {
    const load = vi.fn<() => Promise<void>>().mockRejectedValue(staleAbiError());
    const rebuild = vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined);

    await expect(
      ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log: vi.fn() }),
    ).rejects.toThrow(
      new RegExp(
        `better-sqlite3 native binding was built for a different Node ABI[\\s\\S]*Automatic rebuild did not repair the native binding\\. Run \`npm install\` under Node ${process.versions.node.replaceAll(".", "\\.")} and retry\\.`,
      ),
    );

    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("rethrows a different error raised by the post-rebuild load unchanged", async () => {
    const afterRebuild = new Error("EACCES: permission denied");
    const load = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(staleAbiError())
      .mockRejectedValueOnce(afterRebuild);
    const rebuild = vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined);

    await expect(
      ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log: vi.fn() }),
    ).rejects.toBe(afterRebuild);
  });

  it("does not retry the load when the rebuild itself fails", async () => {
    const rebuildFailure = new Error("npm rebuild better-sqlite3 failed with exit code 1.");
    const load = vi.fn<() => Promise<void>>().mockRejectedValue(staleAbiError());
    const rebuild = vi.fn<(name: string) => Promise<void>>().mockRejectedValue(rebuildFailure);

    await expect(
      ensureNativeDependency({ dependencyName: "better-sqlite3", load, rebuild, log: vi.fn() }),
    ).rejects.toBe(rebuildFailure);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
