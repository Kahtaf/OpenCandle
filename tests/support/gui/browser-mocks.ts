import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Page } from "playwright-core";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";

/** The events the real GUI server would project from these entries. */
function chatEvents(entries: unknown, sessionId: unknown) {
  return sessionEntriesToChatEvents((entries ?? []) as SessionEntry[], {
    sessionId: String(sessionId),
  });
}

export function toolRunEntries(toolCallId: string, symbol: string) {
  return [
    {
      type: "message",
      id: `assistant-${symbol.toLowerCase()}-tool`,
      timestamp: new Date().toISOString(),
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: toolCallId,
            name: "get_stock_quote",
            arguments: { symbol },
          },
        ],
      },
    },
    {
      type: "message",
      id: `tool-result-${symbol.toLowerCase()}`,
      timestamp: new Date().toISOString(),
      message: {
        role: "toolResult",
        toolCallId,
        toolName: "get_stock_quote",
        content: [{ type: "text", text: `${symbol} quote` }],
        details: { symbol },
      },
    },
  ];
}

export function longTranscriptEntries(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const turn = index + 1;
    const role = turn % 2 === 0 ? "assistant" : "user";
    const id = `${role}-${turn}`;
    return {
      type: "message",
      id,
      timestamp: new Date().toISOString(),
      message: {
        role,
        content: [
          {
            type: "text",
            text:
              role === "user"
                ? `User turn ${turn}: compare AAPL, MSFT, and NVDA with enough detail for scrolling.`
                : `Assistant turn ${turn}: here is a concise market summary with valuation, momentum, risk, and data quality notes.`,
          },
        ],
      },
    };
  });
}

