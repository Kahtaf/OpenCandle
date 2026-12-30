import { createElement } from "react";
import { vi } from "vitest";

/**
 * Stand-ins for what AppShell is mounted with. Load them from the `vi.mock` factories:
 * `vi.mock("@tanstack/react-router", async () => (await import("../../support/app-shell.js")).routerModule)`.
 */
export const router = {
  location: { pathname: "/", search: {} as Record<string, unknown> },
  navigate: vi.fn(),
};

export const routerModule = {
  useNavigate: () => router.navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: router.location }),
  Link: ({ to, params, children, ...props }) =>
    createElement(
      "a",
      { href: String(to).replace("$section", String(params?.section ?? "")), ...props },
      children,
    ),
};

/** What useGuiConnection returns for a writer with a ready model and no session yet. */
export function idleConnection(overrides: Record<string, unknown> = {}) {
  return {
    role: "writer",
    supportsSessionActions: true,
    currentSessionId: "",
    currentSessionPersisted: false,
    sessions: [],
    sessionSnapshots: {},
    events: [],
    dashboard: null,
    askUserPrompts: [],
    modelSetup: { requirement: "ready", providers: [], availableModels: [] },
    catalog: null,
    coordination: null,
    setToast: vi.fn(),
    send: vi.fn(),
    invokeTool: vi.fn(),
    newSession: vi.fn(),
    loadSession: vi.fn(),
    adoptSessionId: vi.fn(),
    ...overrides,
  };
}

export const idleChatRunModule = {
  useChatRun: () => ({
    runState: "idle",
    lastPrompt: "",
    startChatRun: vi.fn(),
    stopRun: vi.fn(),
  }),
};
