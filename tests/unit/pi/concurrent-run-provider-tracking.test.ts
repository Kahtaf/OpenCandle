import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import openCandleExtensionCore from "../../../src/pi/opencandle-extension-core.js";
import { withFallback } from "../../../src/providers/with-fallback.js";
import type { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";
import type { WorkflowDefinition } from "../../../src/runtime/workflow-types.js";

// Contract: provider fallback bookkeeping belongs to the run that made the
// provider calls. Two GUI sessions running workflows at the same time in one
// process must never trip each other's provider circuits.

interface FakeSession {
  pi: ExtensionAPI;
  coordinator: SessionCoordinator;
  probe: ToolDefinition;
  primaryCalls: number;
}

const sessions: FakeSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    session.coordinator.cancelActiveWorkflow();
    await session.coordinator.waitForActiveWorkflow();
  }
});

function workflow(): WorkflowDefinition {
  return {
    workflowType: "concurrent_probe",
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
  };
}

/** A queue context whose agent never settles, so the workflow stays active. */
function busyContext() {
  return {
    isIdle: () => false,
    hasPendingMessages: () => false,
    ui: { notify: vi.fn() },
    sessionManager: { getBranch: () => [], getEntries: () => [] },
  };
}

/** Resolve or reject after a macrotask, so concurrent calls interleave. */
function later<T>(settle: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(settle());
      } catch (error) {
        reject(error);
      }
    }, 1);
  });
}

/**
 * One OpenCandle session: its own extension instance and coordinator, with a
 * probe tool that fetches through a primary provider and a backup.
 */
function createSession(primaryFails: boolean): FakeSession {
  const tools: ToolDefinition[] = [];
  const session = { primaryCalls: 0 } as FakeSession;
  const probe: ToolDefinition = {
    name: "get_probe",
    label: "Probe",
    description: "Fetch through a primary provider with a backup.",
    parameters: Type.Object({}),
    execute: async () => {
      const result = await withFallback([
        {
          provider: "probe-primary",
          fn: () => {
            session.primaryCalls += 1;
            return later(() => {
              if (primaryFails) throw new Error("primary down");
              return "primary-data";
            });
          },
        },
        { provider: "probe-backup", fn: () => later(() => "backup-data") },
      ]);
      return {
        content: [{ type: "text", text: result.provider }],
        details: undefined,
      };
    },
  };
  const pi = new Proxy(
    {
      registerTool: (tool: ToolDefinition) => tools.push(tool),
    } as Record<string, unknown>,
    {
      get(target, key: string) {
        target[key] ??= vi.fn();
        return target[key];
      },
    },
  ) as unknown as ExtensionAPI;

  openCandleExtensionCore(pi, {
    toolDefinitions: [probe],
    onCoordinatorCreated: (coordinator) => {
      session.coordinator = coordinator;
    },
  });
  session.pi = pi;
  const registered = tools.find((tool) => tool.name === "get_probe");
  if (!registered) throw new Error("probe tool was not registered");
  session.probe = registered;
  sessions.push(session);
  return session;
}

async function callProbe(session: FakeSession): Promise<string> {
  const result = await session.probe.execute("call", {}, undefined, undefined, {} as never);
  const [block] = result.content;
  return block?.type === "text" ? block.text : "";
}

describe("provider tracking across concurrent sessions", () => {
  it("keeps each run's provider circuit to its own calls when runs interleave", async () => {
    const failing = createSession(true);
    const clean = createSession(false);
    failing.coordinator.executeWorkflow(failing.pi, workflow(), busyContext() as never);
    clean.coordinator.executeWorkflow(clean.pi, workflow(), busyContext() as never);

    const rounds: Array<[string, string]> = [];
    for (let round = 0; round < 3; round += 1) {
      rounds.push(await Promise.all([callProbe(failing), callProbe(clean)]));
    }

    // The failing session falls back each time, and its circuit opens after
    // two primary failures, so its third call skips the primary entirely.
    expect(rounds.map(([failingProvider]) => failingProvider)).toEqual([
      "probe-backup",
      "probe-backup",
      "probe-backup",
    ]);
    expect(failing.primaryCalls).toBe(2);
    // The clean session never saw a failure of its own: every call reaches
    // its healthy primary provider.
    expect(rounds.map(([, cleanProvider]) => cleanProvider)).toEqual([
      "probe-primary",
      "probe-primary",
      "probe-primary",
    ]);
    expect(clean.primaryCalls).toBe(3);
  });
});
