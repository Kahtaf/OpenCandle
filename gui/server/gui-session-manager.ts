import { existsSync } from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * Unsaved sessions a browser may hold that are not the server's current one.
 *
 * Starting a new chat normally replaces the Pi runtime's current session, which
 * tears down the current AgentSession. That is not possible while a run is in
 * flight there, so a new chat started meanwhile gets its own session instead
 * (`create`). When the replacement does happen, the outgoing session may be an
 * unsent new chat another tab still shows, so it is kept too (`retain`).
 * Either way the session stays in memory here (Pi writes the file only once the
 * first reply lands) and its runs go through the same dedicated-session path as
 * any reopened, non-current session. Once the session is on disk the
 * saved-session list owns resolution again. A session whose run is still in
 * flight is never evicted: until its first reply lands, this registry is the
 * only way its bootstrap and Stop routes can find it.
 */
export interface DetachedSessionRegistry {
  create(cwd: string, sessionDir: string): SessionManager;
  /** Keeps a session that stops being the current one before it was ever saved. */
  retain(manager: SessionManager): void;
  /** Drops a deleted session, so its id does not resolve again. */
  forget(sessionId: string): void;
  get(sessionId: string): SessionManager | undefined;
}

const DEFAULT_DETACHED_SESSION_LIMIT = 32;

export function createDetachedSessionRegistry(
  options: { limit?: number; hasActiveRun?: (sessionId: string) => boolean } = {},
): DetachedSessionRegistry {
  const limit = Math.max(1, options.limit ?? DEFAULT_DETACHED_SESSION_LIMIT);
  const hasActiveRun = options.hasActiveRun ?? (() => false);
  const sessions = new Map<string, SessionManager>();

  const isSaved = (manager: SessionManager) => {
    const sessionFile = manager.getSessionFile();
    return Boolean(sessionFile && existsSync(sessionFile));
  };
  const add = (manager: SessionManager) => {
    const sessionId = manager.getSessionId();
    sessions.set(sessionId, manager);
    // Past the limit only while every older session has a run in flight.
    for (const oldest of sessions.keys()) {
      if (sessions.size <= limit || oldest === sessionId) break;
      if (!hasActiveRun(oldest)) sessions.delete(oldest);
    }
  };

  return {
    create(cwd, sessionDir) {
      const manager = SessionManager.create(cwd, sessionDir);
      add(manager);
      return manager;
    },
    retain(manager) {
      if (!isSaved(manager)) add(manager);
    },
    forget(sessionId) {
      sessions.delete(sessionId);
    },
    get(sessionId) {
      const manager = sessions.get(sessionId);
      if (!manager) return undefined;
      if (isSaved(manager)) {
        sessions.delete(sessionId);
        return undefined;
      }
      return manager;
    },
  };
}
