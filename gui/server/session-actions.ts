import { unlink } from "node:fs/promises";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { getSessionCancellationState } from "../../src/pi/session-cancellation.js";
import type { DetachedSessionRegistry } from "./gui-session-manager.js";
import type {
  LocalSessionCoordinator,
  SessionActionEnvelope,
} from "./local-session-coordinator.js";
import { type PromptObservation, selectReplayPrompt } from "./prompt-observation.js";
import {
  settleIdleGraceMsForPrompt,
  waitForNewEntryId,
  waitForResolvedToolCalls,
  waitForSessionTurnSettlement,
} from "./session-entry-wait.js";
import {
  isCoordinatorOwnerAlive,
  readWriterLock,
  writerLockScopeForSession,
} from "./writer-lock.js";

interface AskUserBridge {
  answer(id: string, answer: string): boolean;
  cancel(id: string): boolean;
  has?(id: string, sessionId?: string): boolean;
}

interface SessionActionsRuntime {
  newSession(): Promise<{ cancelled: boolean }>;
}

interface SessionActionClient {
  send(message: unknown): void;
}

export interface SessionActionsController {
  handleAskUserAnswer(id: string, value: unknown, action?: SessionActionMeta): Promise<void>;
  handleAskUserCancel(id: string, action?: SessionActionMeta): Promise<void>;
  handleNewSession(options?: NewSessionOptions): Promise<NewSessionResult | undefined>;
  handleRenameSession(path: string, name: string): Promise<void>;
  handleDeleteSession(client: SessionActionClient, path: string): Promise<void>;
  /**
   * Resolves once no replacement of the current session is under way. A chat
   * run waits for it before it looks its session up: a run admitted halfway
   * would start on an AgentSession that is being disposed.
   */
  waitForSessionReplacement?(): Promise<void>;
}

export interface SessionActionsControllerOptions {
  role: string;
  cwd: string;
  sessionDir: string;
  getSession: () => AgentSession;
  getSessionManager: () => SessionManager;
  askUserBridge: AskUserBridge;
  runtime: SessionActionsRuntime;
  sendBoot: (client: SessionActionClient) => void;
  broadcastState: () => void;
  broadcastSessions: () => void;
  localSessionCoordinator?: LocalSessionCoordinator;
  detachedSessions?: DetachedSessionRegistry;
  /** True while this process has a chat run admitted for the session. */
  hasActiveRun?: (sessionId: string) => boolean;
}

export interface NewSessionOptions {
  /**
   * When the current session is still running, create a separate fresh
   * session instead of rejecting. Only callers that can hand the new session
   * id back to the browser (the HTTP route) opt in.
   */
  allowDetached?: boolean;
}

export interface NewSessionResult {
  /** Set when the runtime kept its running current session. */
  detachedSessionManager?: SessionManager;
}

export interface SessionActionMeta {
  sessionId?: string;
  actionId?: string;
  allowProxy?: boolean;
}

/**
 * Raised when a destructive session switch (new/delete-current) is asked
 * for while the current session still has an active GUI run. Passive
 * navigation (e.g. re-entering the home screen) must not implicitly abort a
 * live run; the caller retries after the run settles.
 */
export class SessionBusyError extends Error {
  readonly code = "session_busy";
  constructor(message = "Session already has an active run") {
    super(message);
    this.name = "SessionBusyError";
  }
}

