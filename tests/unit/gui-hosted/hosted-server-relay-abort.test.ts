import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";

const input = vi.hoisted(() => ({ current: null as unknown as EventEmitter }));
vi.mock("node:readline", () => ({
  createInterface: () => {
    input.current = Object.assign(new EventEmitter(), { close: vi.fn() });
    return input.current;
  },
}));
vi.mock("../../../gui/hosted/runtime/browser-hosted-gui-runtime.js", () => ({
  BrowserHostedGuiRuntime: { create: vi.fn(async () => ({})) },
}));

const PREFIX = "@@OPENCANDLE@@";
const runtimeEpoch = "0123456789abcdef0123456789abcdef";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("cancels an aborted relay fetch once, even after its response has started", async () => {
  vi.useFakeTimers();
  // The server replaces the global fetch once negotiation settles.
  vi.stubGlobal("fetch", vi.fn());
  vi.stubEnv("OPENCANDLE_RUNTIME_EPOCH", runtimeEpoch);
  vi.stubEnv("OPENCANDLE_PROVIDER_RELAY_URL", "https://relay.example/v1/provider-fetch");
  vi.stubEnv("OPENCANDLE_PROVIDER_RELAY_CLIENT_ID", "fedcba9876543210fedcba9876543210");
  vi.stubEnv("OPENCANDLE_PROVIDER_RELAY_TOKEN", "token.signature");
  vi.stubEnv("OPENCANDLE_PROVIDER_RELAY_TOKEN_EXPIRES_AT", String(Date.now() + 86_400_000));
  const frames: Array<{ type: string; requestId?: string }> = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    const line = String(chunk);
    if (line.startsWith(PREFIX)) frames.push(JSON.parse(line.slice(PREFIX.length)));
    return true;
  });

  await import("../../../gui/hosted/runtime/server.js");
  // The startup health check is a relayed fetch with its own 5 second abort.
  await vi.waitFor(() => expect(frames.some((frame) => frame.type === "browser-fetch")).toBe(true));
  const requestId = frames.find((frame) => frame.type === "browser-fetch")?.requestId;
  input.current.emit(
    "line",
    JSON.stringify({ type: "browser-fetch-start", runtimeEpoch, requestId, status: 200 }),
  );
  const cancels = () =>
    frames.filter((frame) => frame.type === "browser-fetch-cancel" && frame.requestId === requestId)
      .length;
  await vi.advanceTimersByTimeAsync(6_000);
  expect(cancels()).toBe(1);

  await vi.advanceTimersByTimeAsync(10 * 60_000);

  expect(cancels()).toBe(1);
});
