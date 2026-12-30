import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";
import type { WorkflowDefinition } from "../../src/runtime/prompt-step.js";
import { SessionCoordinator } from "../../src/runtime/session-coordinator.js";
import { assistantTextEntry, eventBus, userTextEntry } from "./session-entries.js";

export interface ToolScript {
  tool: string;
  args?: Record<string, unknown>;
  /** Undefined models an unavailable result (`details: null`). */
  details?: unknown;
  isError?: boolean;
}

export interface TurnScript {
  tools?: ToolScript[];
  text: string;
}

/**
 * Runs a workflow on the real coordinator with fake timers. `respond` scripts
 * the model's turn for each prompt; `entries` is the chat before the workflow.
 */
export function startWorkflow(
  definition: WorkflowDefinition,
  respond: (prompt: string) => TurnScript,
  entries: SessionEntry[] = [],
) {
  vi.useFakeTimers();
  const coord = new SessionCoordinator();
  const { on, emit } = eventBus();
  const sentPrompts: string[] = [];
  let toolSeq = 0;

  const pi = {
    on,
    sendUserMessage: vi.fn((prompt: string) => {
      sentPrompts.push(prompt);
      entries.push(userTextEntry(prompt));
      const script = respond(prompt);
      setTimeout(() => {
        for (const call of script.tools ?? []) {
          toolSeq += 1;
          const event = { toolCallId: `tc-${toolSeq}`, toolName: call.tool };
          emit("tool_execution_start", { ...event, args: call.args ?? {} });
          emit("tool_execution_end", {
            ...event,
            result: {
              content: [{ type: "text", text: `${call.tool} result` }],
              details: call.details === undefined ? null : call.details,
            },
            isError: call.isError === true,
          });
        }
        emit("message_update", {
          assistantMessageEvent: { type: "text_delta", delta: script.text },
        });
        entries.push(assistantTextEntry(script.text));
      }, 10);
    }),
    appendEntry: vi.fn(),
    sendMessage: vi.fn(),
  };
  const ctx = {
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: { notify: vi.fn() },
    sessionManager: { getEntries: () => entries, getBranch: () => entries },
  };
  coord.executeWorkflow(pi as never, definition, ctx as never);

  return {
    coord,
    pi,
    sentPrompts,
    finish: async (ms = 4000) => {
      await vi.advanceTimersByTimeAsync(ms);
      await coord.waitForActiveWorkflow();
    },
  };
}
