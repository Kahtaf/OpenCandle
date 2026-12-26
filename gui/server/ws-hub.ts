import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { asRecord } from "../../src/infra/untyped-values.js";
import { probeProviderStatus } from "../../src/onboarding/provider-status.js";
import { getProvider, type ProviderId } from "../../src/onboarding/providers.js";
import {
  clearProviderOnboardingEntry,
  loadOnboardingState,
  saveOnboardingState,
} from "../../src/onboarding/state.js";
import type { ChatEvent } from "../shared/chat-events.js";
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
import { buildCatalog } from "./tool-metadata.js";
import { acceptWebSocket, type WsClient } from "./websocket.js";
import {
  readWriterLock,
  shouldBlockFailedCoordinatorAction,
  writerLockScopeForSession,
} from "./writer-lock.js";

// An idle window hears nothing else when another process, such as a TUI, takes
// over or releases the session, so ownership is re-sent on this interval.
const STATE_REFRESH_INTERVAL_MS = 30_000;

interface AskUserBridge {
  getPrompts(): unknown[];
}

export interface WsHub {
  handleUpgrade(req: IncomingMessage, socket: Duplex): void;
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
  askUserBridge: AskUserBridge;
  modelSetupController: ModelSetupController;
  toolInvokeController: ToolInvokeController;
  sessionActionsController: SessionActionsController;
  /** Problems found while loading add-ons, for the browser to show once. */
  getAddonProblems?: () => readonly string[];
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
  askUserBridge,
  modelSetupController,
  toolInvokeController,
  sessionActionsController,
  getAddonProblems = () => [],
  isTrustedRequest = () => true,
  acceptWebSocketFn = acceptWebSocket,
}: WsHubOptions): WsHub {
  const clients = new Set<WsClient>();
  let stateRefresh: ReturnType<typeof setInterval> | undefined;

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
      if (clients.size === 0) stopStateRefresh();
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
    if (clients.size === 0) return;
    stateRefresh ??= setInterval(() => {
      try {
        broadcastState();
      } catch (error) {
        console.warn(`Periodic state refresh failed: ${String(error)}`);
      }
    }, STATE_REFRESH_INTERVAL_MS);
  }

  function stopStateRefresh(): void {
    clearInterval(stateRefresh);
    stateRefresh = undefined;
  }

  async function handleClientMessage(client: WsClient, message: unknown): Promise<void> {
    const data = asRecord(message);
    try {
      switch (data.type) {
        case "ask_user.answer":
          await sessionActionsController.handleAskUserAnswer(String(data.id ?? ""), data.answer, {
            actionId: String(data.actionId ?? ""),
            sessionId: String(data.sessionId ?? ""),
          });
          break;
        case "ask_user.cancel":
          await sessionActionsController.handleAskUserCancel(String(data.id ?? ""), {
            actionId: String(data.actionId ?? ""),
            sessionId: String(data.sessionId ?? ""),
          });
          break;
        case "tool.invoke":
          await toolInvokeController.handleToolInvokeMessage(client, data);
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
          sendModelSetupNotice(client, data, target);
          break;
        }
        case "model.setup.select_model": {
          // Session-addressed (issue #217): the pick applies to the session
          // the browser shows, which need not be the server's current one.
          const target = await modelSetupController.handleSelectModel(
            String(data.provider ?? ""),
            String(data.modelId ?? ""),
            optionalSessionId(data),
            ...(data.saveDefault === true ? [{ saveDefault: true }] : []),
          );
          // A new default concerns every chat, not only the addressed one.
          if (data.saveDefault === true) broadcastModelSetup();
          broadcastModelSetupChange(
            { broadcastModelSetup, broadcastState, broadcastSessionSnapshot },
            target,
          );
          sendModelSetupNotice(client, data, target);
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
        case "provider.reenable":
          assertSavedStateWritable();
          reenableProvider(String(data.providerId ?? ""));
          broadcast({ type: "catalog", catalog: buildCatalog() });
          break;
        case "provider.status.check": {
          const providerId = String(data.providerId ?? "") as ProviderId;
          getProvider(providerId);
          const mode = data.mode === "session" ? "session" : "install";
          if (data.reenable === true) {
            assertSavedStateWritable();
            reenableProvider(providerId);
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
          assertSavedStateWritable();
          const snapshot = deleteStoredPreference(
            String(data.namespace ?? ""),
            String(data.key ?? ""),
          );
          // Broadcast, not reply: another open window is showing the same list.
          broadcast({ type: "preferences", ...snapshot });
          break;
        }
        case "tool_defaults.delete": {
          assertSavedStateWritable();
          const snapshot = deleteStoredToolDefault(
            String(data.toolName ?? ""),
            String(data.paramPath ?? ""),
          );
          broadcast({ type: "preferences", ...snapshot });
          break;
        }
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

  function assertSavedStateWritable(): void {
    if (role !== "writer") throw new Error("Read-only follower mode");
    if (isHeldByAnotherProcess(getSessionManager())) {
      throw new Error("OpenCandle is reconnecting to this session.");
    }
  }

  /** Only the browser that made a setup change learns why its chat kept its model. */
  function sendModelSetupNotice(
    client: WsClient,
    data: Record<string, unknown>,
    target: ModelSetupTarget | undefined | void,
  ): void {
    if (!target?.notice) return;
    const actionId = typeof data.actionId === "string" ? data.actionId : "";
    client.send({
      type: "model.setup.notice",
      ...(actionId ? { actionId } : {}),
      notice: target.notice,
    });
  }

  function closeClients(): void {
    for (const client of clients) client.close();
    clients.clear();
    stopStateRefresh();
  }

  function sendBoot(client: WsClient): void {
    const snapshot = buildStateSnapshot();
    const sessionManager = getSessionManager();
    client.send({
      type: "boot",
      role,
      sessionId: sessionManager.getSessionId(),
      sessionPersisted: isSessionPersisted(sessionManager),
      coordination: coordinationStateForSession(sessionManager, role, lock),
      catalog: buildCatalog(),
      modelSetup: modelSetupController.buildCurrentModelSetupState(),
      askUserPrompts: askUserBridge.getPrompts(),
      addonProblems: getAddonProblems(),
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
      state: projectDashboard(entries, getSavedMarketStateSymbols()),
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
      state: projectDashboard(entries, getSavedMarketStateSymbols()),
      sessionModel,
      ...(sessionModelUnavailable ? { sessionModelUnavailable } : {}),
      entries,
      events: sessionEntriesToChatEvents(entries, {
        sessionId,
        title: sessionManager.getSessionName(),
        markInterruptedTurn:
          !getActiveRunActionId(sessionId) && !isHeldByAnotherProcess(sessionManager),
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
    const sessionId = sessionManager.getSessionId();
    const idle = !(session.isStreaming || session.pendingMessageCount > 0);
    return sessionEntriesToChatEvents(entries, {
      sessionId,
      title: sessionManager.getSessionName(),
      markUnresolvedToolCalls: idle,
      markInterruptedTurn:
        idle && !getActiveRunActionId(sessionId) && !isHeldByAnotherProcess(sessionManager),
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
    return getSession().subscribe(() => broadcastState());
  }

  return {
    handleUpgrade,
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

/**
 * Whether another live process, such as a TUI, owns the session. A stale hub
 * role is not enough to authorize deleting durable prompt-context data, nor to
 * call a turn interrupted that the owner may still be running.
 */
export function isHeldByAnotherProcess(sessionManager: SessionManager): boolean {
  try {
    return shouldBlockFailedCoordinatorAction(sessionManager);
  } catch {
    // Fail closed on an unresolvable lock state.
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
    // cross-process (see forwardToCoordinator in http-routes.ts). The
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

/** Undoes a provider's "Never ask" or snooze, so OpenCandle may ask for it again. */
export function reenableProvider(providerId: string): void {
  const { id } = getProvider(providerId as ProviderId);
  saveOnboardingState(clearProviderOnboardingEntry(loadOnboardingState(), id));
}