export function createSessionActionsController({
  role,
  cwd,
  sessionDir,
  getSession,
  getSessionManager,
  askUserBridge,
  runtime,
  sendBoot,
  broadcastState,
  broadcastSessions,
  localSessionCoordinator,
  detachedSessions,
  hasActiveRun = () => false,
}: SessionActionsControllerOptions): SessionActionsController {
  function ensureWriter(): void {
    if (role !== "writer") throw new Error("Read-only follower mode");
  }

  // The server alone replaces its current session, one replacement at a time.
  // New chat and delete can arrive together (a browser that deletes its open
  // chat also goes home, which asks for a fresh one), and from several tabs.
  let replacements: Promise<unknown> = Promise.resolve();
  function serializeReplacement<T>(task: () => Promise<T>): Promise<T> {
    const result = replacements.then(task);
    replacements = result.catch(() => undefined);
    return result;
  }

  async function waitForSessionReplacement(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = replacements;
      await seen;
    } while (seen !== replacements);
  }

  function isCurrentSessionBusy(): boolean {
    const session = getSession();
    const activeRun = getSessionCancellationState(session)?.current;
    return Boolean(
      activeRun ||
        session.isStreaming ||
        session.pendingMessageCount > 0 ||
        // Admitted, but still in setup before the session itself looks busy.
        hasActiveRun(getSessionManager().getSessionId()),
    );
  }

  function assertCurrentSessionIdle(): void {
    if (isCurrentSessionBusy()) throw new SessionBusyError();
  }

  async function handleAskUserAnswer(
    id: string,
    value: unknown,
    action?: SessionActionMeta,
  ): Promise<void> {
    const answer = String(value ?? "").trim();
    if (!answer) throw new Error("Answer cannot be empty");
    await routeAskUserAction("ask_user.answer", id, { id, answer }, action, () =>
      askUserBridge.answer(id, answer),
    );
  }

  async function handleAskUserCancel(id: string, action?: SessionActionMeta): Promise<void> {
    await routeAskUserAction("ask_user.cancel", id, { id }, action, () => askUserBridge.cancel(id));
  }

  /**
   * Settle a question here when this process owns it, and proxy only when
   * another live process holds the target session's run. A reopened
   * (non-current) session whose run this process started holds its question
   * in this process's bridge; proxying it would target this process itself.
   */
  async function routeAskUserAction(
    actionType: "ask_user.answer" | "ask_user.cancel",
    id: string,
    payload: Record<string, unknown>,
    action: SessionActionMeta | undefined,
    settle: () => boolean,
  ): Promise<void> {
    const ownsPrompt = askUserBridge.has?.(id, action?.sessionId?.trim() || undefined) ?? false;
    if (!ownsPrompt && shouldProxyAskUserAction(action)) {
      const route = await proxyAskUserAction(actionType, payload, action);
      if (route === "proxied") return;
      if (route === "unavailable") throw new Error("OpenCandle is reconnecting to this session.");
    }
    await runCoordinatedSessionAction(actionType, action, async () => {
      if (!settle()) throw new Error("Unknown or resolved question");
    });
  }

  async function handleNewSession(options: NewSessionOptions = {}): Promise<NewSessionResult> {
    ensureWriter();
    return serializeReplacement(async () => {
      if (isCurrentSessionBusy()) {
        // Replacing the runtime session would tear down the run in flight.
        // Leave it running and give the new chat its own session.
        if (!options.allowDetached || !detachedSessions) throw new SessionBusyError();
        return { detachedSessionManager: detachedSessions.create(cwd, sessionDir) };
      }
      // An unsent chat may still be open in another tab, whose first message
      // must find it.
      const outgoing = getSessionManager();
      await replaceCurrentSession();
      detachedSessions?.retain(outgoing);
      return {};
    });
  }

  async function replaceCurrentSession(): Promise<void> {
    const result = await runtime.newSession();
    if (result.cancelled) throw new Error("Session switch cancelled");
  }

  async function handleRenameSession(path: string, name: string): Promise<void> {
    ensureWriter();
    const nextName = name.trim();
    if (!nextName) throw new Error("Session name cannot be empty");
    const sessionManager = getSessionManager();
    if (sessionManager.getSessionFile() === path) {
      sessionManager.appendSessionInfo(nextName);
      return;
    }
    await renameSessionFile(cwd, sessionDir, path, nextName);
  }

  async function handleDeleteSession(client: SessionActionClient, path: string): Promise<void> {
    ensureWriter();
    await serializeReplacement(() => deleteSession(client, path));
    broadcastSessions();
  }

  async function deleteSession(client: SessionActionClient, path: string): Promise<void> {
    const deletingCurrent = getSessionManager().getSessionFile() === path;
    if (deletingCurrent) assertCurrentSessionIdle();
    // Unlinking a file its writer still appends to would recreate it without
    // a session header. A run holds the writer lock only after its setup, and
    // the lock of the current session is always this server's own.
    await deleteSessionFile(cwd, sessionDir, path, (sessionId) => {
      if (hasActiveRun(sessionId)) throw new SessionBusyError();
      const writerPid = deletingCurrent ? null : liveWriterPid(path);
      if (writerPid === process.pid) throw new SessionBusyError();
      if (writerPid !== null) {
        throw new SessionBusyError(
          "This chat is open in another OpenCandle window. Close it there, then delete it.",
        );
      }
      detachedSessions?.forget(sessionId);
    });
    if (deletingCurrent) {
      await replaceCurrentSession();
      sendBoot(client);
      broadcastState();
    }
  }

  return {
    handleAskUserAnswer,
    handleAskUserCancel,
    handleNewSession,
    handleRenameSession,
    handleDeleteSession,
    waitForSessionReplacement,
  };

  async function runCoordinatedSessionAction(
    actionType: SessionActionEnvelope["actionType"],
    action: SessionActionMeta | undefined,
    handler: () => Promise<void> | void,
  ): Promise<void> {
    if (!localSessionCoordinator || !action?.actionId) {
      await handler();
      return;
    }
    const sessionId = action.sessionId?.trim();
    if (!sessionId) throw new Error("sessionId is required");
    const result = await localSessionCoordinator.runSessionAction(
      { sessionId, actionId: action.actionId, actionType },
      async () => {
        await handler();
        return { accepted: true };
      },
    );
    if (!result.ok) throw new Error(result.message);
  }

  /**
   * "proxied": another process accepted the action. "local": this process is
   * the session's run owner (or the proxy target), so settle it here.
   * "unavailable": the owner cannot be reached.
   */
  async function proxyAskUserAction(
    actionType: "ask_user.answer" | "ask_user.cancel",
    payload: Record<string, unknown>,
    action: SessionActionMeta | undefined,
  ): Promise<"proxied" | "local" | "unavailable"> {
    // allowProxy: false marks the coordinator receiver; re-proxying loops.
    if (action?.allowProxy === false) return "local";
    const sessionManager = await resolveActionSessionManager(action);
    const lock = readWriterLock(writerLockScopeForSession(sessionManager));
    if (!lock || lock.pid === process.pid) return role === "writer" ? "local" : "unavailable";
    if (!lock.coordinatorEndpoint || !lock.coordinatorSecret) return "unavailable";
    if (lock.processKind === "tui") return "unavailable";
    const endpoint = new URL("/api/local-coordinator/ask-user", lock.coordinatorEndpoint);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-opencandle-coordinator-secret": lock.coordinatorSecret,
        },
        body: JSON.stringify({
          sessionId: action?.sessionId,
          actionId: action?.actionId || "",
          actionType,
          payload,
        }),
      });
    } catch {
      return "unavailable";
    }
    if (response.ok) return "proxied";
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || "OpenCandle is reconnecting to this session.");
  }

  function shouldProxyAskUserAction(action: SessionActionMeta | undefined): boolean {
    if (role !== "writer") return true;
    const targetSessionId = action?.sessionId?.trim();
    return Boolean(targetSessionId && targetSessionId !== getSessionManager().getSessionId());
  }

  async function resolveActionSessionManager(
    action: SessionActionMeta | undefined,
  ): Promise<SessionManager> {
    const current = getSessionManager();
    const targetSessionId = action?.sessionId?.trim();
    if (!targetSessionId || targetSessionId === current.getSessionId()) return current;
    const sessions = await SessionManager.list(cwd, sessionDir);
    const match = sessions.find((candidate) => candidate.id === targetSessionId);
    if (!match) throw new Error("Unknown saved session");
    return SessionManager.open(match.path, sessionDir, cwd);
  }
}

