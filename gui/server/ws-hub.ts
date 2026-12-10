import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { probeProviderStatus } from "../../src/onboarding/provider-status.js";
import { getProvider, type ProviderId } from "../../src/onboarding/providers.js";
import {
  clearProviderOnboardingEntry,
  loadOnboardingState,
  saveOnboardingState,
} from "../../src/onboarding/state.js";
import type { ChatEvent } from "../shared/chat-events.js";
import type { BackgroundQuoteRefreshes } from "./background-quotes.js";
import { sessionEntriesToChatEvents } from "./chat-event-adapter.js";
import type { ToolInvokeController } from "./invoke-tool.js";
import { getSavedMarketStateSymbols } from "./market-state-api.js";
import type { ModelSetupController, ModelSetupTarget } from "./model-setup.js";
import {
  deleteStoredPreference,
  deleteStoredToolDefault,
  getPreferencesSnapshot,
} from "./preferences-api.js";
import { projectDashboard } from "./projector.js";
import type { SessionActionsController } from "./session-actions.js";
import { listDisplaySessions } from "./session-list.js";
import { buildCatalog, setToolEnabled } from "./tool-metadata.js";
import { acceptWebSocket, type WsClient } from "./websocket.js";
import {
  readWriterLock,
  shouldBlockFailedCoordinatorAction,
  writerLockScopeForSession,
} from "./writer-lock.js";

interface AskUserBridge {
  getPrompts(): unknown[];
}

export interface WsHub {
  handleUpgrade(req: IncomingMessage, socket: Duplex): void;
  getClientCount(): number;
  closeClients(): void;
  sendBoot(client: WsClient): void;
  buildBootstrapPayload(): Promise<Record<string, unknown>>;
  broadcast(message: unknown): void;
  broadcastModelSetup(): void;
  broadcastState(): void;
  broadcastSessionSnapshot(sessionManager: SessionManager): void;
  broadcastSessions(): void;
  buildStateSnapshot(): {
    sessionId: string;
    state: unknown;
    entries: SessionEntry[];
    events: ChatEvent[];
  };
  currentChatEvents(entries?: SessionEntry[]): ChatEvent[];
  subscribeToSessionEvents(): () => void;
}

export interface WsHubOptions {
  role: string;
  lock: unknown;
  cwd: string;
  sessionDir: string;
  getSession: () => AgentSession;
  getSessionManager: () => SessionManager;
  getActiveRunActionId?: (sessionId: string) => string | undefined;
  backgroundQuoteRefreshes: BackgroundQuoteRefreshes;
  askUserBridge: AskUserBridge;
  modelSetupController: ModelSetupController;
  toolInvokeController: ToolInvokeController;
  sessionActionsController: SessionActionsController;
  onClientCountChanged: () => void;
  isTrustedRequest?: (req: IncomingMessage) => boolean;
  acceptWebSocketFn?: typeof acceptWebSocket;
}

