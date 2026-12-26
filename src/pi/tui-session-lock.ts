import { existsSync } from "node:fs";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  type AcquireResult,
  acquireWriterLock,
  isCoordinatorOwnerAlive,
  migrateWriterLockScope,
  readWriterLock,
  refreshWriterLock,
  releaseWriterLock,
  writerLockScopeForSession,
} from "./session-writer-lock.js";

const OWNED_ELSEWHERE =
  "That chat is open in another OpenCandle window. Continue it there, or close that window first.";

/** Keeps the terminal's writer lock on the chat the terminal is showing. */
export class TuiSessionLock {
  private scope: string | undefined;
  /** The chat being switched to; its lock is held before the old one is let go. */
  private nextScope: string | undefined;
  private lost = false;

  constructor(
    private manager: SessionManager,
    private readonly coordinator: { endpoint: string; secret: string },
  ) {}

  get sessionManager(): SessionManager {
    return this.manager;
  }

  get switching(): boolean {
    return this.nextScope !== undefined;
  }

  /** Take the lock of the chat the terminal starts with. */
  async acquire(): Promise<AcquireResult> {
    const scope = writerLockScopeForSession(this.manager);
    const result = await this.acquireScope(scope);
    if (result.role === "writer") this.scope = scope;
    return result;
  }

  /** Why the terminal may not switch to this chat, if another window owns it. */
  refusalFor(sessionFile: string): string | undefined {
    if (sessionFile === this.scope) return undefined;
    const lock = readWriterLock(sessionFile);
    return lock && lock.pid !== process.pid && isCoordinatorOwnerAlive(lock.pid)
      ? OWNED_ELSEWHERE
      : undefined;
  }

  /**
   * Open the next chat under its own lock, then let go of the previous one.
   * When that fails the terminal keeps the lock it had.
   */
  async switchTo<T>(next: SessionManager, open: () => Promise<T>): Promise<T> {
    const scope = writerLockScopeForSession(next);
    const changesScope = scope !== this.scope;
    this.nextScope = scope;
    let opened: T;
    try {
      if (changesScope && (await this.acquireScope(scope)).role !== "writer") {
        throw new Error(OWNED_ELSEWHERE);
      }
      reread(next);
      opened = await open();
    } catch (error) {
      this.nextScope = undefined;
      if (changesScope) releaseWriterLock(scope);
      throw error;
    }
    if (changesScope && this.scope) releaseWriterLock(this.scope);
    this.scope = scope;
    this.manager = next;
    this.nextScope = undefined;
    this.lost = false;
    return opened;
  }

  /** Follow the chat when its own file moved; throws once ownership is lost. */
  sync(): void {
    if (this.lost) throw new Error("OpenCandle is reconnecting to this session.");
    const scope = writerLockScopeForSession(this.manager);
    if (!this.scope || scope === this.scope) return;
    if (!migrateWriterLockScope(this.scope, scope)) {
      this.lost = true;
      throw new Error("OpenCandle is reconnecting to this session.");
    }
    this.scope = scope;
  }

  refresh(): void {
    this.sync();
    if (this.scope) refreshWriterLock(this.scope);
  }

  /** Synchronous, so it also works while the process exits. */
  release(): void {
    for (const scope of [this.scope, this.nextScope]) {
      if (scope) releaseWriterLock(scope);
    }
  }

  private acquireScope(scope: string): Promise<AcquireResult> {
    return acquireWriterLock(scope, "tui", {
      coordinatorEndpoint: this.coordinator.endpoint,
      coordinatorSecret: this.coordinator.secret,
    });
  }
}

/** The chat was read before its lock was held, so its last owner may have added to it since. */
function reread(sessionManager: SessionManager): void {
  const file = sessionManager.getSessionFile();
  if (file && existsSync(file)) sessionManager.setSessionFile(file);
}