export async function promptAndSettle(
  runSession: AgentSession,
  prompt: string,
  beforeIds: Set<string>,
  observation?: PromptObservation,
  options?: { images?: Array<{ type: "image"; data: string; mimeType: string }> },
  isCancelled?: () => boolean,
): Promise<void> {
  await runSession.prompt(prompt, options);
  await settleWithEventProgress(
    runSession,
    settleIdleGraceMsForPrompt(prompt, runSession.sessionManager.getEntries(), beforeIds),
    isCancelled,
  );
  await waitForNewEntryId(
    () => runSession.sessionManager.getEntries().map((entry) => entry.id),
    beforeIds,
  );
  await waitForResolvedToolCalls(() => runSession.sessionManager.getEntries());
  // A stopped run must not re-send its workflow prompt.
  if (isCancelled?.()) return;
  await replayObservedWorkflowPromptIfNeeded(runSession, prompt, observation);
}

/**
 * Settle wait fed by a session-event counter: a single long model generation
 * keeps isStreaming/pendingMessageCount frozen for its whole duration, and
 * without an activity signal the stall detector killed healthy long turns.
 *
 * `idleGraceMs` widens the default idle window for a dispatched multi-step
 * workflow (see settleIdleGraceMsForPrompt): the gap between one step's
 * turn going idle and the workflow runner sending the next step's prompt
 * can easily exceed the default grace, which is tuned for an ordinary
 * single-turn reply.
 */