export function createWsHub({
  role,
  lock,
  cwd,
  sessionDir,
  getSession,
  getSessionManager,
  getActiveRunActionId = () => undefined,
  backgroundQuoteRefreshes,
  askUserBridge,
  modelSetupController,
  toolInvokeController,
  sessionActionsController,
  onClientCountChanged,
  isTrustedRequest = () => true,
  acceptWebSocketFn = acceptWebSocket,
}: WsHubOptions): WsHub {
  const clients = new Set<WsClient>();

  function handleUpgrade(req: IncomingMessage, socket: Duplex): void {
    if (req.url !== "/ws") {
      socket.destroy();
      return;
    }
    if (!isTrustedRequest(req)) {
      socket.destroy();
      return;
    }

    const client = acceptWebSocketFn(req, socket);
    clients.add(client);
    client.onClose(() => {
      clients.delete(client);
      onClientCountChanged();
    });
    client.onMessage((message) => void handleClientMessage(client, message));
    // An error thrown out of the upgrade event exits the server, so a boot
    // that fails closes this one client and leaves the others connected.
    try {
      sendBoot(client);
    } catch (error) {
      console.error("[opencandle-gui] event=ws_boot_failed", error);
      clients.delete(client);
      client.close();
      return;
    }
    onClientCountChanged();
  }

  async function handleClientMessage(client: WsClient, message: unknown): Promise<void> {
    const data = asRecord(message);
    try {
      switch (data.type) {
        case "chat.prompt":
          // Legacy implicit-active-session mutation; parity with the HTTP
          // route's 410. Chat runs go through the session-addressed API.
          throw new Error(
            "Legacy active-session chat prompts are no longer supported. Use the session-addressed chat-run API.",
          );
        case "ask_user.answer":
          await sessionActionsController.handleAskUserAnswer(String(data.id ?? ""), data.answer, {
            actionId: String(data.actionId ?? ""),
            sessionId: String(data.sessionId ?? ""),
            source: "browser",
          });
          break;
        case "ask_user.cancel":
          await sessionActionsController.handleAskUserCancel(String(data.id ?? ""), {
            actionId: String(data.actionId ?? ""),
            sessionId: String(data.sessionId ?? ""),
            source: "browser",
          });
          break;
        case "tool.invoke":
          await toolInvokeController.handleToolInvokeMessage(client, data);
          break;
        case "tool.enabled":
          if (role !== "writer") throw new Error("Read-only follower mode");
          setToolEnabled(String(data.toolName), Boolean(data.enabled));
          broadcast({ type: "catalog", catalog: buildCatalog(), restartRequired: true });
          break;
        case "catalog.refresh":
          client.send({ type: "catalog", catalog: buildCatalog() });
          break;
        case "model.setup.refresh":
          await getSession().modelRuntime.refresh();
          broadcastModelSetup();
          break;
        case "model.setup.save_api_key": {
          // The key is global; its model lands on the session on screen.
          const target = await modelSetupController.handleSaveModelApiKey(
            String(data.provider ?? ""),
            String(data.apiKey ?? ""),
            optionalSessionId(data),
          );
          broadcastModelSetup();
          if (target && !target.current && target.sessionManager) {
            broadcastSessionSnapshot(target.sessionManager);
          }
          // Only the browser that saved the key learns why its chat kept its model.
          if (target?.notice) {
            const actionId = typeof data.actionId === "string" ? data.actionId : "";
            client.send({
              type: "model.setup.notice",
              ...(actionId ? { actionId } : {}),
              notice: target.notice,
            });
          }
          break;
        }
        case "model.setup.select_model": {
          // Session-addressed (issue #217): the pick applies to the session
          // the browser shows, which need not be the server's current one.
          const target = await modelSetupController.handleSelectModel(
            String(data.provider ?? ""),
            String(data.modelId ?? ""),
            optionalSessionId(data),
          );
          broadcastModelSetupChange(
            { broadcastModelSetup, broadcastState, broadcastSessionSnapshot },
            target,
          );
          break;
        }
        case "model.setup.set_thinking": {
          const target = await modelSetupController.handleSetThinkingLevel?.(
            String(data.level ?? ""),
            optionalSessionId(data),
          );
          broadcastModelSetupChange(
            { broadcastModelSetup, broadcastState, broadcastSessionSnapshot },
            target,
          );
          break;
        }
        case "provider.save_api_key":
          await modelSetupController.handleSaveProviderApiKey(
            String(data.providerId ?? ""),
            String(data.apiKey ?? ""),
          );
          broadcast({ type: "catalog", catalog: buildCatalog() });
          break;
        case "provider.status.check": {
          const providerId = String(data.providerId ?? "") as ProviderId;
          getProvider(providerId);
          const mode = data.mode === "session" ? "session" : "install";
          if (data.reenable === true) {
            saveOnboardingState(clearProviderOnboardingEntry(loadOnboardingState(), providerId));
            broadcast({ type: "catalog", catalog: buildCatalog() });
          }
          const status = await probeProviderStatus(providerId, { mode, force: true });
          client.send({ type: "provider.status", providerId, status });
          break;
        }
        case "preferences.list":
          // A read: every window may list what the agent has saved, including a
          // follower that cannot change it.
          client.send({ type: "preferences", ...getPreferencesSnapshot() });
          break;
        case "preferences.delete": {
          if (role !== "writer") throw new Error("Read-only follower mode");
          if (preferenceMutationLockBlocked(getSessionManager)) {
            throw new Error("OpenCandle is reconnecting to this session.");
          }
          const snapshot = deleteStoredPreference(
            String(data.namespace ?? ""),
            String(data.key ?? ""),
          );
          // Broadcast, not reply: another open window is showing the same list.
          broadcast({ type: "preferences", ...snapshot });
          break;
        }
        case "tool_defaults.delete": {
          if (role !== "writer") throw new Error("Read-only follower mode");
          if (preferenceMutationLockBlocked(getSessionManager)) {
            throw new Error("OpenCandle is reconnecting to this session.");
          }
          const snapshot = deleteStoredToolDefault(
            String(data.toolName ?? ""),
            String(data.paramPath ?? ""),
          );
          broadcast({ type: "preferences", ...snapshot });
          break;
        }
        case "session.new":
          await sessionActionsController.handleNewSession();
          sendBoot(client);
          broadcastState();
          broadcastSessions();
          break;
        case "session.open":
          await sessionActionsController.handleOpenSession(String(data.path ?? ""));
          sendBoot(client);
          broadcastState();
          broadcastSessions();
          break;
        case "session.rename":
          await sessionActionsController.handleRenameSession(
            String(data.path ?? ""),
            String(data.name ?? ""),
          );
          broadcastState();
          broadcastSessions();
          break;
        case "session.delete":
          await sessionActionsController.handleDeleteSession(client, String(data.path ?? ""));
          break;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      // Echo the request's actionId so the browser can attribute this failure
      // to the request that caused it. Without it, an untagged catch-all error
      // is indistinguishable from any other in-flight request's failure.
      const actionId = typeof data.actionId === "string" ? data.actionId : "";
      client.send({
        type: "error",
        ...(actionId ? { actionId } : {}),
        message:
          errorMessage === "Read-only follower mode"
            ? "OpenCandle is reconnecting to this session."
            : errorMessage,
      });
    }
  }

  function getClientCount(): number {
    return clients.size;
  }

  function closeClients(): void {
    for (const client of clients) client.close();
    clients.clear();
  }

  function sendBoot(client: WsClient): void {
    const snapshot = buildStateSnapshot();
    const sessionManager = getSessionManager();
    client.send({
      type: "boot",
      role,
      lock: publicWriterLock(lock),
      sessionId: sessionManager.getSessionId(),
      sessionPersisted: isSessionPersisted(sessionManager),
      coordination: coordinationStateForSession(sessionManager, role, lock),
      catalog: buildCatalog(),
      modelSetup: modelSetupController.buildCurrentModelSetupState(),
      askUserPrompts: askUserBridge.getPrompts(),
    });
    client.send({
      type: "state.snapshot",
      ...snapshot,
    });
    void listDisplaySessions(cwd, sessionDir).then((sessions) =>
      client.send({ type: "sessions", sessions }),
    );
  }

  async function buildBootstrapPayload(): Promise<Record<string, unknown>> {
    const sessionManager = getSessionManager();
    return {
      role,
      sessionId: sessionManager.getSessionId(),
      sessionPersisted: isSessionPersisted(sessionManager),
      coordination: coordinationStateForSession(sessionManager, role, lock),
      catalog: buildCatalog(),
      modelSetup: modelSetupController.buildCurrentModelSetupState(),
      askUserPrompts: askUserBridge.getPrompts(),
      sessions: await listDisplaySessions(cwd, sessionDir),
      snapshot: buildStateSnapshot(),
    };
  }

  function broadcastModelSetup(): void {
    broadcast({
      type: "model.setup",
      modelSetup: modelSetupController.buildCurrentModelSetupState(),
    });
  }

  function broadcastState(): void {
    broadcast({
      type: "state.snapshot",
      ...buildStateSnapshot(),
    });
  }

  // Building a session snapshot waits for the session's model. Every session
  // snapshot goes through this one chain so browsers get them in the order
  // they were requested, and a step that fails does not stop later ones.
  let sessionSnapshots = Promise.resolve();
  function broadcastSessionSnapshot(sessionManager: SessionManager): void {
    sessionSnapshots = sessionSnapshots
      .then(async () => {
        broadcast({ type: "session.snapshot", ...(await buildSnapshotForSession(sessionManager)) });
      })
      .catch((error: unknown) => {
        console.warn(`Could not send a session snapshot: ${String(error)}`);
      });
  }

  function buildStateSnapshot() {
    const sessionManager = getSessionManager();
    const sessionId = sessionManager.getSessionId();
    const entries = sessionManager.getEntries();
    return {
      sessionId,
      activeRun: activeRunForSession(sessionId),
      sessionPersisted: isSessionPersisted(sessionManager),
      state: projectDashboard(
        backgroundQuoteRefreshes.withEntries(entries),
        sessionId,
        getSavedMarketStateSymbols(),
      ),
      sessionModel: modelSetupController.buildCurrentSessionModelState?.(),
      entries,
      events: currentChatEvents(entries),
      // Ownership can change mid-run (e.g. a TUI takes over the session), so
      // snapshots re-derive coordination instead of relying on boot state.
      coordination: coordinationStateForSession(sessionManager, role, lock),
    };
  }

  async function buildSnapshotForSession(sessionManager: SessionManager) {
    // The model this session runs on, so the picker follows the visible
    // session rather than the server's current one (issue #217). Without it
    // the browser keeps the model it shows; the rest of the snapshot, such as
    // the cleared active run, still goes out (issue #363). The flag tells a
    // browser that knows no model for it to show none (issue #398).
    let sessionModelUnavailable = false;
    const sessionModel = await modelSetupController
      .buildSessionModelState?.(sessionManager)
      .catch((error: unknown) => {
        console.warn(`Could not read a session's model for its snapshot: ${String(error)}`);
        sessionModelUnavailable = true;
        return undefined;
      });
    const sessionId = sessionManager.getSessionId();
    const entries = sessionManager.getEntries();
    return {
      sessionId,
      activeRun: activeRunForSession(sessionId),
      sessionPersisted: isSessionPersisted(sessionManager),
      state: projectDashboard(
        backgroundQuoteRefreshes.withEntries(entries),
        sessionId,
        getSavedMarketStateSymbols(),
      ),
      sessionModel,
      ...(sessionModelUnavailable ? { sessionModelUnavailable } : {}),
      entries,
      events: sessionEntriesToChatEvents(entries, {
        sessionId,
        title: sessionManager.getSessionName(),
      }),
    };
  }

  function activeRunForSession(sessionId: string) {
    const actionId = getActiveRunActionId(sessionId);
    return actionId ? { actionId } : null;
  }

  function currentChatEvents(entries = getSessionManager().getEntries()): ChatEvent[] {
    const sessionManager = getSessionManager();
    const session = getSession();
    return sessionEntriesToChatEvents(entries, {
      sessionId: sessionManager.getSessionId(),
      title: sessionManager.getSessionName(),
      markUnresolvedToolCalls: !(session.isStreaming || session.pendingMessageCount > 0),
    });
  }

  function broadcastSessions(): void {
    void listDisplaySessions(cwd, sessionDir).then((sessions) =>
      broadcast({ type: "sessions", sessions }),
    );
  }

  function broadcast(message: unknown): void {
    for (const client of clients) client.send(message);
  }

  function subscribeToSessionEvents(): () => void {
    return getSession().subscribe((event) => {
      broadcast({ type: "session.event", event });
      broadcastState();
    });
  }

  return {
    handleUpgrade,
    getClientCount,
    closeClients,
    sendBoot,
    buildBootstrapPayload,
    broadcast,
    broadcastModelSetup,
    broadcastState,
    broadcastSessionSnapshot,
    broadcastSessions,
    buildStateSnapshot,
    currentChatEvents,
    subscribeToSessionEvents,
  };
}

// A stale hub role is not enough to authorize deleting durable prompt-context
// data: the current session's live writer lock can belong to a TUI. A session
// whose lock scope cannot be resolved has no live lock to protect.
function preferenceMutationLockBlocked(getSessionManager: () => SessionManager): boolean {
  try {
    return shouldBlockFailedCoordinatorAction(getSessionManager());
  } catch {
    // Fail closed: an unresolvable session lock state is not permission to
    // delete durable prompt-context data.
    return true;
  }
}

function coordinationStateForSession(
  sessionManager: SessionManager,
  role: string,
  fallbackLock: unknown,
) {
  let sessionLock: unknown = fallbackLock;
  try {
    sessionLock = readWriterLock(writerLockScopeForSession(sessionManager)) ?? fallbackLock;
  } catch {
    sessionLock = fallbackLock;
  }
  const sessionId = sessionManager.getSessionId();
  const publicLock = asRecord(publicWriterLock(sessionLock));
  const ownedByThisProcess = publicLock.pid === process.pid;
  const status =
    role === "writer" && (!publicLock.pid || ownedByThisProcess)
      ? "ready"
      : role === "connecting"
        ? "connecting"
        : role === "disconnected"
          ? "reconnecting"
          : "syncing";
  return {
    sessionId,
    status,
    // The local (loopback) runtime never proxies market-state mutations to
    // another process's writer the way the hosted runtime forwards actions
    // to its elected writer -- only chat-run requests are proxied
    // cross-process (see proxyChatRunToCoordinator in http-routes.ts). The
    // browser's shared actionSurfaceRole() helper (built for the hosted
    // proxy case, where every connection reports supportsSessionActions and
    // coordination.marketStateWritable unconditionally true) needs this explicit
    // signal to keep treating a non-writer local process as read-only for
    // direct tool/market-state actions, without touching
    // supportsSessionActions -- that flag also gates the chat composer,
    // and a local follower's chat prompts do queue behind the writer.
    marketStateWritable: status === "ready",
    ...(typeof publicLock.processKind === "string" ? { ownerKind: publicLock.processKind } : {}),
  };
}

function publicWriterLock(lock: unknown): unknown {
  const record = asRecord(lock);
  if (Object.keys(record).length === 0) return lock;
  const { coordinatorSecret: _coordinatorSecret, ...publicLock } = record;
  return publicLock;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isSessionPersisted(sessionManager: SessionManager): boolean {
  const sessionFile = sessionManager.getSessionFile?.();
  return Boolean(sessionFile && existsSync(sessionFile));
}

/**
 * Tells browsers about a model or thinking change. A change to a non-current
 * session reaches them as that session's snapshot (which carries its model),
 * and the session is returned so the HTTP response bootstraps it.
 */
export function broadcastModelSetupChange(
  wsHub: Pick<WsHub, "broadcastModelSetup" | "broadcastState" | "broadcastSessionSnapshot">,
  target: ModelSetupTarget | undefined | void,
): SessionManager | undefined {
  if (target && !target.current && target.sessionManager) {
    wsHub.broadcastSessionSnapshot(target.sessionManager);
    return target.sessionManager;
  }
  wsHub.broadcastModelSetup();
  wsHub.broadcastState();
  return undefined;
}

function optionalSessionId(data: Record<string, unknown>): string | undefined {
  const sessionId = String(data.sessionId ?? "").trim();
  return sessionId || undefined;
}
