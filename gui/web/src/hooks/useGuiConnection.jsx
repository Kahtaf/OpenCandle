import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../components/ui/use-toast.jsx";
import { notifySessionActionError } from "../lib/session-action-errors.js";
import { markSessionModelsStale, trackModelAvailability } from "../lib/session-model-setup.js";
import { useRuntimeTransport } from "../runtime/runtime-transport-context.js";

const EMPTY_DASHBOARD = {
  knownSymbols: [],
  watchlist: [],
  activeAnalyses: [],
  recentResearch: [],
  dataQuality: { softGaps: [], hardSkips: [] },
};

const EMPTY_MODEL_SETUP = { requirement: "unknown", providers: [], availableModels: [] };
const GLOBAL_GUI_COMMANDS = new Set([
  "model.setup.refresh",
  "model.setup.save_api_key",
  "model.setup.select_model",
  "model.setup.set_thinking",
  "provider.save_api_key",
]);

export const TOOL_INVOKE_TIMEOUT_MESSAGE =
  "The operation is still running. OpenCandle will refresh state when the server finishes.";

export function resolveToolInvokeTimeout(transportKind) {
  // A hosted mutation includes a durable browser checkpoint after the Pi tool
  // result. WebContainer/OPFS can legitimately take longer than the local
  // server round trip, so do not abandon an acknowledged save at 30 seconds.
  return transportKind === "hosted" ? 120_000 : 30_000;
}

export function buildGuiToastPayload(message, options = {}) {
  if (!message) return null;
  return {
    title: options.title,
    description: String(message),
    variant: options.variant || (options.destructive ? "destructive" : "default"),
  };
}

// Attribute a socket `error` frame to model setup.
//
// The server's error frame echoes the failing request's `actionId`, so an
// exact match against the in-flight key save is what marks a failure as a
// model-setup failure. Everything else — an untagged frame, or a frame from a
// different request that happened to fail while a save was in flight — falls
// back to the literal rejection prefix, which is unambiguous on its own. This
// is what stops an unrelated failure from being painted as a key rejection
// while the real save failure degrades to toast-only.
export function resolveModelSetupErrorFromSocketError(message, options = {}) {
  const text = String(message || "").trim();
  if (!text) return "";
  const actionId = String(options.actionId || "");
  const pendingActionId = String(options.pendingModelKeySaveActionId || "");
  if (actionId && pendingActionId && actionId === pendingActionId) return text;
  return text.startsWith("Key was rejected by ") ? text : "";
}

/**
 * Apply a socket `error` frame: tell the request that caused it (by its
 * echoed actionId), then show it inline in model setup or as a toast.
 * Returns the in-flight key save's actionId, cleared when this frame is its
 * failure.
 */
export function applySocketErrorFrame(
  message,
  { pendingModelKeySaveActionId, setModelSetupError, setToast },
) {
  notifySessionActionError(message.actionId);
  const inlineSetupError = resolveModelSetupErrorFromSocketError(message.message, {
    actionId: message.actionId,
    pendingModelKeySaveActionId,
  });
  // An error rendered inline in model setup is not also toasted: it would
  // duplicate the message the user is already looking at, and a Radix Toast
  // mounts its own dismissable layer above the setup dialog, which would then
  // swallow the first Escape.
  if (inlineSetupError) setModelSetupError(inlineSetupError);
  else setToast(message.message, { destructive: true });
  return message.actionId && message.actionId === pendingModelKeySaveActionId
    ? ""
    : pendingModelKeySaveActionId;
}

/** Shows the server's note on a model setup change, from a socket frame or a bootstrap. */
export function toastModelSetupNotice(payload, setToast) {
  const notice = typeof payload?.notice === "string" ? payload.notice.trim() : "";
  if (notice) setToast(notice);
}

export function buildHttpFallbackMessageRequest(type, payload = {}) {
  switch (type) {
    case "model.setup.refresh":
      return { path: "/api/model-setup/refresh", body: {} };
    case "model.setup.save_api_key":
      return {
        path: "/api/model-setup/api-key",
        body: {
          provider: payload.provider,
          apiKey: payload.apiKey,
          ...(payload.storageMode ? { storageMode: payload.storageMode } : {}),
          ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
        },
      };
    case "model.setup.select_model":
      return {
        path: "/api/model-setup/model",
        body: {
          provider: payload.provider,
          modelId: payload.modelId,
          ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
        },
      };
    case "model.setup.set_thinking":
      return {
        path: "/api/model-setup/thinking",
        body: {
          level: payload.level,
          ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
        },
      };
    case "provider.save_api_key":
      return {
        path: "/api/provider-setup/api-key",
        body: { providerId: payload.providerId, apiKey: payload.apiKey },
      };
    default:
      return null;
  }
}

