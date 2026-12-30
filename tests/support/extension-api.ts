import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";
import openCandleExtension from "../../src/pi/opencandle-extension.js";

type EventHandler = (...args: any[]) => any;
type Command = {
  description?: string;
  handler: (args: string, ctx: unknown) => Promise<void>;
};

/** Loads the OpenCandle extension into a fake Pi that records what it registers and sends. */
export function loadExtension(options?: Parameters<typeof openCandleExtension>[1]) {
  const tools: any[] = [];
  const commands = new Map<string, Command>();
  const handlers = new Map<string, EventHandler[]>();
  const api = {
    on(event: string, handler: EventHandler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerTool: (tool: unknown) => tools.push(tool),
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    registerShortcut: vi.fn(),
    registerFlag: vi.fn(),
    getFlag: vi.fn(),
    registerMessageRenderer: vi.fn(),
    sendMessage: vi.fn(),
    sendUserMessage: vi.fn(),
    appendEntry: vi.fn(),
    setSessionName: vi.fn(),
    getSessionName: vi.fn(),
    setLabel: vi.fn(),
    exec: vi.fn(),
    getActiveTools: vi.fn(),
    getAllTools: vi.fn(),
    setActiveTools: vi.fn(),
    getCommands: vi.fn(),
    setModel: vi.fn(),
    getThinkingLevel: vi.fn(),
    setThinkingLevel: vi.fn(),
    registerProvider: vi.fn(),
    unregisterProvider: vi.fn(),
  };
  openCandleExtension(api as unknown as ExtensionAPI, options);

  /** Calls the first handler registered for the event, as Pi would. */
  const fire = (type: string, event: object, ctx: object = {}) =>
    handlers.get(type)![0]({ type, ...event }, ctx);

  return {
    api,
    tools,
    commands,
    handlers,
    fire,
    startSession: (sessionId = "sid") =>
      fire(
        "session_start",
        {},
        {
          hasUI: false,
          sessionManager: { getSessionId: () => sessionId },
          ui: { notify: vi.fn() },
        },
      ),
    /** A message typed into an idle session without history. */
    sendInput: (text: string) =>
      fire(
        "input",
        { text, source: "interactive" },
        {
          isIdle: () => true,
          ui: { notify: vi.fn() },
          model: { id: "m" },
          sessionManager: { getBranch: () => [], getSessionId: () => "sid" },
        },
      ),
    /** What the extension stored in the session under this custom entry type. */
    entries: (customType: string) =>
      api.appendEntry.mock.calls.filter(([type]) => type === customType).map(([, data]) => data),
  };
}
