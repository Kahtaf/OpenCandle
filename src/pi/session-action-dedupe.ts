import { readFileSync, unlinkSync } from "node:fs";
import { basename } from "node:path";
import {
  isMissingFileError,
  parseSessionActionStore,
  readSessionActionStore,
  type SessionActionStore,
  sessionActionStorePath,
  writeSessionActionStore,
} from "./session-action-store.js";
import { type SessionLockScopeSource, writerLockScopeForSession } from "./session-writer-lock.js";

const MAX_SNAPSHOT_BYTES = 1_024 * 1_024;

export function hasAcceptedSessionAction(
  sessionManager: SessionLockScopeSource,
  actionId: string,
  fingerprint?: string,
): boolean {
  const normalizedActionId = actionId.trim();
  if (!normalizedActionId) return false;
  const store = readAcceptedActionStore(sessionManager);
  requireMatchingFingerprint(store, normalizedActionId, fingerprint);
  return store.acceptedActionIds.includes(normalizedActionId);
}

export function hasPendingSessionAction(
  sessionManager: SessionLockScopeSource,
  actionId: string,
  fingerprint?: string,
): boolean {
  const normalizedActionId = actionId.trim();
  if (!normalizedActionId) return false;
  const store = readAcceptedActionStore(sessionManager);
  requireMatchingFingerprint(store, normalizedActionId, fingerprint);
  return store.pendingActions.some((record) => record.id === normalizedActionId);
}

export function recordPendingSessionAction(
  sessionManager: SessionLockScopeSource,
  actionId: string,
  fingerprint?: string,
  options: { durable?: boolean } = {},
): void {
  const normalizedActionId = actionId.trim();
  if (
    !normalizedActionId ||
    hasAcceptedSessionAction(sessionManager, normalizedActionId, fingerprint)
  )
    return;
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return;
  const store = readAcceptedActionStore(sessionManager);
  requireMatchingFingerprint(store, normalizedActionId, fingerprint);
  if (store.pendingActions.some((record) => record.id === normalizedActionId)) return;
  const pendingActions = [
    ...store.pendingActions.slice(-499),
    {
      id: normalizedActionId,
      pendingAtMs: Date.now(),
      ...(options.durable ? { durable: true } : {}),
    },
  ];
  writeSessionActionStore(storePath, {
    acceptedActionIds: store.acceptedActionIds,
    pendingActions,
    actionFingerprints: withFingerprint(store.actionFingerprints, normalizedActionId, fingerprint),
  });
}

export function clearPendingSessionAction(
  sessionManager: SessionLockScopeSource,
  actionId: string,
): void {
  const normalizedActionId = actionId.trim();
  if (!normalizedActionId) return;
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return;
  const store = readAcceptedActionStore(sessionManager);
  if (!store.pendingActions.some((record) => record.id === normalizedActionId)) return;
  writeSessionActionStore(storePath, {
    acceptedActionIds: store.acceptedActionIds,
    pendingActions: store.pendingActions.filter((record) => record.id !== normalizedActionId),
    actionFingerprints: store.actionFingerprints,
  });
}

export function recordAcceptedSessionAction(
  sessionManager: SessionLockScopeSource,
  actionId: string,
  fingerprint?: string,
): void {
  const normalizedActionId = actionId.trim();
  if (!normalizedActionId) return;
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return;
  const store = readAcceptedActionStore(sessionManager);
  requireMatchingFingerprint(store, normalizedActionId, fingerprint);
  if (store.acceptedActionIds.includes(normalizedActionId) && !fingerprint) return;
  const acceptedActionIds = store.acceptedActionIds.includes(normalizedActionId)
    ? store.acceptedActionIds
    : [...store.acceptedActionIds.slice(-499), normalizedActionId];
  const pendingActions = store.pendingActions.filter((record) => record.id !== normalizedActionId);
  writeSessionActionStore(storePath, {
    acceptedActionIds,
    pendingActions,
    actionFingerprints: withFingerprint(store.actionFingerprints, normalizedActionId, fingerprint),
  });
}

export interface SessionActionStoreSnapshot {
  filename: string;
  content: string;
}

export function readSessionActionStoreSnapshot(
  sessionManager: SessionLockScopeSource,
): SessionActionStoreSnapshot | undefined {
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return undefined;
  try {
    const content = readFileSync(storePath, "utf8");
    parseSnapshot(content);
    return { filename: basename(storePath), content };
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

export function restoreSessionActionStoreSnapshot(
  sessionManager: SessionLockScopeSource,
  content: string,
): void {
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return;
  writeSessionActionStore(storePath, parseSnapshot(content));
}

export function deleteSessionActionStore(sessionManager: SessionLockScopeSource): void {
  const storePath = acceptedActionStorePath(sessionManager);
  if (!storePath) return;
  try {
    unlinkSync(storePath);
  } catch {
    // Missing or already-removed sidecars do not block session deletion.
  }
}

function parseSnapshot(content: string): SessionActionStore {
  if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES) {
    throw new Error("Session action snapshot is too large");
  }
  return parseSessionActionStore(content);
}

function readAcceptedActionStore(sessionManager: SessionLockScopeSource): SessionActionStore {
  const storePath = acceptedActionStorePath(sessionManager);
  return (
    (storePath && readSessionActionStore(storePath)) || {
      acceptedActionIds: [],
      pendingActions: [],
      actionFingerprints: {},
    }
  );
}

function withFingerprint(
  fingerprints: Record<string, string>,
  actionId: string,
  fingerprint?: string,
): Record<string, string> {
  const normalized = fingerprint?.trim();
  return normalized ? { ...fingerprints, [actionId]: normalized } : fingerprints;
}

function requireMatchingFingerprint(
  store: SessionActionStore,
  actionId: string,
  fingerprint?: string,
): void {
  const normalized = fingerprint?.trim();
  const existing = Object.hasOwn(store.actionFingerprints, actionId)
    ? store.actionFingerprints[actionId]
    : undefined;
  if (normalized && existing && normalized !== existing) {
    throw new Error("Action id was already used with different input");
  }
}

function acceptedActionStorePath(sessionManager: SessionLockScopeSource): string {
  try {
    return sessionActionStorePath(writerLockScopeForSession(sessionManager));
  } catch {
    return "";
  }
}