export function settlePendingToolInvoke(pendingToolInvokes, requestId, settle, payload) {
  const pending = pendingToolInvokes.get(requestId);
  if (!pending) return false;
  globalThis.clearTimeout(pending.timeout);
  pendingToolInvokes.delete(requestId);
  pending[settle](payload);
  return true;
}

export function rejectTimedOutToolInvoke(pendingToolInvokes, requestId) {
  const pending = pendingToolInvokes.get(requestId);
  if (!pending) return false;
  pending.timedOut = true;
  pending.reject(new Error(TOOL_INVOKE_TIMEOUT_MESSAGE));
  return true;
}

export function sessionSnapshotFromPayload(payload) {
  const record = asRecord(payload);
  const nestedSnapshot = asRecord(record.snapshot);
  const snapshot = Object.keys(nestedSnapshot).length > 0 ? nestedSnapshot : record;
  const sessionId = String(record.sessionId ?? snapshot.sessionId ?? "").trim();
  if (!sessionId) return null;
  const dashboard = asRecord(snapshot.state);
  const sessionModel = snapshot.sessionModel ?? record.sessionModel;
  const sessionModelUnavailable =
    snapshot.sessionModelUnavailable === true || record.sessionModelUnavailable === true;
  return {
    sessionId,
    entries: Array.isArray(snapshot.entries) ? snapshot.entries : [],
    events: Array.isArray(snapshot.events) ? snapshot.events : [],
    ...(Object.hasOwn(snapshot, "activeRun") ? { activeRun: snapshot.activeRun } : {}),
    dashboard: Object.keys(dashboard).length > 0 ? dashboard : EMPTY_DASHBOARD,
    ...(sessionModel && typeof sessionModel === "object" ? { sessionModel } : {}),
    ...(sessionModelUnavailable ? { sessionModelUnavailable } : {}),
  };
}

export function mergeSessionSnapshotMap(current, payload) {
  const { sessionModelUnavailable, ...snapshot } = sessionSnapshotFromPayload(payload) || {};
  if (!snapshot.sessionId) return current;
  if (snapshot.sessionModel) return { ...current, [snapshot.sessionId]: snapshot };
  // A payload without the session's model keeps the one already known, and
  // whether it went stale.
  const previous = current[snapshot.sessionId];
  if (previous?.sessionModel) {
    return {
      ...current,
      [snapshot.sessionId]: {
        ...snapshot,
        sessionModel: previous.sessionModel,
        ...(previous.sessionModelStale ? { sessionModelStale: true } : {}),
      },
    };
  }
  // The server could not read the model of a chat this browser never loaded:
  // mark it unknown rather than show the server's current chat's, and load
  // the chat again when it is shown (issue #398).
  const next = sessionModelUnavailable
    ? { ...snapshot, sessionModel: { unavailable: true }, sessionModelStale: true }
    : snapshot;
  return { ...current, [snapshot.sessionId]: next };
}

/**
 * Takes only the model from a re-read of a stored chat (issue #386): another
 * GUI server process may have changed it. The transcript stays as shown, so
 * nothing re-renders or scrolls, and an unreadable model keeps the shown one.
 */
export function mergeSessionModelOnly(current, payload) {
  const snapshot = sessionSnapshotFromPayload(payload);
  const previous = snapshot ? current[snapshot.sessionId] : undefined;
  if (!snapshot?.sessionModel || !previous) return current;
  const { sessionModelStale: _stale, ...rest } = previous;
  return { ...current, [snapshot.sessionId]: { ...rest, sessionModel: snapshot.sessionModel } };
}

export function buildToolInvokeSocketMessage(payload, currentSessionId = "", targetSessionId = "") {
  const sessionId = String(targetSessionId || currentSessionId || "").trim();
  if (!sessionId) throw new Error("sessionId is required");
  return {
    type: "tool.invoke",
    actionId: payload.actionId || createSessionActionId("tool"),
    ...payload,
    ...(sessionId ? { sessionId } : {}),
  };
}

export function buildToolInvokeHttpFallbackRequest(
  toolName,
  args = {},
  currentSessionId = "",
  targetSessionId = "",
  options = {},
) {
  const sessionId = String(targetSessionId || currentSessionId || "").trim();
  if (!sessionId) throw new Error("sessionId is required");
  return {
    path: "/api/tool-invoke",
    body: {
      actionId: createSessionActionId("tool"),
      sessionId,
      toolName,
      args,
      ...(options.recordTranscript === false ? { recordTranscript: false } : {}),
    },
  };
}

