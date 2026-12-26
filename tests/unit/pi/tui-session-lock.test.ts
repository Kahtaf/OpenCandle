import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireWriterLock, readWriterLock } from "../../../src/pi/session-writer-lock.js";
import { TuiSessionLock } from "../../../src/pi/tui-session-lock.js";

const coordinator = { endpoint: "http://127.0.0.1:1", secret: "secret" };

describe("terminal session lock", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "opencandle-tui-lock-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function newChat() {
    const manager = SessionManager.create(dir, dir);
    return { manager, file: manager.getSessionFile() as string };
  }

  async function terminalOn(manager: SessionManager) {
    const lock = new TuiSessionLock(manager, coordinator);
    expect((await lock.acquire()).role).toBe("writer");
    return lock;
  }

  it("keeps the chat it has when the next one is owned by another window", async () => {
    const current = newChat();
    const owned = newChat();
    const lock = await terminalOn(current.manager);
    // The parent process stands in for another live window.
    await acquireWriterLock(owned.file, "gui", { pid: process.ppid, ownerId: "gui" });

    expect(lock.refusalFor(owned.file)).toMatch(/open in another OpenCandle window/);
    await expect(lock.switchTo(owned.manager, async () => "opened")).rejects.toThrow(
      /open in another OpenCandle window/,
    );

    expect(lock.sessionManager).toBe(current.manager);
    expect(readWriterLock(current.file)?.pid).toBe(process.pid);
    expect(readWriterLock(owned.file)?.ownerId).toBe("gui");
  });

  it("holds both chats while the next one opens, and only the old one if that fails", async () => {
    const current = newChat();
    const next = newChat();
    const lock = await terminalOn(current.manager);

    await expect(
      lock.switchTo(next.manager, async () => {
        expect(readWriterLock(current.file)?.pid).toBe(process.pid);
        expect(readWriterLock(next.file)?.pid).toBe(process.pid);
        throw new Error("could not open");
      }),
    ).rejects.toThrow("could not open");

    expect(readWriterLock(current.file)?.pid).toBe(process.pid);
    expect(readWriterLock(next.file)).toBeNull();
  });

  it("continues after what the last owner wrote before letting go of the chat", async () => {
    const saved = newChat();
    saved.manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
    saved.manager.appendMessage(answer("first answer"));
    const readEarly = SessionManager.open(saved.file, dir);
    const lastEntry = saved.manager.appendMessage(answer("late answer"));

    const lock = await terminalOn(newChat().manager);
    await lock.switchTo(readEarly, async () => {});

    expect(readEarly.getLeafId()).toBe(lastEntry);
  });
});

function answer(text: string) {
  return {
    role: "assistant" as const,
    content: [{ type: "text" as const, text }],
    api: "openai-completions" as const,
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: 1,
  };
}
