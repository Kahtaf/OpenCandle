import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearPendingSessionAction,
  hasAcceptedSessionAction,
  hasPendingSessionAction,
  readSessionActionStoreSnapshot,
  recordAcceptedSessionAction,
  recordPendingSessionAction,
  restoreSessionActionStoreSnapshot,
} from "../../../src/pi/session-action-dedupe.js";
import { acquireWriterLock, migrateWriterLockScope } from "../../../src/pi/session-writer-lock.js";
import { tempDir } from "../../support/temp-dir.js";

function sessionAt(dir: string, sessionFile: string | undefined) {
  return { getSessionFile: () => sessionFile, getSessionDir: () => dir };
}

describe("session action dedupe store", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("persists accepted action ids beside a session file", async () => {
    const dir = tempDir("opencandle-action-dedupe-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    recordAcceptedSessionAction(sessionManager, "action-1");

    expect(hasAcceptedSessionAction(sessionManager, "action-1")).toBe(true);
    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(false);
    expect(hasAcceptedSessionAction(sessionManager, "action-2")).toBe(false);
    const storePath = `${sessionFile}.accepted-actions.json`;
    expect(existsSync(storePath)).toBe(true);
    expect(statSync(storePath).mode & 0o777).toBe(0o600);
  });

  it("rejects reuse of an action id with a different input fingerprint", async () => {
    const dir = tempDir("opencandle-action-fingerprint-");
    const sessionManager = {
      getSessionFile: () => join(dir, "session.jsonl"),
      getSessionDir: () => dir,
    };
    recordAcceptedSessionAction(sessionManager, "action-1", "input-a");

    expect(hasAcceptedSessionAction(sessionManager, "action-1", "input-a")).toBe(true);
    expect(() => hasAcceptedSessionAction(sessionManager, "action-1", "input-b")).toThrow(
      "different input",
    );
  });

  it("treats object prototype names as unused action ids", async () => {
    const dir = tempDir("opencandle-action-prototype-id-");
    const sessionManager = {
      getSessionFile: () => join(dir, "session.jsonl"),
      getSessionDir: () => dir,
    };

    expect(() =>
      recordPendingSessionAction(sessionManager, "constructor", "input-a"),
    ).not.toThrow();
    expect(hasPendingSessionAction(sessionManager, "constructor", "input-a")).toBe(true);
  });

  it("prunes fingerprints with evicted accepted and expired pending actions", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    const dir = tempDir("opencandle-action-fingerprint-prune-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    const fullStore = Array.from({ length: 500 }, (_, index) => `accepted-${index}`);
    restoreSessionActionStoreSnapshot(
      sessionManager,
      JSON.stringify({
        acceptedActionIds: fullStore,
        actionFingerprints: Object.fromEntries(
          fullStore.map((id, index) => [id, `input-${index}`]),
        ),
      }),
    );
    recordAcceptedSessionAction(sessionManager, "accepted-500", "input-500");
    recordPendingSessionAction(sessionManager, "pending-expired", "old-input");

    vi.setSystemTime(new Date("2026-07-01T00:03:00.000Z"));
    recordPendingSessionAction(sessionManager, "pending-current", "current-input");

    const snapshot = readSessionActionStoreSnapshot(sessionManager);
    const parsed = JSON.parse(snapshot?.content ?? "") as {
      acceptedActionIds: string[];
      pendingActionIds: Array<{ id: string }>;
      actionFingerprints: Record<string, string>;
    };
    expect(parsed.acceptedActionIds).toHaveLength(500);
    expect(parsed.acceptedActionIds).not.toContain("accepted-0");
    expect(Object.keys(parsed.actionFingerprints)).toHaveLength(501);
    expect(parsed.actionFingerprints).not.toHaveProperty("accepted-0");
    expect(parsed.actionFingerprints).not.toHaveProperty("pending-expired");
    expect(parsed.actionFingerprints).toMatchObject({
      "accepted-500": "input-500",
      "pending-current": "current-input",
    });

    expect(() =>
      recordPendingSessionAction(sessionManager, "pending-expired", "new-input"),
    ).not.toThrow();
  });

  it("round-trips the canonical action sidecar through an opaque snapshot", async () => {
    const sourceDir = tempDir("opencandle-action-snapshot-source-");
    const targetDir = tempDir("opencandle-action-snapshot-target-");
    const source = {
      getSessionFile: () => join(sourceDir, "session.jsonl"),
      getSessionDir: () => sourceDir,
    };
    const target = {
      getSessionFile: () => join(targetDir, "session.jsonl"),
      getSessionDir: () => targetDir,
    };
    recordAcceptedSessionAction(source, "action-1", "input-a");
    const snapshot = readSessionActionStoreSnapshot(source);

    expect(snapshot).toEqual(expect.objectContaining({ content: expect.any(String) }));
    restoreSessionActionStoreSnapshot(target, snapshot?.content ?? "");
    expect(hasAcceptedSessionAction(target, "action-1", "input-a")).toBe(true);
  });

  it("fails closed when the action sidecar is corrupt", async () => {
    const dir = tempDir("opencandle-action-corrupt-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);
    writeFileSync(`${sessionFile}.accepted-actions.json`, "{truncated", "utf8");

    expect(() => readSessionActionStoreSnapshot(sessionManager)).toThrow();
    expect(() => hasAcceptedSessionAction(sessionManager, "action-1")).toThrow();
  });

  it("migrates accepted action ids when the writer lock moves to the session file", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    const dir = tempDir("opencandle-action-dedupe-migrate-");
    const sessionFile = join(dir, "session.jsonl");
    const fallbackManager = sessionAt(dir, undefined);
    const fileManager = sessionAt(dir, sessionFile);
    await acquireWriterLock(dir, "gui");
    recordPendingSessionAction(fallbackManager, "pending-action", "pending-input", {
      durable: true,
    });
    recordAcceptedSessionAction(fallbackManager, "action-1", "accepted-input");

    expect(migrateWriterLockScope(dir, sessionFile)).toBe(true);

    vi.setSystemTime(new Date("2026-07-01T00:03:00.000Z"));
    expect(hasAcceptedSessionAction(fileManager, "action-1", "accepted-input")).toBe(true);
    expect(() => hasAcceptedSessionAction(fileManager, "action-1", "changed")).toThrow(
      "different input",
    );
    expect(hasPendingSessionAction(fileManager, "pending-action", "pending-input")).toBe(true);
    expect(() => hasPendingSessionAction(fileManager, "pending-action", "changed")).toThrow(
      "different input",
    );
    expect(hasAcceptedSessionAction(fallbackManager, "action-1")).toBe(false);
  });

  it("clears pending action ids after handled failures", async () => {
    const dir = tempDir("opencandle-action-dedupe-clear-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    recordPendingSessionAction(sessionManager, "action-1");

    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(true);

    clearPendingSessionAction(sessionManager, "action-1");

    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(false);
    expect(hasAcceptedSessionAction(sessionManager, "action-1")).toBe(false);
  });

  it("expires stale unresolved pending action ids without accepting them", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    const dir = tempDir("opencandle-action-dedupe-stale-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    recordPendingSessionAction(sessionManager, "action-1");
    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(true);

    vi.setSystemTime(new Date("2026-07-01T00:03:00.000Z"));
    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(false);
    expect(hasAcceptedSessionAction(sessionManager, "action-1")).toBe(false);

    recordPendingSessionAction(sessionManager, "action-1");
    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(true);
    expect(hasAcceptedSessionAction(sessionManager, "action-1")).toBe(false);
  });

  it("retains explicitly durable pending action ids for ambiguous paid-work recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    const dir = tempDir("opencandle-action-dedupe-durable-pending-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    recordPendingSessionAction(sessionManager, "paid-action", "input-a", {
      durable: true,
    });
    vi.setSystemTime(new Date("2026-07-02T00:00:00.000Z"));

    expect(hasPendingSessionAction(sessionManager, "paid-action", "input-a")).toBe(true);
    expect(hasAcceptedSessionAction(sessionManager, "paid-action", "input-a")).toBe(false);
  });

  it("keeps original pending timestamps across unrelated store writes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    const dir = tempDir("opencandle-action-dedupe-restamp-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);

    recordPendingSessionAction(sessionManager, "action-1");

    vi.setSystemTime(new Date("2026-07-01T00:01:30.000Z"));
    recordPendingSessionAction(sessionManager, "action-2");
    recordAcceptedSessionAction(sessionManager, "action-2");

    vi.setSystemTime(new Date("2026-07-01T00:02:30.000Z"));
    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(false);
    expect(hasAcceptedSessionAction(sessionManager, "action-1")).toBe(false);
  });

  it("ignores legacy string pending ids without blocking retries forever", async () => {
    const dir = tempDir("opencandle-action-dedupe-legacy-");
    const sessionFile = join(dir, "session.jsonl");
    const sessionManager = sessionAt(dir, sessionFile);
    const storePath = `${sessionFile}.accepted-actions.json`;
    writeFileSync(
      storePath,
      JSON.stringify({ acceptedActionIds: [], pendingActionIds: ["action-1"] }),
    );

    expect(hasPendingSessionAction(sessionManager, "action-1")).toBe(false);

    recordPendingSessionAction(sessionManager, "action-1");
    const parsed = JSON.parse(readFileSync(storePath, "utf8")) as {
      pendingActionIds?: Array<{ id?: unknown; pendingAtMs?: unknown }>;
    };
    expect(parsed.pendingActionIds).toEqual([
      expect.objectContaining({ id: "action-1", pendingAtMs: expect.any(Number) }),
    ]);
  });
});