async function settleWithEventProgress(
  runSession: AgentSession,
  idleGraceMs?: number,
  isCancelled?: () => boolean,
): Promise<void> {
  let progressToken = 0;
  const unsubscribe = runSession.subscribe(() => {
    progressToken += 1;
  });
  try {
    await waitForSessionTurnSettlement(
      () => ({
        isStreaming: runSession.isStreaming,
        pendingMessageCount: runSession.pendingMessageCount,
        progressToken,
      }),
      {
        ...(idleGraceMs !== undefined ? { idleGraceMs } : {}),
        ...(isCancelled ? { isCancelled } : {}),
      },
    );
  } finally {
    unsubscribe();
  }
}

export async function replayObservedWorkflowPromptIfNeeded(
  runSession: AgentSession,
  originalPrompt: string,
  observation?: PromptObservation,
): Promise<void> {
  if (!observation) return;
  const replayPrompt = selectReplayPrompt(observation, originalPrompt);
  if (!replayPrompt) return;

  // V1 attachment replay is text-only: the recorded expanded prompt is
  // re-sent, but image bytes are not replayed.
  await runSession.prompt(replayPrompt, {
    expandPromptTemplates: false,
    source: "extension",
  });
  await settleWithEventProgress(runSession);
  await waitForResolvedToolCalls(() => runSession.sessionManager.getEntries());
}

export async function renameSessionFile(
  cwd: string,
  sessionDir: string,
  sessionPath: string,
  nextName: string,
): Promise<void> {
  const target = await resolveListedSession(cwd, sessionDir, sessionPath);
  SessionManager.open(target.path).appendSessionInfo(nextName);
}

export async function deleteSessionFile(
  cwd: string,
  sessionDir: string,
  sessionPath: string,
  assertDeletable: (sessionId: string) => void = () => {},
): Promise<void> {
  const target = await resolveListedSession(cwd, sessionDir, sessionPath);
  assertDeletable(target.id);
  await unlink(target.path);
}

function liveWriterPid(sessionPath: string): number | null {
  const lock = readWriterLock(sessionPath);
  return lock !== null && isCoordinatorOwnerAlive(lock.pid) ? lock.pid : null;
}

async function resolveListedSession(cwd: string, sessionDir: string, sessionPath: string) {
  const sessions = await SessionManager.list(cwd, sessionDir);
  const target = sessions.find((session) => session.path === sessionPath);
  if (!target) throw new Error("Unknown saved session");
  return target;
}
