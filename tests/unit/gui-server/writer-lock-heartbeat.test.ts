import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWriterLockHeartbeat } from "../../../gui/server/writer-lock.js";
import { refreshWriterLock } from "../../../src/pi/session-writer-lock.js";

vi.mock("../../../src/pi/session-writer-lock.js", () => ({ refreshWriterLock: vi.fn() }));

describe("GUI writer-lock heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("warns and keeps refreshing after a refresh cannot write the lock file", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(refreshWriterLock).mockImplementationOnce(() => {
      throw new Error("ENOSPC: no space left on device");
    });

    // An error thrown from a timer callback is uncaught and exits the server.
    const heartbeat = startWriterLockHeartbeat("/sessions/chat.jsonl");
    expect(() => vi.advanceTimersByTime(5_000)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ENOSPC"));

    vi.advanceTimersByTime(5_000);
    clearInterval(heartbeat);
    expect(refreshWriterLock).toHaveBeenCalledTimes(2);
    expect(refreshWriterLock).toHaveBeenCalledWith("/sessions/chat.jsonl");
  });
});
