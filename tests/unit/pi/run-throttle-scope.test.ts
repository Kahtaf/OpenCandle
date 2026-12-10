import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentRunThrottle, type RunThrottle } from "../../../src/infra/throttle.js";
import openCandleExtensionCore from "../../../src/pi/opencandle-extension-core.js";
import type { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";

// Contract (#373): the rate-limit wait budget and cooldowns belong to one run.
// Calls in the same run share them; the next user prompt starts fresh; a
// workflow's step prompts share the workflow's.

let coordinators: SessionCoordinator[] = [];

afterEach(async () => {
  for (const coordinator of coordinators) {
    coordinator.cancelActiveWorkflow();
    await coordinator.waitForActiveWorkflow();
  }
  coordinators = [];
});

function createSession() {
  const tools: ToolDefinition[] = [];
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  let coordinator!: SessionCoordinator;
  const pi = new Proxy(
    {
      registerTool: (tool: ToolDefinition) => tools.push(tool),
      on: (event: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
    } as Record<string, unknown>,
    {
      get(target, key: string) {
        target[key] ??= vi.fn();
        return target[key];
      },
    },
  ) as unknown as ExtensionAPI;
  const probe: ToolDefinition = {
    name: "get_probe",
    label: "Probe",
    description: "Reports the run throttle it sees.",
    parameters: Type.Object({}),
    execute: async () => ({ content: [], details: currentRunThrottle() }),
  };
  openCandleExtensionCore(pi, {
    toolDefinitions: [probe],
    onCoordinatorCreated: (created) => {
      coordinator = created;
    },
  });
  coordinators.push(coordinator);
  const registered = tools.find((tool) => tool.name === "get_probe");
  if (!registered) throw new Error("probe tool was not registered");
  return {
    pi,
    coordinator,
    async throttle(): Promise<RunThrottle | undefined> {
      const result = await registered.execute("call", {}, undefined, undefined, {} as never);
      return result.details as RunThrottle | undefined;
    },
    async agentStart(): Promise<void> {
      for (const handler of handlers.get("agent_start") ?? [])
        await handler({ type: "agent_start" }, {});
    },
  };
}

function busyContext() {
  return {
    isIdle: () => false,
    hasPendingMessages: () => false,
    ui: { notify: vi.fn() },
    sessionManager: { getBranch: () => [], getEntries: () => [] },
  };
}

describe("run throttle scope", () => {
  it("shares one throttle across a run's calls and starts a fresh one for the next prompt", async () => {
    const session = createSession();
    await session.agentStart();

    const first = await session.throttle();
    expect(first).toBeDefined();
    expect(await session.throttle()).toBe(first);

    await session.agentStart();
    expect(await session.throttle()).not.toBe(first);
  });

  it("keeps a workflow's throttle across its step prompts", async () => {
    const session = createSession();
    session.coordinator.executeWorkflow(
      session.pi,
      {
        workflowType: "throttle_probe",
        steps: [
          {
            stepType: "first",
            description: "first step",
            prompt: "probe prompt",
            skippable: false,
            requiredInputs: [],
            expectedOutputs: [],
          },
        ],
      },
      busyContext() as never,
    );

    const first = await session.throttle();
    expect(first).toBeDefined();
    await session.agentStart();
    expect(await session.throttle()).toBe(first);
  });
});
