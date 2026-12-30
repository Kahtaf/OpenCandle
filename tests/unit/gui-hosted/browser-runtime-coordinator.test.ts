import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserRuntimeCoordinator } from "../../../gui/hosted/src/runtime/browser-runtime-coordinator.js";
import { createBrowserRuntimeHost } from "../../../gui/hosted/src/runtime/browser-runtime-host.js";
import { memoryStorage } from "../../support/memory-storage.js";

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  static messages: unknown[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(private readonly name: string) {
    const peers = FakeBroadcastChannel.channels.get(name) ?? new Set();
    peers.add(this);
    FakeBroadcastChannel.channels.set(name, peers);
  }

  postMessage(data: unknown) {
    FakeBroadcastChannel.messages.push(structuredClone(data));
    for (const peer of FakeBroadcastChannel.channels.get(this.name) ?? []) {
      if (peer !== this) queueMicrotask(() => peer.onmessage?.({ data: structuredClone(data) }));
    }
  }

  close() {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }
}

class YieldIgnoringBroadcastChannel extends FakeBroadcastChannel {
  postMessage(data: unknown) {
    if (
      data &&
      typeof data === "object" &&
      "type" in data &&
      data.type === "writer-yield-request"
    ) {
      return;
    }
    super.postMessage(data);
  }
}

class FakeLockManager {
  private held = false;
  private queue: Array<(lock: object) => void> = [];

  request(_name: string, callback: (lock: object) => Promise<void>) {
    return new Promise<void>((resolve, reject) => {
      const run = (lock: object) => {
        this.held = true;
        void callback(lock)
          .then(resolve, reject)
          .finally(() => {
            this.held = false;
            const next = this.queue.shift();
            if (next) queueMicrotask(() => next({ name: "writer" }));
          });
      };
      if (this.held) this.queue.push(run);
      else run({ name: "writer" });
    });
  }
}

const CREDENTIAL_KEY = "opencandle.hosted.credentials.v1";

function sessionCredential(apiKey: string) {
  return JSON.stringify({
    version: 2,
    credentials: { openai: { apiKey, storageMode: "session" } },
  });
}

/** The real host, which reads credentials itself, without booting a WebContainer. */
function credentialHost(storage: Storage, sessionStorage: Storage) {
  return Object.assign(createBrowserRuntimeHost({ storage, sessionStorage, dataStore: {} }), {
    prewarm: vi.fn(),
    request: vi.fn(async () => ({})),
    dispose: vi.fn(),
  });
}