export function createSessionActionId(prefix = "action") {
  const random =
    globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

export function buildSessionActionSocketMessage(type, payload = {}, currentSessionId = "") {
  const actionPrefix = type.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "action";
  const sessionId = String(payload.sessionId || currentSessionId || "").trim();
  if (!sessionId && !GLOBAL_GUI_COMMANDS.has(type)) throw new Error("sessionId is required");
  return {
    type,
    ...payload,
    actionId: payload.actionId || createSessionActionId(actionPrefix),
    ...(sessionId ? { sessionId } : {}),
  };
}

export function resolveBootstrapRole(currentRole, data, updateRole = true) {
  return updateRole ? data.role || "writer" : currentRole;
}

/**
 * A new chat started while the server's current session is still running is
 * created beside it (`detached`). Merge it as a routable session snapshot only:
 * the server's current session, its visible transcript, and the role are
 * unchanged.
 */
export function newSessionBootstrapOptions(data) {
  if (data?.detached !== true) return {};
  return { updateRole: false, updateCurrentSessionId: false, updateVisibleState: false };
}

/**
 * A run's session becomes the tracked current session, except a detached new
 * chat: the server kept its running session current while that chat ran.
 */
export function resolveAdoptedSessionId(currentSessionId, sessionId, detachedSessionIds) {
  return detachedSessionIds.has(sessionId) ? currentSessionId : sessionId;
}

export function resolveBootstrapSessionId(
  currentSessionId,
  responseSessionId,
  updateSession = true,
) {
  return updateSession ? responseSessionId : currentSessionId;
}

export function resolveSnapshotCoordination(current, coordination) {
  if (!coordination) return current;
  // Only refresh coordination we are already tracking for that session;
  // a snapshot for the server's current session must not clobber the
  // coordination bootstrapped for a different routed session.
  if (!current || current.sessionId === coordination.sessionId) return coordination;
  return current;
}

export function shouldReconnectOnForeground({ documentVisibility, readyState }) {
  if (documentVisibility && documentVisibility !== "visible") return false;
  return readyState !== 0 && readyState !== 1;
}

export function resolveEventChannelBootTimeout(transportKind) {
  return transportKind === "hosted" ? 120_000 : 1_500;
}

/**
 * Event channel lifecycle. `attempt` counts closes since the last boot and
 * sets the retry backoff.
 *
 *   connecting   --boot-->         live
 *   connecting   --boot-timeout--> fallback (HTTP bootstrap serves the page;
 *                                  the socket keeps waiting for its boot)
 *   fallback     --boot-->         live
 *   live         --close-->        disconnected, retry after backoff
 *   connecting   --close-->        disconnected, retry after backoff
 *   fallback     --close-->        fallback (HTTP keeps serving), retry after backoff
 *   disconnected --retry-->        connecting
 *   any          --unavailable-->  fallback (no socket to retry)
 *   any          --restart-->      connecting (foreground or back online)
 */
export const EVENT_CHANNEL_START = Object.freeze({ phase: "connecting", attempt: 0 });

export function nextEventChannelState(state, event) {
  switch (event) {
    case "boot":
      return { phase: "live", attempt: 0 };
    case "boot-timeout":
      return state.phase === "connecting" ? { ...state, phase: "fallback" } : state;
    case "close":
      return {
        phase: state.phase === "fallback" ? "fallback" : "disconnected",
        attempt: state.attempt + 1,
      };
    case "retry":
      return state.phase === "disconnected" ? { ...state, phase: "connecting" } : state;
    case "unavailable":
      return { ...state, phase: "fallback" };
    case "restart":
      return EVENT_CHANNEL_START;
    default:
      return state;
  }
}

export function eventChannelRetryDelay(attempt) {
  return Math.min(1_000 * 2 ** Math.max(attempt - 1, 0), 10_000);
}

export function resolveWritableRole(role, coordination) {
  return coordination?.writable === true && role === "follower" ? "writer" : role;
}

export function resolveSupportsSessionActions(supported, role, coordination) {
  return supported !== false && role !== "offline" && coordination?.writable !== false;
}

export function useGuiConnection() {
  const transport = useRuntimeTransport();
  const wsRef = useRef(null);
  const channelRef = useRef(EVENT_CHANNEL_START);
  // The socket carries commands and pushes once open, except while its boot is
  // overdue: until it boots, the HTTP fallback serves as if no socket were open.
  const openChannel = useCallback(() => {
    const socket = wsRef.current;
    if (socket?.readyState !== 1 || typeof socket.send !== "function") return null;
    return channelRef.current.phase === "fallback" ? null : socket;
  }, []);
  const requestSeqRef = useRef(0);
  const pendingToolInvokesRef = useRef(new Map());
  // actionId of the key save currently in flight over the socket, or "".
  const pendingModelKeySaveRef = useRef("");
  const [role, setRole] = useState("connecting");
  const [catalog, setCatalog] = useState({ tools: [], workflows: [], providers: [] });
  const [preferencesSnapshot, setPreferencesSnapshot] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [entries, setEntries] = useState([]);
  const [events, setEvents] = useState([]);
  const [sessionSnapshots, setSessionSnapshots] = useState({});
  const sessionRevisionsRef = useRef(null);
  sessionRevisionsRef.current ??= new Map();
  const sessionSnapshotsRef = useRef(sessionSnapshots);
  sessionSnapshotsRef.current = sessionSnapshots;
  const [askUserPrompts, setAskUserPrompts] = useState([]);
  // Counts the times this window came back to the foreground, so the open
  // chat can re-read what another process may have changed meanwhile.
  const [foregroundSignal, setForegroundSignal] = useState(0);
  const [dashboard, setDashboard] = useState(EMPTY_DASHBOARD);
  const [currentSessionId, setCurrentSessionId] = useState("");
  // New chats the server created beside its still-running current session.
  // They never become the tracked current session, so callers route to them.
  const [detachedSessionIds] = useState(() => new Set());
  const isDetachedSession = useCallback(
    (sessionId) => detachedSessionIds.has(String(sessionId ?? "")),
    [detachedSessionIds],
  );
  const adoptSessionId = useCallback(
    (sessionId) =>
      setCurrentSessionId((currentSessionId) =>
        resolveAdoptedSessionId(currentSessionId, String(sessionId ?? ""), detachedSessionIds),
      ),
    [detachedSessionIds],
  );
  const [currentSessionPersisted, setCurrentSessionPersisted] = useState(false);
  const [coordination, setCoordination] = useState(null);
  const [modelSetup, setModelSetup] = useState(transport.initialModelSetup || EMPTY_MODEL_SETUP);
  // Last seen set of models with keys; a change invalidates per-session models.
  const modelAvailabilityRef = useRef(null);
  const [supportsSessionActions, setSupportsSessionActions] = useState(false);

  const setToast = useCallback((message, options = {}) => {
    const payload = buildGuiToastPayload(message, options);
    if (!payload) return;
    toast(payload);
  }, []);

  const setModelSetupError = useCallback((message) => {
    setModelSetup((current) => ({ ...current, error: String(message) }));
  }, []);

  const settleToolInvoke = useCallback((requestId, settle, payload) => {
    settlePendingToolInvoke(pendingToolInvokesRef.current, requestId, settle, payload);
  }, []);

  // Advance on authoritative snapshots immediately, before React renders.
  // Cosmetic model invalidation does not supersede an ownership read.
  const mergeAuthoritativeSnapshot = useCallback((payload, expectedRevision) => {
    const snapshot = sessionSnapshotFromPayload(payload);
    if (!snapshot) return false;
    const revisions = sessionRevisionsRef.current;
    const revision = revisions.get(snapshot.sessionId) || 0;
    if (expectedRevision !== undefined && revision !== expectedRevision) return false;
    revisions.set(snapshot.sessionId, revision + 1);
    setSessionSnapshots((current) => mergeSessionSnapshotMap(current, payload));
    return true;
  }, []);

  const applyBootstrap = useCallback(
    (data, expectedSessionId = "", options = {}) => {
      const snapshot = data.snapshot || {};
      const nextSnapshot = sessionSnapshotFromPayload(data);
      const responseSessionId = String(data.sessionId || snapshot.sessionId || "").trim();
      if (expectedSessionId && responseSessionId !== expectedSessionId) return false;
      if (
        options.expectedRevision !== undefined &&
        (sessionRevisionsRef.current.get(responseSessionId) || 0) !== options.expectedRevision
      ) {
        // The requested chat is already cached from a newer authoritative event.
        return true;
      }
      const updateVisibleState = options.updateVisibleState !== false;
      setRole((currentRole) =>
        resolveBootstrapRole(currentRole, data, options.updateRole !== false),
      );
      setCoordination(data.coordination || null);
      setCurrentSessionId((currentSessionId) =>
        resolveBootstrapSessionId(
          currentSessionId,
          responseSessionId,
          options.updateCurrentSessionId !== false,
        ),
      );
      if (options.updateCurrentSessionId !== false) {
        setCurrentSessionPersisted(data.sessionPersisted === true);
      }
      setAskUserPrompts(data.askUserPrompts || []);
      if (updateVisibleState) setEntries(nextSnapshot?.entries || []);
      // Bootstraps (session loads, HTTP fallback commands) also report which
      // models have keys; a change invalidates other sessions' cached models.
      const availabilityChanged = trackModelAvailability(modelAvailabilityRef, data.modelSetup);
      if (availabilityChanged) setSessionSnapshots((current) => markSessionModelsStale(current));
      if (nextSnapshot) mergeAuthoritativeSnapshot(data);
      startTransition(() => {
        setSessions(data.sessions || []);
        if (updateVisibleState) {
          setDashboard(nextSnapshot?.dashboard || EMPTY_DASHBOARD);
          setEvents(nextSnapshot?.events || []);
        }
        setCatalog(data.catalog || { tools: [], workflows: [], providers: [] });
        setModelSetup(
          data.modelSetup || { requirement: "unknown", providers: [], availableModels: [] },
        );
      });
      return true;
    },
    [mergeAuthoritativeSnapshot],
  );

  useEffect(() => {
    let disposed = false;
    let reconnect = 0;
    channelRef.current = EVENT_CHANNEL_START;
    const transition = (event) => {
      channelRef.current = nextEventChannelState(channelRef.current, event);
      return channelRef.current;
    };

    const rejectChannelRequests = () => {
      pendingModelKeySaveRef.current = "";
      for (const requestId of pendingToolInvokesRef.current.keys()) {
        settleToolInvoke(
          requestId,
          "reject",
          new Error("GUI connection closed before the tool finished."),
        );
      }
    };

    const connectHttpFallback = async () => {
      try {
        const data = await transport.bootstrap();
        // A socket that booted meanwhile is newer than this read.
        if (disposed || channelRef.current.phase !== "fallback") return;
        setSupportsSessionActions(
          resolveSupportsSessionActions(data.supportsSessionActions, data.role, data.coordination),
        );
        applyBootstrap(data);
      } catch {
        if (!disposed && channelRef.current.phase === "fallback") setRole("disconnected");
      }
    };

    const retry = () => {
      if (disposed) return;
      transition("retry");
      connect();
    };

    const connect = () => {
      let ws;
      let bootTimeout;
      try {
        ws = transport.openEventChannel({
          onMessage: (rawMessage) => {
            let message;
            try {
              message = JSON.parse(rawMessage);
            } catch {
              setToast("Received malformed GUI server message.", { destructive: true });
              return;
            }
            if (message.type === "boot") {
              transition("boot");
              window.clearTimeout(bootTimeout);
              // Boot only includes the server's current chat. Runs in other
              // cached chats may have finished while this channel was absent.
              // Only loopback publishes server-owned activeRun snapshots and
              // provides a read-only loadSession; hosted loadSession selects a chat.
              for (const [sessionId, snapshot] of Object.entries(sessionSnapshotsRef.current)) {
                if (transport.kind !== "loopback" || !snapshot.activeRun?.actionId) continue;
                const revision = sessionRevisionsRef.current.get(sessionId) || 0;
                void transport
                  .loadSession(sessionId)
                  .then((data) => {
                    if (disposed || wsRef.current !== ws) return;
                    if (sessionSnapshotFromPayload(data)?.sessionId !== sessionId) return;
                    mergeAuthoritativeSnapshot(data, revision);
                  })
                  .catch(() => {
                    // Keep the known running state when ownership cannot be refreshed.
                  });
              }
              setSupportsSessionActions(
                resolveSupportsSessionActions(
                  message.supportsSessionActions,
                  message.role,
                  message.coordination,
                ),
              );
              setRole(message.role);
              setCoordination(message.coordination || null);
              setCurrentSessionId(message.sessionId);
              setCurrentSessionPersisted(message.sessionPersisted === true);
              setAskUserPrompts(message.askUserPrompts || []);
              if (trackModelAvailability(modelAvailabilityRef, message.modelSetup)) {
                setSessionSnapshots((current) => markSessionModelsStale(current));
              }
              startTransition(() => {
                setCatalog(message.catalog);
                setModelSetup(
                  message.modelSetup || {
                    requirement: "unknown",
                    providers: [],
                    availableModels: [],
                  },
                );
              });
            } else if (message.type === "runtime.status") {
              setSupportsSessionActions((current) =>
                resolveSupportsSessionActions(
                  message.supportsSessionActions ?? current,
                  message.role,
                  message.coordination,
                ),
              );
              setRole(message.role);
              setCoordination((current) =>
                resolveSnapshotCoordination(current, message.coordination),
              );
              setAskUserPrompts(message.askUserPrompts || []);
              startTransition(() => {
                // A status without a catalog (hosted offline and ownership
                // notices) says nothing about it, so the known one stays.
                if (message.catalog) setCatalog(message.catalog);
                setModelSetup(message.modelSetup || EMPTY_MODEL_SETUP);
              });
            } else if (message.type === "catalog") {
              startTransition(() => setCatalog(message.catalog));
            } else if (message.type === "preferences") {
              startTransition(() =>
                setPreferencesSnapshot({
                  preferences: message.preferences || [],
                  toolDefaults: message.toolDefaults || [],
                }),
              );
            } else if (message.type === "provider.status") {
              startTransition(() =>
                setCatalog((current) =>
                  mergeProviderStatus(current, message.providerId, message.status),
                ),
              );
            } else if (message.type === "model.setup") {
              if (trackModelAvailability(modelAvailabilityRef, message.modelSetup)) {
                setSessionSnapshots((current) => markSessionModelsStale(current));
              }
              startTransition(() =>
                setModelSetup(
                  message.modelSetup || {
                    requirement: "unknown",
                    providers: [],
                    availableModels: [],
                  },
                ),
              );
            } else if (message.type === "model.setup.notice") {
              toastModelSetupNotice(message, setToast);
            } else if (message.type === "sessions") {
              startTransition(() => setSessions(message.sessions));
            } else if (message.type === "state.snapshot") {
              const nextSnapshot = sessionSnapshotFromPayload(message);
              setEntries(nextSnapshot?.entries || []);
              // Runtime-status and partial projections can arrive while a
              // replacement writer is restoring its checkpoint. They do not
              // always repeat the selected session id, and must not erase the
              // valid id received in the preceding boot payload.
              setCurrentSessionId((currentSessionId) => message.sessionId || currentSessionId);
              if (message.sessionId) setCurrentSessionPersisted(message.sessionPersisted === true);
              setCoordination((current) =>
                resolveSnapshotCoordination(current, message.coordination),
              );
              if (nextSnapshot) {
                mergeAuthoritativeSnapshot(message);
              }
              startTransition(() => {
                setDashboard(nextSnapshot?.dashboard || EMPTY_DASHBOARD);
                setEvents(nextSnapshot?.events || []);
              });
            } else if (message.type === "session.snapshot") {
              const nextSnapshot = sessionSnapshotFromPayload(message);
              if (nextSnapshot) {
                mergeAuthoritativeSnapshot(message);
              }
            } else if (message.type === "ask_user.prompt" || message.type === "ask_user.resolved") {
              setAskUserPrompts((current) => upsertPrompt(current, message.prompt));
            } else if (message.type === "tool.invoke.result") {
              const requestId = typeof message.requestId === "string" ? message.requestId : "";
              if (message.ok) {
                settleToolInvoke(requestId, "resolve", message);
              } else {
                settleToolInvoke(
                  requestId,
                  "reject",
                  new Error(message.error?.message || "Tool invocation failed"),
                );
              }
            } else if (message.type === "error") {
              pendingModelKeySaveRef.current = applySocketErrorFrame(message, {
                pendingModelKeySaveActionId: pendingModelKeySaveRef.current,
                setModelSetupError,
                setToast,
              });
            }
          },
          onClose: () => {
            window.clearTimeout(bootTimeout);
            if (wsRef.current !== ws) return;
            rejectChannelRequests();
            const next = transition("close");
            // On the fallback the HTTP state keeps serving while the socket retries.
            if (next.phase === "disconnected") {
              setSupportsSessionActions(false);
              setRole("disconnected");
            }
            if (!disposed) {
              reconnect = window.setTimeout(retry, eventChannelRetryDelay(next.attempt));
            }
          },
        });
      } catch {
        ws = null;
      }
      if (!ws) {
        wsRef.current = null;
        transition("unavailable");
        void connectHttpFallback();
        return;
      }
      // A slow boot is not a dead socket: serve the page over HTTP meanwhile and
      // keep the socket, which takes over when its boot arrives.
      bootTimeout = window.setTimeout(() => {
        if (disposed || wsRef.current !== ws) return;
        const from = channelRef.current.phase;
        if (transition("boot-timeout").phase !== from) void connectHttpFallback();
      }, resolveEventChannelBootTimeout(transport.kind));
      wsRef.current = ws;
    };

    const reconnectOnForeground = ({ force = false } = {}) => {
      if (disposed || navigator.onLine === false) return;
      const documentVisibility =
        typeof document === "undefined" ? "visible" : document.visibilityState;
      if (documentVisibility === "visible") setForegroundSignal((count) => count + 1);
      if (
        !force &&
        !shouldReconnectOnForeground({
          documentVisibility,
          readyState: wsRef.current?.readyState,
        })
      ) {
        return;
      }
      window.clearTimeout(reconnect);
      setSupportsSessionActions(false);
      setRole("connecting");
      const previousChannel = wsRef.current;
      // Replacing the channel intentionally ignores its eventual onClose. Clear
      // its request ownership now so callers do not wait for a lost reply.
      rejectChannelRequests();
      wsRef.current = null;
      previousChannel?.close?.();
      transition("restart");
      connect();
    };

    connect();
    const handleOffline = () => {
      // The browser runtime can retain its elected writer role while a network
      // transition is still propagating through the hosted transport. Disable
      // every action surface immediately; saved checkpoints remain readable,
      // but no mutation may be queued until the connection is restored.
      setSupportsSessionActions(false);
      setRole("offline");
    };
    // Browser offline mode can leave a WebSocket (or the hosted channel)
    // nominally open. A fresh boot is still required to restore writability.
    const handleOnline = () => reconnectOnForeground({ force: true });
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    if (navigator.onLine === false) handleOffline();
    window.addEventListener("focus", reconnectOnForeground);
    document.addEventListener("visibilitychange", reconnectOnForeground);
    return () => {
      disposed = true;
      window.clearTimeout(reconnect);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", reconnectOnForeground);
      document.removeEventListener("visibilitychange", reconnectOnForeground);
      wsRef.current?.close();
    };
  }, [
    applyBootstrap,
    mergeAuthoritativeSnapshot,
    setModelSetupError,
    setToast,
    settleToolInvoke,
    transport,
  ]);

  const sendHttpFallbackMessage = useCallback(
    async (request) => {
      try {
        const data = await transport.postCommand(request.path, request.body);
        applyBootstrap(data);
        toastModelSetupNotice(data, setToast);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notifySessionActionError(request.actionId);
        // Same rule as the socket path: inline in setup, or a toast, not both.
        if (request.type === "model.setup.save_api_key") setModelSetupError(message);
        else setToast(message, { destructive: true });
      }
    },
    [applyBootstrap, setModelSetupError, setToast, transport],
  );

  const send = useCallback(
    (type, payload = {}) => {
      const socket = openChannel();
      if (!socket) {
        const request = buildHttpFallbackMessageRequest(type, payload);
        if (!request) {
          setToast("GUI connection is not open.", { destructive: true });
          return false;
        }
        void sendHttpFallbackMessage({ ...request, type, actionId: payload.actionId });
        return true;
      }
      try {
        const socketMessage =
          type === "tool.invoke"
            ? buildToolInvokeSocketMessage(payload, currentSessionId, payload.sessionId)
            : buildSessionActionSocketMessage(type, payload, currentSessionId);
        if (type === "model.setup.save_api_key") {
          pendingModelKeySaveRef.current = String(socketMessage.actionId || "");
        }
        socket.send(JSON.stringify(socketMessage));
        return true;
      } catch (error) {
        // The request never left the browser, so nothing can answer it.
        if (type === "model.setup.save_api_key") pendingModelKeySaveRef.current = "";
        setToast(error instanceof Error ? error.message : String(error), { destructive: true });
        return false;
      }
    },
    [currentSessionId, openChannel, sendHttpFallbackMessage, setToast],
  );

  const invokeTool = useCallback(
    async (toolName, args = {}, targetSessionId = "", options = {}) => {
      let resolvedSessionId = String(targetSessionId || currentSessionId).trim();
      if (!resolvedSessionId) {
        try {
          const bootstrap = await transport.bootstrap();
          resolvedSessionId = String(
            bootstrap?.sessionId || bootstrap?.snapshot?.sessionId || "",
          ).trim();
          if (!resolvedSessionId) throw new Error("Open a session before running this tool.");
          setCurrentSessionId(resolvedSessionId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setToast(message, { destructive: true });
          return Promise.reject(new Error(message));
        }
      }
      const socket = openChannel();
      if (!socket) {
        try {
          const request = buildToolInvokeHttpFallbackRequest(
            toolName,
            args,
            resolvedSessionId,
            resolvedSessionId,
            options,
          );
          return await transport.invokeTool(request.body);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setToast(message, { destructive: true });
          return Promise.reject(new Error(message));
        }
      }

      const requestId = `tool-${Date.now()}-${requestSeqRef.current++}`;
      const actionId = createSessionActionId("tool");
      const timeout = window.setTimeout(() => {
        rejectTimedOutToolInvoke(pendingToolInvokesRef.current, requestId);
      }, resolveToolInvokeTimeout(transport.kind));

      const promise = new Promise((resolve, reject) => {
        pendingToolInvokesRef.current.set(requestId, { resolve, reject, timeout });
      });

      try {
        socket.send(
          JSON.stringify(
            buildToolInvokeSocketMessage(
              {
                requestId,
                actionId,
                toolName,
                args,
                ...(options.recordTranscript === false ? { recordTranscript: false } : {}),
              },
              resolvedSessionId,
              resolvedSessionId,
            ),
          ),
        );
      } catch (error) {
        window.clearTimeout(timeout);
        pendingToolInvokesRef.current.delete(requestId);
        const message = error instanceof Error ? error.message : String(error);
        setToast(message, { destructive: true });
        return Promise.reject(new Error(message));
      }
      return promise;
    },
    [currentSessionId, openChannel, setToast, transport],
  );

  const newSession = useCallback(async () => {
    try {
      const data = await transport.createSession();
      setSupportsSessionActions(true);
      applyBootstrap(data, "", newSessionBootstrapOptions(data));
      const sessionId = String(data?.sessionId ?? "");
      if (data?.detached === true && sessionId) detachedSessionIds.add(sessionId);
      return sessionId;
    } catch (error) {
      setToast(error instanceof Error ? error.message : String(error), { destructive: true });
      return "";
    }
  }, [applyBootstrap, detachedSessionIds, setToast, transport]);

  const loadSession = useCallback(
    async (sessionId) => {
      const targetSessionId = String(sessionId ?? "").trim();
      if (!targetSessionId) return false;
      const revision = sessionRevisionsRef.current.get(targetSessionId) || 0;
      try {
        const data = await transport.loadSession(targetSessionId);
        setSupportsSessionActions(
          resolveSupportsSessionActions(data.supportsSessionActions, data.role, data.coordination),
        );
        return applyBootstrap(data, targetSessionId, {
          expectedRevision: revision,
          updateRole: false,
          updateVisibleState: false,
        });
      } catch (error) {
        setToast(error instanceof Error ? error.message : String(error), { destructive: true });
        return false;
      }
    },
    [applyBootstrap, setToast, transport],
  );

  // Re-reads a stored chat's model from the local server, which opens the
  // chat's file afresh. Silent: a failed read keeps what is shown. A snapshot
  // pushed meanwhile is newer, so the read is dropped.
  const refreshSessionModel = useCallback(
    async (sessionId) => {
      const targetSessionId = String(sessionId ?? "").trim();
      if (!targetSessionId || transport.kind !== "loopback") return;
      const revision = sessionRevisionsRef.current.get(targetSessionId) || 0;
      let data;
      try {
        data = await transport.loadSession(targetSessionId);
      } catch {
        return;
      }
      if ((sessionRevisionsRef.current.get(targetSessionId) || 0) !== revision) return;
      setSessionSnapshots((current) => mergeSessionModelOnly(current, data));
    },
    [transport],
  );

  // After a run, the event channel pushes the session's settled snapshot. On
  // the HTTP fallback (no socket, or one whose boot is overdue) nothing does, and
  // the transcript would keep its live rows until a reload. Hosted refreshes
  // after every run stream itself.
  const syncSessionAfterRun = useCallback(
    (sessionId) => {
      const targetSessionId = String(sessionId ?? "").trim();
      if (!targetSessionId || transport.kind !== "loopback" || openChannel()) {
        return;
      }
      const revision = sessionRevisionsRef.current.get(targetSessionId) || 0;
      void transport
        .loadSession(targetSessionId)
        .then((data) => {
          if (sessionSnapshotFromPayload(data)?.sessionId !== targetSessionId) return;
          mergeAuthoritativeSnapshot(data, revision);
        })
        .catch(() => {
          // The live rows stay until the next snapshot or reload.
        });
    },
    [mergeAuthoritativeSnapshot, openChannel, transport],
  );

  return useMemo(
    () => ({
      role: resolveWritableRole(role, coordination),
      catalog,
      sessions,
      entries,
      events,
      sessionSnapshots,
      askUserPrompts,
      dashboard,
      currentSessionId,
      currentSessionPersisted,
      coordination,
      modelSetup,
      preferencesSnapshot,
      supportsSessionActions,
      setToast,
      send,
      invokeTool,
      newSession,
      isDetachedSession,
      loadSession,
      refreshSessionModel,
      foregroundSignal,
      syncSessionAfterRun,
      adoptSessionId,
    }),
    [
      role,
      coordination,
      catalog,
      sessions,
      entries,
      events,
      sessionSnapshots,
      askUserPrompts,
      dashboard,
      currentSessionId,
      currentSessionPersisted,
      modelSetup,
      preferencesSnapshot,
      supportsSessionActions,
      setToast,
      send,
      invokeTool,
      newSession,
      isDetachedSession,
      loadSession,
      refreshSessionModel,
      foregroundSignal,
      syncSessionAfterRun,
      adoptSessionId,
    ],
  );
}

function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function upsertPrompt(current, prompt) {
  if (!prompt?.id) return current;
  const next = current.filter((item) => item.id !== prompt.id);
  next.push(prompt);
  return next;
}

function mergeProviderStatus(catalog, providerId, status) {
  if (!providerId || !status) return catalog;
  return {
    ...catalog,
    providers: (catalog.providers || []).map((provider) =>
      provider.id === providerId
        ? {
            ...provider,
            status: status.state || provider.status,
            statusDetail: status,
          }
        : provider,
    ),
  };
}
