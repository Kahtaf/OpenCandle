import { describe, expect, it, vi } from "vitest";
import { initDatabase } from "../../../src/memory/sqlite.js";
import {
  createSessionCancellationState,
  startSessionRun,
} from "../../../src/pi/session-cancellation.js";
import { loadExtension } from "../../support/extension-api.js";

const { routeMock } = vi.hoisted(() => ({ routeMock: vi.fn() }));

// Force the router await itself to reject so the extension's catch path (not
// route()'s internal fallback) is exercised.
vi.mock("../../../src/routing/router.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/routing/router.js")>();
  return { ...actual, route: routeMock };
});

describe("router rejection cancellation", () => {
  it("does not fall through to the agent when a cancelled router request rejects", async () => {
    const database = initDatabase(":memory:");
    const cancellation = createSessionCancellationState();
    const token = startSessionRun(cancellation);
    routeMock.mockImplementationOnce(async () => {
      token.cancel();
      throw new Error("router request aborted");
    });

    const fake = loadExtension({
      cancellation,
      routerLlmClient: { complete: async () => "{}" },
      stateDatabaseFactory: () => database,
    });

    await fake.startSession();
    const result = await fake.sendInput("reject then stop");

    expect(routeMock).toHaveBeenCalledOnce();
    expect(result).toEqual({ action: "handled" });
    expect(fake.api.appendEntry).toHaveBeenCalledWith(
      "opencandle-run-cancelled",
      expect.objectContaining({ text: "reject then stop" }),
    );
    expect(fake.api.appendEntry).not.toHaveBeenCalledWith("opencandle-router", expect.anything());
    expect(fake.api.sendUserMessage).not.toHaveBeenCalled();
    database.close();
  });
});