export async function installMockHttpBootstrap(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const sessionId = overrides.sessionId ?? "mock-session";
  const sessionBootstraps = Object.fromEntries(
    Object.entries((overrides.sessionBootstraps ?? {}) as Record<string, any>).map(
      ([id, snapshot]) => [
        id,
        { ...snapshot, events: snapshot.events ?? chatEvents(snapshot.entries, id) },
      ],
    ),
  );
  const prepared = {
    ...overrides,
    events: overrides.events ?? chatEvents(overrides.entries, sessionId),
    sessionBootstraps,
  };
  await page.addInitScript((mockOverrides) => {
    const bootSessionId = mockOverrides.sessionId ?? "mock-session";
    window.WebSocket = function BrokenWebSocket() {
      throw new TypeError("WebSocket is not a constructor");
    };
    window.fetch = (input) => {
      const rawUrl = typeof input === "string" ? input : input.url;
      const url = new URL(rawUrl, window.location.origin);
      if (url.pathname === "/api/bootstrap") {
        const entries = mockOverrides.entries ?? [];
        return Promise.resolve(
          new Response(
            JSON.stringify({
              role: mockOverrides.role ?? "writer",
              supportsSessionActions: mockOverrides.supportsSessionActions ?? false,
              sessionId: bootSessionId,
              sessions: mockOverrides.sessions ?? [],
              catalog: mockOverrides.catalog ?? { tools: [], workflows: [], providers: [] },
              modelSetup: mockOverrides.modelSetup ?? {
                requirement: "ready",
                providers: [],
                availableModels: [],
              },
              askUserPrompts: mockOverrides.askUserPrompts ?? [],
              snapshot: snapshotPayload(bootSessionId, entries, mockOverrides),
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      const match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/bootstrap$/);
      if (match) {
        const sessionId = decodeURIComponent(match[1]);
        const snapshot = mockOverrides.sessionBootstraps?.[sessionId];
        if (!snapshot) return Promise.resolve(new Response("Not found", { status: 404 }));
        const entries = snapshot.entries ?? [];
        return Promise.resolve(
          new Response(JSON.stringify(snapshotPayload(sessionId, entries, snapshot)), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    };

    function snapshotPayload(sessionId, entries, source) {
      return {
        sessionId,
        catalog: source.catalog ?? { tools: [], workflows: [], providers: [] },
        modelSetup: source.modelSetup ?? {
          requirement: "ready",
          providers: [],
          availableModels: [],
        },
        entries,
        events: source.events,
        state: source.state ?? {
          watchlist: [],
          activeAnalyses: [],
          recentResearch: [],
          dataQuality: { softGaps: [], hardSkips: [] },
        },
      };
    }
  }, prepared);
}

export async function installMockSocket(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const prepared = {
    ...overrides,
    events:
      overrides.events ?? chatEvents(overrides.entries, overrides.sessionId ?? "mock-session"),
  };
  await page.addInitScript((mockOverrides) => {
    const bootSessionId = mockOverrides.sessionId ?? "mock-session";
    class MockWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = MockWebSocket.OPEN;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      sessions = [];

      constructor() {
        super();
        window.__mockWebSocketInstances = window.__mockWebSocketInstances || [];
        window.__mockWebSocketInstances.push(this);
        this.sessions = [...(mockOverrides.sessions ?? [])];
        setTimeout(() => {
          this.onopen?.(new Event("open"));
          this.emit({
            type: "boot",
            role: mockOverrides.role ?? "writer",
            supportsSessionActions: mockOverrides.supportsSessionActions ?? true,
            sessionPersisted: mockOverrides.sessionPersisted ?? false,
            sessionId: bootSessionId,
            // Mirrors the real GUI server's coordinationStateForSession: a
            // follower process never proxies market-state mutations to
            // another process's writer (only chat-run requests are
            // proxied), so it reports coordination.marketStateWritable=false unless a
            // test overrides it. supportsSessionActions stays true for a
            // follower because its chat prompts still queue behind the
            // writer -- see actionSurfaceRole() in runtime-transport.js.
            coordination: mockOverrides.coordination ?? {
              sessionId: bootSessionId,
              status: mockOverrides.role === "follower" ? "syncing" : "ready",
              marketStateWritable: mockOverrides.role !== "follower",
            },
            catalog: mockOverrides.catalog ?? { tools: [], workflows: [], providers: [] },
            modelSetup: mockOverrides.modelSetup ?? {
              requirement: "ready",
              providers: [],
              availableModels: [],
            },
          });
          this.emit({
            type: "state.snapshot",
            sessionId: bootSessionId,
            // Mirrors the real server's buildStateSnapshot(), which also
            // reports sessionPersisted: useGuiConnection's state.snapshot
            // handler re-derives currentSessionPersisted from this message
            // and would otherwise clobber the value the boot message set.
            sessionPersisted: mockOverrides.sessionPersisted ?? false,
            state: mockOverrides.dashboard ?? {
              watchlist: [],
              activeAnalyses: [],
              recentResearch: [],
              dataQuality: { softGaps: [], hardSkips: [] },
            },
            entries: mockOverrides.entries ?? [],
            events: mockOverrides.events,
          });
          this.emit({ type: "sessions", sessions: this.sessions });
        }, 0);
      }

      send(message) {
        window.__wsMessages = window.__wsMessages || [];
        const parsed = JSON.parse(message);
        window.__wsMessages.push(parsed);
        if (parsed.type === "session.rename") {
          this.sessions = this.sessions.map((session) =>
            session.path === parsed.path ? { ...session, name: parsed.name } : session,
          );
          this.emit({ type: "sessions", sessions: this.sessions });
        }
        if (parsed.type === "session.delete") {
          this.sessions = this.sessions.filter((session) => session.path !== parsed.path);
          this.emit({ type: "sessions", sessions: this.sessions });
        }
        if (parsed.type === "model.setup.select_model") {
          this.emit({
            type: "model.setup",
            modelSetup: {
              ...(mockOverrides.modelSetup ?? {}),
              currentModel: `${parsed.provider}/${parsed.modelId}`,
            },
          });
        }
      }

      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new CloseEvent("close"));
      }

      emit(payload) {
        const event = new MessageEvent("message", { data: JSON.stringify(payload) });
        this.dispatchEvent(event);
        this.onmessage?.(event);
      }
    }

    window.WebSocket = MockWebSocket;
  }, prepared);
}

export async function installMockMarketState(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await page.addInitScript((marketStateOverrides) => {
    const emptyMarketState = {
      instrumentCandidates: [],
      watchlist: [],
      portfolio: [],
      alerts: [],
      alertEvents: [],
      alertCheckRuns: [],
      reportTemplates: [],
      reportRuns: [],
      runnerLease: null,
      notifications: [],
      notificationDeliveryAttempts: [],
      quoteSnapshot: null,
    };
    const marketState = { ...emptyMarketState, ...marketStateOverrides };
    window.fetch = (input) => {
      const url = typeof input === "string" ? input : input.url;
      const parsedUrl = new URL(url, window.location.href);
      if (parsedUrl.pathname === "/api/instruments/search") {
        const query = parsedUrl.searchParams.get("q") || "";
        return Promise.resolve(
          new Response(
            JSON.stringify({
              query,
              candidates: marketState.instrumentCandidates,
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      if (parsedUrl.pathname === "/api/market-state") {
        const {
          instrumentCandidates: _instrumentCandidates,
          quoteSnapshot,
          ...snapshot
        } = marketState;
        return Promise.resolve(
          new Response(JSON.stringify(snapshot), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (parsedUrl.pathname === "/api/market-state/quotes") {
        return Promise.resolve(
          new Response(
            JSON.stringify(
              marketState.quoteSnapshot ?? {
                watchlistQuotes: [],
                portfolioQuotes: [],
                portfolioSummary: null,
              },
            ),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404, statusText: "Not found" }));
    };
  }, overrides);
}