/** Two tabs share localStorage and the writer lock but not sessionStorage. */
async function openCredentialTabs(writerSessionStorage: Storage, followerSessionStorage: Storage) {
  const locks = new FakeLockManager();
  const storage = memoryStorage();
  const open = async (sessionStorage: Storage) => {
    const tab = createBrowserRuntimeCoordinator({
      createHost: () => credentialHost(storage, sessionStorage),
      lockManager: locks,
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      sessionStorage,
    });
    await tab.ready();
    await settle();
    return tab;
  };
  const writer = await open(writerSessionStorage);
  const follower = await open(followerSessionStorage);
  expect(writer.getRole()).toBe("writer");
  expect(follower.getRole()).toBe("follower");
  return { writer, follower };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

/** What a page passes to its coordinator; tabs opened from one object share the lock and storage. */
function tabOptions(createHost: () => object, overrides: Record<string, unknown> = {}) {
  return {
    createHost,
    lockManager: new FakeLockManager(),
    channelFactory: (name: string) => new FakeBroadcastChannel(name),
    storage: memoryStorage(),
    ...overrides,
  };
}

async function openTwoTabs(options: ReturnType<typeof tabOptions>) {
  const first = createBrowserRuntimeCoordinator(options);
  const second = createBrowserRuntimeCoordinator(options);
  await Promise.all([first.ready(), second.ready()]);
  const [writer, follower] = first.getRole() === "writer" ? [first, second] : [second, first];
  return { first, second, writer, follower };
}

/** Records what a page listens for, and lets a test send those events. */
function fakeEventTarget<E = void>() {
  const listeners = new Map<string, Set<(event: E) => void>>();
  return {
    listeners,
    addEventListener(type: string, listener: (event: E) => void) {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener(type: string, listener: (event: E) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, event: E) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
}

beforeEach(() => {
  FakeBroadcastChannel.channels.clear();
  FakeBroadcastChannel.messages = [];
});

describe("browser runtime coordinator", () => {
  it("delivers live clarification events from its writer and unsubscribes when disposed", async () => {
    const listeners = new Set<(event: unknown) => void>();
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({
        subscribe: (listener: (event: unknown) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose: vi.fn(),
      }),
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage: memoryStorage(),
    });
    const received: unknown[] = [];
    coordinator.subscribe((event: unknown) => received.push(event));
    try {
      await coordinator.ready();
      const prompt = { id: "question-1", sessionId: "session-1", question: "Which ticker?" };
      const events = [
        { type: "ask_user.prompt", prompt },
        { type: "ask_user.resolved", prompt: { ...prompt, status: "answered", answer: "AAPL" } },
      ];
      for (const event of events) for (const listener of listeners) listener(event);
      expect(
        received.filter((event) =>
          String((event as { type: string }).type).startsWith("ask_user."),
        ),
      ).toEqual(events);
    } finally {
      await coordinator.dispose();
    }
    expect(listeners.size).toBe(0);
  });

  it("elects one writer and gives a follower mutation to its initiating tab", async () => {
    const calls: unknown[] = [];
    const prewarm = vi.fn();
    const createHost = vi.fn(() => ({
      getModelSetup: () => ({ requirement: "ready", hosted: true }),
      prewarm,
      request: async (_operation: string, payload: unknown) => {
        calls.push(payload);
        return { sessionId: "session-1", sessions: [], snapshot: {}, checkpoint: {} };
      },
      handleCommand: vi.fn(),
      dispose: vi.fn(),
    }));
    const options = tabOptions(createHost, { requestTimeoutMs: 1_000 });
    const { first, second, writer, follower } = await openTwoTabs(options);

    expect([first.getRole(), second.getRole()].sort()).toEqual(["follower", "writer"]);
    expect(createHost).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledOnce();
    await follower.request("gui", { action: "new_session" });
    await settle();
    expect(calls).toEqual([{ action: "bootstrap" }, { action: "new_session" }]);
    expect(follower.getRole()).toBe("writer");

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("does not clone the durable checkpoint into a follower bootstrap response", async () => {
    const options = tabOptions(
      () => ({
        request: vi.fn(async () => ({
          sessionId: "session-1",
          sessions: [],
          snapshot: {},
          checkpoint: { sessions: [{ content: "durable-session-data" }] },
        })),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 1_000 },
    );
    const { writer, follower } = await openTwoTabs(options);

    await expect(follower.request("gui", { action: "bootstrap" })).resolves.toMatchObject({
      sessionId: "session-1",
      sessions: [],
      snapshot: {},
    });
    await expect(follower.request("gui", { action: "bootstrap" })).resolves.not.toHaveProperty(
      "checkpoint",
    );

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("uses the durable writer hint when a new follower misses the status handshake", async () => {
    const options = tabOptions(
      () => ({
        request: vi.fn(async () => ({ sessionId: "session-1", sessions: [], snapshot: {} })),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 1_000 },
    );
    const writer = createBrowserRuntimeCoordinator(options);
    await writer.ready();

    const follower = createBrowserRuntimeCoordinator({
      ...options,
      channelFactory: (name: string) => {
        const channel = new FakeBroadcastChannel(name);
        let listener: ((event: { data: unknown }) => void) | null = null;
        Object.defineProperty(channel, "onmessage", {
          configurable: true,
          get: () => listener,
          set: (next) => {
            listener = (event) => {
              if (
                event.data &&
                typeof event.data === "object" &&
                "type" in event.data &&
                event.data.type === "writer-status"
              ) {
                return;
              }
              next?.(event);
            };
          },
        });
        return channel;
      },
    });
    await follower.ready();

    await expect(follower.request("gui", { action: "bootstrap" })).resolves.toMatchObject({
      sessionId: "session-1",
    });
    expect(follower.getRole()).toBe("follower");

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("promotes the follower with a newer epoch and ignores stale responses", async () => {
    let hostNumber = 0;
    const options = tabOptions(
      () => ({
        request: vi.fn(async () => ({ hostNumber: ++hostNumber })),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 1_000 },
    );
    const { writer, follower } = await openTwoTabs(options);
    const initialEpoch = writer.getEpoch();

    await writer.dispose();
    await settle();
    expect(follower.getRole()).toBe("writer");
    expect(follower.getEpoch()).toBeGreaterThan(initialEpoch);

    await follower.dispose();
  });

  it("does not hand a session-only credential to an independently opened follower", async () => {
    const { writer, follower } = await openCredentialTabs(
      memoryStorage({ [CREDENTIAL_KEY]: sessionCredential("session-only-key") }),
      memoryStorage(),
    );
    expect(writer.getModelSetup().requirement).toBe("ready");

    await writer.dispose();
    await settle();

    expect(follower.getRole()).toBe("writer");
    expect(follower.getModelSetup().requirement).toBe("api_key");
    expect(JSON.stringify(FakeBroadcastChannel.messages)).not.toContain("session-only-key");
    await follower.dispose();
  });

  it("never sends credentials in response to an unauthenticated hello", async () => {
    const options = tabOptions(
      () => ({
        request: vi.fn(),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      {
        sessionStorage: memoryStorage({ [CREDENTIAL_KEY]: sessionCredential("session-only-key") }),
      },
    );
    const writer = createBrowserRuntimeCoordinator(options);
    await writer.ready();
    FakeBroadcastChannel.messages = [];

    const attacker = new FakeBroadcastChannel("opencandle-hosted-coordination-v1");
    attacker.postMessage({
      channel: "opencandle-hosted-coordination-v1",
      from: "attacker-controlled-tab",
      type: "hello",
    });
    await settle();

    expect(JSON.stringify(FakeBroadcastChannel.messages)).not.toContain("session-only-key");

    attacker.close();
    await writer.dispose();
  });

  it("purges session credentials from every open tab", async () => {
    const firstSession = memoryStorage();
    const secondSession = memoryStorage();
    firstSession.setItem(
      "opencandle.hosted.credentials.v1",
      JSON.stringify({
        version: 2,
        credentials: { openai: { apiKey: "first", storageMode: "session" } },
      }),
    );
    secondSession.setItem(
      "opencandle.hosted.credentials.v1",
      JSON.stringify({
        version: 2,
        credentials: { openai: { apiKey: "second", storageMode: "session" } },
      }),
    );
    const base = tabOptions(() => ({
      request: vi.fn(),
      streamRequest: vi.fn(),
      handleCommand: vi.fn(async () => ({ cleared: true })),
      dispose: vi.fn(),
    }));
    const first = createBrowserRuntimeCoordinator({ ...base, sessionStorage: firstSession });
    const second = createBrowserRuntimeCoordinator({ ...base, sessionStorage: secondSession });
    await Promise.all([first.ready(), second.ready()]);
    const follower = first.getRole() === "follower" ? first : second;

    await follower.handleCommand({ type: "hosted.data.clear_secrets" });
    await settle();

    expect(firstSession.getItem("opencandle.hosted.credentials.v1")).toBeNull();
    expect(secondSession.getItem("opencandle.hosted.credentials.v1")).toBeNull();
    await Promise.all([first.dispose(), second.dispose()]);
  });

  it("forwards a follower model refresh without changing writer ownership", async () => {
    const handleCommand = vi.fn(async () => ({ modelSetup: { requirement: "ready" } }));
    const options = tabOptions(() => ({
      request: vi.fn(),
      handleCommand,
      getModelSetup: vi.fn(() => ({ requirement: "ready", hosted: true })),
      dispose: vi.fn(),
    }));
    const { writer, follower } = await openTwoTabs(options);

    await expect(follower.handleCommand({ type: "model.setup.refresh" })).resolves.toEqual({
      modelSetup: { requirement: "ready" },
    });
    expect(follower.getRole()).toBe("follower");
    expect(writer.getRole()).toBe("writer");
    expect(handleCommand).toHaveBeenCalledWith({ type: "model.setup.refresh" });

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("promotes the requesting follower through an older waiter before saving locally", async () => {
    const hostCommands: Array<ReturnType<typeof vi.fn>> = [];
    const options = tabOptions(
      () => {
        const handleCommand = vi.fn(async () => ({ configured: true }));
        hostCommands.push(handleCommand);
        return {
          request: vi.fn(),
          handleCommand,
          getModelSetup: vi.fn(() => ({ requirement: "ready", hosted: true })),
          dispose: vi.fn(),
        };
      },
      { requestTimeoutMs: 1_000 },
    );
    const first = createBrowserRuntimeCoordinator(options);
    const second = createBrowserRuntimeCoordinator(options);
    const requester = createBrowserRuntimeCoordinator(options);
    await Promise.all([first.ready(), second.ready(), requester.ready()]);

    expect(first.getRole()).toBe("writer");
    expect(second.getRole()).toBe("follower");
    expect(requester.getRole()).toBe("follower");

    await expect(
      requester.handleCommand({
        type: "model.setup.save_api_key",
        provider: "openai",
        apiKey: "requesting-tab-only-secret",
      }),
    ).resolves.toEqual({ configured: true });

    expect(requester.getRole()).toBe("writer");
    expect(hostCommands).toHaveLength(3);
    expect(hostCommands[0]).not.toHaveBeenCalled();
    expect(hostCommands[1]).not.toHaveBeenCalled();
    expect(hostCommands[2]).toHaveBeenCalledWith({
      type: "model.setup.save_api_key",
      provider: "openai",
      apiKey: "requesting-tab-only-secret",
    });
    expect(JSON.stringify(FakeBroadcastChannel.messages)).not.toContain(
      "requesting-tab-only-secret",
    );

    await Promise.all([first.dispose(), second.dispose(), requester.dispose()]);
  });

  it("uses only the promoted tab's own session credential", async () => {
    const { writer, follower } = await openCredentialTabs(
      memoryStorage(),
      memoryStorage({ [CREDENTIAL_KEY]: sessionCredential("own-session-key") }),
    );
    expect(writer.getModelSetup().requirement).toBe("api_key");

    await writer.dispose();
    await settle();

    expect(follower.getRole()).toBe("writer");
    expect(follower.host.readModelCredentials().openai.apiKey).toBe("own-session-key");
    await follower.dispose();
  });

  it("uses a session key replaced since page load when a tab retakes the writer role", async () => {
    const storage = memoryStorage();
    const sessionStorage = memoryStorage({ [CREDENTIAL_KEY]: sessionCredential("first-key") });
    const createHost = vi.fn(() => credentialHost(storage, sessionStorage));
    const coordinator = createBrowserRuntimeCoordinator({
      createHost,
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      sessionStorage,
    });
    await coordinator.ready();
    expect(coordinator.host.readModelCredentials().openai.apiKey).toBe("first-key");

    // The host saved a replacement, then another tab asked for the writer role.
    sessionStorage.setItem(CREDENTIAL_KEY, sessionCredential("replacement-key"));
    coordinator.releaseWriter?.();
    await vi.waitFor(() => expect(createHost).toHaveBeenCalledTimes(2));
    expect(coordinator.host.readModelCredentials().openai.apiKey).toBe("replacement-key");

    // A key saved as persistent leaves nothing in session storage to restore.
    sessionStorage.removeItem(CREDENTIAL_KEY);
    coordinator.releaseWriter?.();
    await vi.waitFor(() => expect(createHost).toHaveBeenCalledTimes(3));
    expect(coordinator.host.readModelCredentials()).toEqual({});
    await coordinator.dispose();
  });

  it("retries an in-flight market read with the promoted writer instead of failing it", async () => {
    let hostNumber = 0;
    const options = tabOptions(
      () => {
        const ownHostNumber = ++hostNumber;
        return {
          request: vi.fn(async (_operation: string, payload: { action?: string }) => {
            if (ownHostNumber === 1) return new Promise(() => {});
            if (payload?.action === "bootstrap") {
              return { sessionId: "session-1", sessions: [], snapshot: {} };
            }
            return { indices: [{ symbol: "^GSPC", status: "ok", price: 6310.12 }] };
          }),
          handleCommand: vi.fn(),
          dispose: vi.fn(),
        };
      },
      { requestTimeoutMs: 10_000 },
    );
    const { writer, follower } = await openTwoTabs(options);

    const forwarded = follower.request("gui", { action: "market_indices" });
    await settle();
    await writer.dispose();

    // The retry must land on the promoted writer promptly, not after the
    // 10s request deadline.
    await expect(forwarded).resolves.toMatchObject({
      indices: [{ symbol: "^GSPC", status: "ok" }],
    });
    expect(follower.getRole()).toBe("writer");
    await follower.dispose();
  });

  it("retries a forwarded read that the yielding writer's host rejects during teardown", async () => {
    let hostNumber = 0;
    const options = tabOptions(
      () => {
        const ownHostNumber = ++hostNumber;
        let rejectPending: (error: Error) => void = () => {};
        return {
          request: vi.fn((_operation: string, payload: { action?: string }) =>
            ownHostNumber === 1
              ? new Promise((_resolve, reject) => {
                  rejectPending = reject;
                })
              : Promise.resolve(
                  payload?.action === "market_state"
                    ? { watchlist: ["AAPL"] }
                    : { sessionId: "session-1", sessions: [], snapshot: {} },
                ),
          ),
          handleCommand: vi.fn(),
          // The real host rejects its in-flight requests while it stops.
          dispose: vi.fn(async () => {
            rejectPending(new Error("Hosted runtime restarted"));
            await settle();
          }),
        };
      },
      { requestTimeoutMs: 10_000 },
    );
    const { first, second, follower } = await openTwoTabs(options);

    const read = follower.request("gui", { action: "market_state" });
    void read.catch(() => {});
    await settle();
    await follower.request("gui", { action: "new_session" });

    await expect(read).resolves.toEqual({ watchlist: ["AAPL"] });
    expect(follower.getRole()).toBe("writer");
    await Promise.all([first.dispose(), second.dispose()]);
  });

  it("recovers first reads forwarded to a stale writer hint when this tab takes the lock", async () => {
    const storage = memoryStorage();
    // A previous page unloaded without clearing its hint, so the new page
    // starts as a follower of a writer that no longer exists.
    storage.setItem("opencandle.hosted.runtime-epoch.v1", "1");
    storage.setItem(
      "opencandle.hosted.runtime-writer.v1",
      JSON.stringify({ epoch: 1, writerId: "departed-tab" }),
    );
    let grantLock!: () => void;
    const lockGranted = new Promise<void>((resolve) => {
      grantLock = resolve;
    });
    const locks = {
      request(_name: string, callback: (lock: object) => Promise<void>) {
        return lockGranted.then(() => callback({ name: "writer" }));
      },
    };
    const request = vi.fn(async (_operation: string, payload: { action?: string }) => {
      if (payload?.action === "market_indices") {
        return { indices: [{ symbol: "^GSPC", status: "ok", price: 6310.12 }] };
      }
      return { sessionId: "session-1", sessions: [], snapshot: {} };
    });
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({ request, handleCommand: vi.fn(), dispose: vi.fn() }),
      lockManager: locks,
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      requestTimeoutMs: 10_000,
    });
    await coordinator.ready();
    expect(coordinator.getRole()).toBe("follower");

    const indices = coordinator.request("gui", { action: "market_indices" });
    const marketState = coordinator.request("gui", { action: "market_state" });
    await settle();
    grantLock();

    await expect(indices).resolves.toMatchObject({
      indices: [{ symbol: "^GSPC", status: "ok" }],
    });
    await expect(marketState).resolves.toMatchObject({ sessionId: "session-1" });
    expect(coordinator.getRole()).toBe("writer");
    await coordinator.dispose();
  });

  it("clears its own writer hint synchronously when disposal starts", async () => {
    const storage = memoryStorage();
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({
        request: vi.fn(),
        handleCommand: vi.fn(),
        // Page teardown rarely lets an asynchronous host disposal finish.
        dispose: vi.fn(() => new Promise<void>(() => {})),
      }),
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      requestTimeoutMs: 1_000,
    });
    await coordinator.ready();
    expect(storage.getItem("opencandle.hosted.runtime-writer.v1")).not.toBeNull();

    void coordinator.dispose();

    expect(storage.getItem("opencandle.hosted.runtime-writer.v1")).toBeNull();
  });

  it("drops its writer hint when the page is hidden into the back/forward cache", async () => {
    const storage = memoryStorage();
    const eventTarget = fakeEventTarget<{ persisted?: boolean }>();
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({ request: vi.fn(), handleCommand: vi.fn(), dispose: vi.fn() }),
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      eventTarget,
    });
    await coordinator.ready();
    const hintKey = "opencandle.hosted.runtime-writer.v1";
    const ownHint = storage.getItem(hintKey);
    expect(ownHint).not.toBeNull();

    // A cached page is frozen and cannot answer forwarded reads, so the next
    // page load must not start as its follower.
    eventTarget.dispatch("pagehide", { persisted: true });
    expect(storage.getItem(hintKey)).toBeNull();

    // Restored from the cache while still holding the writer lock: advertise
    // ownership again for other tabs.
    eventTarget.dispatch("pageshow", { persisted: true });
    expect(storage.getItem(hintKey)).toBe(ownHint);

    await coordinator.dispose();
    expect(eventTarget.listeners.get("pagehide")?.size ?? 0).toBe(0);
    expect(eventTarget.listeners.get("pageshow")?.size ?? 0).toBe(0);
  });

  it("yields instead of re-advertising a stale writer restored from the back/forward cache", async () => {
    const storage = memoryStorage();
    const eventTarget = fakeEventTarget<{ persisted?: boolean }>();
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({ request: vi.fn(), handleCommand: vi.fn(), dispose: vi.fn() }),
      // The first grant is ours; once released, the other tab holds the lock.
      lockManager: {
        grants: 0,
        request(_name: string, callback: (lock: object) => Promise<void>) {
          this.grants += 1;
          if (this.grants > 1) return new Promise<void>(() => {});
          return callback({ name: "writer" });
        },
      },
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage,
      eventTarget,
    });
    await coordinator.ready();
    expect(coordinator.getRole()).toBe("writer");
    const hintKey = "opencandle.hosted.runtime-writer.v1";
    const epochKey = "opencandle.hosted.runtime-epoch.v1";

    eventTarget.dispatch("pagehide", { persisted: true });
    // While this page sat in the cache, another tab became the writer.
    const nextEpoch = coordinator.getEpoch() + 1;
    const otherHint = JSON.stringify({ epoch: nextEpoch, writerId: "other-tab" });
    storage.setItem(epochKey, String(nextEpoch));
    storage.setItem(hintKey, otherHint);

    eventTarget.dispatch("pageshow", { persisted: true });
    await settle();

    expect(storage.getItem(hintKey)).toBe(otherHint);
    expect(coordinator.getRole()).toBe("follower");
    expect(coordinator.getEpoch()).toBe(nextEpoch);
    await coordinator.dispose();
  });

  it("moves a timed-out market read to the visible follower", async () => {
    let hostNumber = 0;
    const options = tabOptions(
      () => {
        const ownHostNumber = ++hostNumber;
        return {
          request: vi.fn(async () => {
            if (ownHostNumber === 1) return new Promise(() => {});
            return { watchlist: [{ symbol: "AAPL" }] };
          }),
          handleCommand: vi.fn(),
          dispose: vi.fn(),
        };
      },
      { requestTimeoutMs: 25 },
    );
    const { writer, follower } = await openTwoTabs(options);

    await expect(follower.request("gui", { action: "market_state" })).resolves.toEqual({
      watchlist: [{ symbol: "AAPL" }],
    });
    expect(follower.getRole()).toBe("writer");

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("moves a timed-out read-only command to the visible follower", async () => {
    let hostNumber = 0;
    const commands: Array<ReturnType<typeof vi.fn>> = [];
    const options = tabOptions(
      () => {
        const ownHostNumber = ++hostNumber;
        const handleCommand = vi.fn(async () => {
          if (ownHostNumber === 1) return new Promise(() => {});
          return { modelSetup: { requirement: "ready" } };
        });
        commands.push(handleCommand);
        return {
          request: vi.fn(async () => ({ sessionId: "session-1", sessions: [], snapshot: {} })),
          handleCommand,
          dispose: vi.fn(),
        };
      },
      { requestTimeoutMs: 25 },
    );
    const { writer, follower } = await openTwoTabs(options);

    await expect(follower.handleCommand({ type: "model.setup.refresh" })).resolves.toEqual({
      modelSetup: { requirement: "ready" },
    });
    expect(follower.getRole()).toBe("writer");
    expect(commands).toHaveLength(2);

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("replaces a failed writer takeover status instead of leaving switching progress", async () => {
    const locks = new FakeLockManager();
    const storage = memoryStorage();
    const options = {
      createHost: () => ({
        request: vi.fn(() => new Promise(() => {})),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      lockManager: locks,
      channelFactory: (name: string) => new YieldIgnoringBroadcastChannel(name),
      storage,
      requestTimeoutMs: 25,
    };
    const { writer, follower } = await openTwoTabs(options);
    const progress: unknown[] = [];
    const unsubscribe = follower.subscribe((message) => {
      if (message?.type === "runtime-progress") progress.push(message);
    });

    await expect(
      follower.request("gui", { action: "load_session", sessionId: "session-to-load" }),
    ).rejects.toThrow("did not release the browser runtime");
    expect(progress).toContainEqual(
      expect.objectContaining({
        phase: "error",
        error: "The active hosted tab did not release the browser runtime",
      }),
    );

    unsubscribe();
    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("tears down the writer host before dispose resolves", async () => {
    let finishHostDispose!: () => void;
    const hostDisposed = new Promise<void>((resolve) => {
      finishHostDispose = resolve;
    });
    const disposeHost = vi.fn(() => hostDisposed);
    const coordinator = createBrowserRuntimeCoordinator({
      createHost: () => ({
        request: vi.fn(),
        handleCommand: vi.fn(),
        dispose: disposeHost,
      }),
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage: memoryStorage(),
      requestTimeoutMs: 1_000,
    });
    await coordinator.ready();

    let settled = false;
    const disposal = coordinator.dispose().then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(disposeHost).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    finishHostDispose();
    await disposal;
  });

  it("holds the writer lock until asynchronous host teardown completes", async () => {
    let finishFirstHostDispose!: () => void;
    const firstHostDisposed = new Promise<void>((resolve) => {
      finishFirstHostDispose = resolve;
    });
    const createHost = vi
      .fn()
      .mockImplementationOnce(() => ({
        request: vi.fn(),
        handleCommand: vi.fn(),
        dispose: vi.fn(() => firstHostDisposed),
      }))
      .mockImplementation(() => ({
        request: vi.fn(),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }));
    const options = tabOptions(createHost, { requestTimeoutMs: 1_000 });
    const first = createBrowserRuntimeCoordinator(options);
    await first.ready();
    const second = createBrowserRuntimeCoordinator(options);
    await second.ready();

    const disposal = first.dispose();
    await settle();

    expect(createHost).toHaveBeenCalledTimes(1);
    expect(second.getRole()).toBe("follower");

    finishFirstHostDispose();
    await disposal;
    await settle();

    expect(second.getRole()).toBe("writer");
    expect(createHost).toHaveBeenCalledTimes(2);
    await second.dispose();
  });

  it("invalidates hosted subscribers when browser connectivity changes", async () => {
    const eventTarget = fakeEventTarget();
    const coordinator = createBrowserRuntimeCoordinator(
      tabOptions(() => ({ request: vi.fn(), handleCommand: vi.fn(), dispose: vi.fn() }), {
        eventTarget,
      }),
    );
    await coordinator.ready();
    const subscriber = vi.fn();
    coordinator.subscribe(subscriber);

    eventTarget.dispatch("offline");

    expect(subscriber).toHaveBeenCalledWith(
      expect.objectContaining({ type: "invalidate", reason: "network" }),
    );
    await coordinator.dispose();
  });

  it("preserves the offline read-only role returned by the browser host", async () => {
    const coordinator = createBrowserRuntimeCoordinator(
      tabOptions(() => ({
        request: vi.fn(async () => ({
          role: "offline",
          sessionId: "session-1",
          sessions: [],
          snapshot: {},
          coordination: { writable: false, ownerKind: "offline" },
        })),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      })),
    );
    await coordinator.ready();

    await expect(coordinator.request("gui", { action: "bootstrap" })).resolves.toMatchObject({
      role: "offline",
      coordination: { writable: false, ownerKind: "offline" },
    });
    await coordinator.dispose();
  });

  it("opens another saved chat offline without moving the runtime between tabs", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const createHost = vi.fn(() => ({
      request: vi.fn(async (_operation: string, payload: { sessionId: string }) => ({
        role: "offline",
        sessionId: payload.sessionId,
        sessions: [],
        snapshot: {},
      })),
      dispose: vi.fn(),
    }));
    const options = {
      createHost,
      lockManager: new FakeLockManager(),
      channelFactory: (name: string) => new FakeBroadcastChannel(name),
      storage: memoryStorage(),
      requestTimeoutMs: 1_000,
    };
    const writer = createBrowserRuntimeCoordinator(options);
    await writer.ready();
    const follower = createBrowserRuntimeCoordinator(options);
    try {
      await follower.ready();

      await expect(
        follower.request("gui", { action: "load_session", sessionId: "session-2" }),
      ).resolves.toMatchObject({ role: "offline", sessionId: "session-2" });
      expect([writer.getRole(), follower.getRole()]).toEqual(["writer", "follower"]);
      expect(createHost).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      await Promise.all([writer.dispose(), follower.dispose()]);
    }
  });

  it("streams chunks to the promoted tab before the run ends", async () => {
    let finishStream!: () => void;
    const streamRequest = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
              finishStream = () => {
                controller.enqueue(new TextEncoder().encode("second"));
                controller.close();
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const options = tabOptions(
      () => ({
        request: vi.fn(),
        streamRequest,
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 1_000 },
    );
    const { writer, follower } = await openTwoTabs(options);
    const response = await follower.streamRequest("gui", { action: "chat_run" });
    const reader = response.body!.getReader();

    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toBe("first");
    finishStream();
    const secondChunk = await reader.read();
    expect(new TextDecoder().decode(secondChunk.value)).toBe("second");
    await expect(reader.read()).resolves.toMatchObject({ done: true });

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("promotes the initiating follower before it starts a chat stream", async () => {
    const streamRequest = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const options = tabOptions(
      () => ({
        request: vi.fn(),
        streamRequest,
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 20 },
    );
    const { writer, follower } = await openTwoTabs(options);
    const response = await follower.streamRequest("gui", { action: "chat_run" });
    expect(await response.text()).toBe("first");
    await vi.waitFor(() => expect(follower.getRole()).toBe("writer"));
    expect(streamRequest).toHaveBeenCalledTimes(1);

    await Promise.all([writer.dispose(), follower.dispose()]);
  });

  it("does not invalidate followers after a read-only forwarded bootstrap", async () => {
    const options = tabOptions(
      () => ({
        request: vi.fn(async () => ({
          sessionId: "session-1",
          sessions: [],
          snapshot: {},
          checkpoint: {},
        })),
        streamRequest: vi.fn(),
        handleCommand: vi.fn(),
        dispose: vi.fn(),
      }),
      { requestTimeoutMs: 1_000 },
    );
    const { writer, follower } = await openTwoTabs(options);
    FakeBroadcastChannel.messages = [];

    await follower.request("gui", { action: "bootstrap" });
    await follower.request("gui", { action: "market_quotes" });
    await settle();

    expect(
      FakeBroadcastChannel.messages.filter((message: any) => message.type === "invalidate"),
    ).toHaveLength(0);
    await Promise.all([writer.dispose(), follower.dispose()]);
  });
});
