import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type ProcessKind = "tui" | "gui";

export interface WriterLock {
  pid: number;
  processKind: ProcessKind;
  acquiredAt: string;
  lastHeartbeat: string;
  protocolVersion?: number;
  scope?: string;
  ownerId?: string;
  coordinatorEndpoint?: string;
  coordinatorSecret?: string;
  recoveryState?: "ambiguous" | "live";
}

export interface AcquireOptions {
  pid?: number;
  ownerId?: string;
  coordinatorEndpoint?: string;
  coordinatorSecret?: string;
  staleGraceMs?: number;
  now?: () => Date;
  isPidAlive?: (pid: number) => boolean;
}

export type AcquireResult =
  | { role: "writer"; lock: WriterLock }
  | { role: "follower"; lock: WriterLock };

export interface SessionLockScopeSource {
  getSessionFile(): string | undefined;
  getSessionDir(): string;
}

const DEFAULT_STALE_GRACE_MS = 15_000;
const WRITER_LOCK_PROTOCOL_VERSION = 1;
const PROCESS_STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString();
const PENDING_SESSION_ACTION_TTL_MS = 2 * 60 * 1000;

export async function acquireWriterLock(
  scopePath: string,
  processKind: ProcessKind,
  options: AcquireOptions = {},
): Promise<AcquireResult> {
  mkdirSync(dirname(lockPath(scopePath)), { recursive: true });
  const identity = lockIdentity(options);
  const staleGraceMs = options.staleGraceMs ?? DEFAULT_STALE_GRACE_MS;
  const pidAlive = options.isPidAlive ?? isCoordinatorOwnerAlive;
  const now = options.now ?? (() => new Date());

  const path = lockPath(scopePath);
  const buildLock = (): WriterLock => {
    const timestamp = now().toISOString();
    return {
      pid: identity.pid,
      processKind,
      acquiredAt: timestamp,
      lastHeartbeat: timestamp,
      protocolVersion: WRITER_LOCK_PROTOCOL_VERSION,
      scope: scopePath,
      ...(identity.ownerId ? { ownerId: identity.ownerId } : {}),
      ...(identity.coordinatorEndpoint
        ? { coordinatorEndpoint: identity.coordinatorEndpoint }
        : {}),
      ...(identity.coordinatorSecret ? { coordinatorSecret: identity.coordinatorSecret } : {}),
    };
  };

  const created = buildLock();
  if (createExclusive(path, created)) return { role: "writer", lock: created };

  const existing = snapshotLock(path)?.lock;
  if (existing) {
    const status = classifyLock(existing, staleGraceMs, pidAlive);
    if (status !== "recoverable")
      return { role: "follower", lock: withRecoveryState(existing, status) };
  }

  await sleep(staleGraceMs);
  const stale = snapshotLock(path);
  if (stale?.lock) {
    const status = classifyLock(stale.lock, staleGraceMs, pidAlive);
    if (status !== "recoverable") {
      return { role: "follower", lock: withRecoveryState(stale.lock, status) };
    }
  }

  const recovered = buildLock();
  const acquired = stale
    ? replaceStaleLock(path, stale, recovered, pidAlive)
    : createExclusive(path, recovered);
  if (acquired) return { role: "writer", lock: recovered };

  const current = readWriterLock(scopePath) ?? stale?.lock ?? existing;
  if (!current) throw new Error("Unable to determine active writer lock");
  return { role: "follower", lock: current };
}

/** One observed lock file. `id` changes whenever the file is written or replaced. */
interface LockSnapshot {
  id: string;
  /** Null when the content is not a lock, for example after a crash mid-write. */
  lock: WriterLock | null;
}

/**
 * Observe a lock before deciding on recovery; null when there is none. A lock
 * that exists and cannot be read is an error: its owner may be alive, so it
 * must not be mistaken for a missing or corrupt lock and taken over.
 */
function snapshotLock(path: string): LockSnapshot | null {
  let raw: string;
  let id: string;
  try {
    const fd = openSync(path, "r");
    try {
      const { ino, mtimeNs } = fstatSync(fd, { bigint: true });
      raw = readFileSync(fd, "utf8");
      id = createHash("sha256").update(`${ino}:${mtimeNs}:${raw}`).digest("hex").slice(0, 16);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw new Error(
      `The session lock ${path} exists but cannot be read, so another OpenCandle process may own this session. Close it, or check who owns the file.`,
      { cause: error },
    );
  }
  try {
    return { id, lock: JSON.parse(raw) as WriterLock };
  } catch {
    return { id, lock: null };
  }
}

/**
 * Replace exactly the stale lock that was observed, or return false.
 *
 * Deleting the stale file and creating a new one is unsafe: a rival may have
 * recovered it since, and the delete would remove the rival's live lock. So
 * contenders first compete for a claim file named after the stale lock. Only
 * the claim holder may replace that lock, it checks that the lock is unchanged,
 * and renaming the claim over it installs the new lock in one step.
 *
 * If a claim holder died before the rename, its claim is itself a stale lock,
 * and contenders compete for a claim named after that one.
 */
function replaceStaleLock(
  path: string,
  stale: LockSnapshot,
  next: WriterLock,
  pidAlive: (pid: number) => boolean,
): boolean {
  const abandonedClaims: string[] = [];
  let claim = `${path}.${stale.id}.claim`;
  while (!createClaim(claim, next)) {
    const held = snapshotLock(claim);
    if (!held?.lock || pidAlive(held.lock.pid)) return false;
    abandonedClaims.push(claim);
    claim = `${path}.${held.id}.claim`;
  }
  try {
    if (snapshotLock(path)?.id !== stale.id) return false;
    renameSync(claim, path);
    return true;
  } finally {
    // The stale lock is gone for good once its id changed, so these claims can
    // no longer admit anyone. A renamed claim is already gone.
    const replaced = snapshotLock(path)?.id !== stale.id;
    for (const file of replaced ? [claim, ...abandonedClaims] : [claim]) {
      rmSync(file, { force: true });
    }
  }
}

export function readWriterLock(scopePath: string): WriterLock | null {
  try {
    return JSON.parse(readFileSync(lockPath(scopePath), "utf8")) as WriterLock;
  } catch {
    return null;
  }
}

export function refreshWriterLock(
  scopePath: string,
  holder: number | { pid?: number; ownerId?: string; now?: () => Date } = process.pid,
): void {
  const identity =
    typeof holder === "number"
      ? { pid: holder, ownerId: holder === process.pid ? defaultOwnerId(holder) : undefined }
      : { pid: holder.pid ?? process.pid, ownerId: holder.ownerId, now: holder.now };
  const lock = readWriterLock(scopePath);
  if (!lock || !isSameLockOwner(lock, identity)) return;
  const refreshed = { ...lock, lastHeartbeat: (identity.now?.() ?? new Date()).toISOString() };
  // Replace the file whole: a write that fails halfway, such as on a full disk,
  // would empty the lock and let another process take the session.
  const tempPath = `${lockPath(scopePath)}.${process.pid}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(refreshed, null, 2), { mode: 0o600 });
    renameSync(tempPath, lockPath(scopePath));
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export function releaseWriterLock(
  scopePath: string,
  holder: number | { pid?: number; ownerId?: string } = process.pid,
): void {
  const identity =
    typeof holder === "number"
      ? { pid: holder, ownerId: holder === process.pid ? defaultOwnerId(holder) : undefined }
      : { pid: holder.pid ?? process.pid, ownerId: holder.ownerId };
  const lock = readWriterLock(scopePath);
  if (!lock || !isSameLockOwner(lock, identity)) return;
  try {
    unlinkSync(lockPath(scopePath));
  } catch {
    // Best effort shutdown cleanup.
  }
}

export function writerLockScopeForSession(sessionManager: SessionLockScopeSource): string {
  return sessionManager.getSessionFile() ?? sessionManager.getSessionDir();
}

export function migrateWriterLockScope(
  fromScopePath: string,
  toScopePath: string,
  holder: { pid?: number; ownerId?: string } = {},
): boolean {
  if (fromScopePath === toScopePath) return true;
  const pid = holder.pid ?? process.pid;
  const identity = {
    pid,
    ownerId: holder.ownerId ?? (pid === process.pid ? defaultOwnerId(pid) : undefined),
  };
  const lock = readWriterLock(fromScopePath);
  if (!lock || !isSameLockOwner(lock, identity)) return false;

  mkdirSync(dirname(lockPath(toScopePath)), { recursive: true });
  const nextLock = { ...lock, scope: toScopePath };
  let fd: number | undefined;
  try {
    fd = openSync(lockPath(toScopePath), "wx", 0o600);
    writeFileSync(fd, JSON.stringify(nextLock, null, 2));
  } catch {
    const destinationLock = readWriterLock(toScopePath);
    if (destinationLock && isSameLockOwner(destinationLock, identity)) {
      try {
        unlinkSync(lockPath(fromScopePath));
      } catch {
        // Best effort; destination lock is already authoritative for this owner.
      }
      migrateAcceptedActionStore(fromScopePath, toScopePath);
      return true;
    }
    if (destinationLock && !isSameLockOwner(destinationLock, identity)) {
      try {
        unlinkSync(lockPath(fromScopePath));
      } catch {
        // The canonical lock is already owned elsewhere; do not keep refreshing fallback.
      }
    }
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  try {
    unlinkSync(lockPath(fromScopePath));
  } catch {
    // Best effort; destination lock is now authoritative for the canonical scope.
  }
  migrateAcceptedActionStore(fromScopePath, toScopePath);
  return true;
}

function migrateAcceptedActionStore(fromScopePath: string, toScopePath: string): void {
  const fromPath = acceptedActionStorePath(fromScopePath);
  const toPath = acceptedActionStorePath(toScopePath);
  let fromActions: AcceptedActionStore;
  try {
    const parsed = JSON.parse(readFileSync(fromPath, "utf8")) as {
      acceptedActionIds?: unknown;
      pendingActionIds?: unknown;
      actionFingerprints?: unknown;
    };
    fromActions = parseAcceptedActionStore(parsed);
  } catch (error) {
    if (isMissingFileError(error)) return;
    throw error;
  }
  let toActions: AcceptedActionStore = {
    acceptedActionIds: [],
    pendingActions: [],
    actionFingerprints: {},
  };
  try {
    const parsed = JSON.parse(readFileSync(toPath, "utf8")) as {
      acceptedActionIds?: unknown;
      pendingActionIds?: unknown;
      actionFingerprints?: unknown;
    };
    toActions = parseAcceptedActionStore(parsed);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  const acceptedActionIds = [
    ...new Set([...toActions.acceptedActionIds, ...fromActions.acceptedActionIds]),
  ].slice(-500);
  const pendingActionsById = new Map<string, PendingActionRecord>();
  for (const action of [...toActions.pendingActions, ...fromActions.pendingActions]) {
    if (!acceptedActionIds.includes(action.id)) pendingActionsById.set(action.id, action);
  }
  const pendingActions = [...pendingActionsById.values()].slice(-500);
  const actionFingerprints: Record<string, string> = {};
  for (const store of [fromActions, toActions]) {
    for (const [id, fingerprint] of Object.entries(store.actionFingerprints)) {
      const existing = actionFingerprints[id];
      if (existing && existing !== fingerprint) {
        throw new Error(`Conflicting action fingerprint while migrating ${id}`);
      }
      actionFingerprints[id] = fingerprint;
    }
  }
  const retainedIds = new Set([...acceptedActionIds, ...pendingActions.map(({ id }) => id)]);
  const retainedFingerprints = Object.fromEntries(
    Object.entries(actionFingerprints).filter(([id]) => retainedIds.has(id)),
  );
  mkdirSync(dirname(toPath), { recursive: true });
  writeFileSync(
    toPath,
    JSON.stringify(
      {
        acceptedActionIds,
        pendingActionIds: pendingActions.map((action) => ({
          id: action.id,
          pendingAtMs: action.pendingAtMs,
          ...(action.durable ? { durable: true } : {}),
        })),
        actionFingerprints: retainedFingerprints,
      },
      null,
      2,
    ),
    {
      mode: 0o600,
    },
  );
  try {
    unlinkSync(fromPath);
  } catch {
    // Best effort; destination store now contains the merged accepted action ids.
  }
}

interface PendingActionRecord {
  id: string;
  pendingAtMs: number;
  durable?: boolean;
}

interface AcceptedActionStore {
  acceptedActionIds: string[];
  pendingActions: PendingActionRecord[];
  actionFingerprints: Record<string, string>;
}

function parseAcceptedActionStore(parsed: {
  acceptedActionIds?: unknown;
  pendingActionIds?: unknown;
  actionFingerprints?: unknown;
}): AcceptedActionStore {
  const acceptedActionIds = Array.isArray(parsed.acceptedActionIds)
    ? parsed.acceptedActionIds.filter((id): id is string => typeof id === "string")
    : [];
  const pending = parsePendingActionRecords(parsed.pendingActionIds);
  const actionFingerprints =
    parsed.actionFingerprints &&
    typeof parsed.actionFingerprints === "object" &&
    !Array.isArray(parsed.actionFingerprints)
      ? Object.fromEntries(
          Object.entries(parsed.actionFingerprints).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  return {
    acceptedActionIds,
    pendingActions: pending.activeRecords,
    actionFingerprints,
  };
}

function parsePendingActionRecords(value: unknown): {
  activeRecords: PendingActionRecord[];
} {
  if (!Array.isArray(value)) return { activeRecords: [] };
  const now = Date.now();
  const activeRecords: PendingActionRecord[] = [];
  for (const entry of value) {
    const record = (() => {
      if (!entry || typeof entry !== "object") return null;
      const pending = entry as { id?: unknown; pendingAtMs?: unknown; durable?: unknown };
      if (typeof pending.id !== "string" || typeof pending.pendingAtMs !== "number") return null;
      return {
        id: pending.id,
        pendingAtMs: pending.pendingAtMs,
        ...(pending.durable === true ? { durable: true } : {}),
      };
    })();
    if (!record) continue;
    if (record.durable || now - record.pendingAtMs <= PENDING_SESSION_ACTION_TTL_MS) {
      activeRecords.push(record);
    }
  }
  return { activeRecords };
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * Create a claim that only ever appears complete: written aside, then linked to
 * its name. Otherwise a process killed mid-write would leave an unreadable
 * claim that nobody could recover.
 */
function createClaim(path: string, lock: WriterLock): boolean {
  const draft = `${path}.${randomUUID()}.tmp`;
  try {
    if (!createExclusive(draft, lock)) return false;
    linkSync(draft, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    // Some file systems have no hard links; there the claim is written in place.
    return createExclusive(path, lock);
  } finally {
    rmSync(draft, { force: true });
  }
}

/** Create the file with this lock, or return false when it cannot be created. */
function createExclusive(path: string, lock: WriterLock): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch {
    return false;
  }
  try {
    writeFileSync(fd, JSON.stringify(lock, null, 2));
    return true;
  } catch {
    // Do not leave a half-written file behind that nobody owns.
    rmSync(path, { force: true });
    return false;
  } finally {
    closeSync(fd);
  }
}

// EPERM counts as alive: the process exists but belongs to another user, so it
// may still be serving and writing the session.
export function isCoordinatorOwnerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function shouldBlockFailedCoordinatorAction(
  sessionManager: SessionLockScopeSource,
): boolean {
  const lock = readWriterLock(writerLockScopeForSession(sessionManager));
  if (!lock || lock.pid === process.pid) return false;
  return isCoordinatorOwnerAlive(lock.pid);
}

function classifyLock(
  lock: WriterLock,
  staleGraceMs: number,
  pidAlive: (pid: number) => boolean,
): "current" | "ambiguous" | "recoverable" {
  const heartbeat = Date.parse(lock.lastHeartbeat);
  const hasFreshHeartbeat = Number.isFinite(heartbeat) && Date.now() - heartbeat <= staleGraceMs;
  if (!pidAlive(lock.pid)) return "recoverable";
  if (hasFreshHeartbeat) return "current";
  if (lock.pid === process.pid && lock.ownerId === defaultOwnerId(process.pid)) return "current";
  return "ambiguous";
}

function withRecoveryState(lock: WriterLock, status: "current" | "ambiguous"): WriterLock {
  if (status === "current") return { ...lock, recoveryState: "live" };
  return { ...lock, recoveryState: "ambiguous" };
}

function isSameLockOwner(lock: WriterLock, identity: { pid: number; ownerId?: string }): boolean {
  if (lock.pid !== identity.pid) return false;
  if (lock.ownerId) return lock.ownerId === identity.ownerId;
  return !identity.ownerId;
}

function lockIdentity(options: AcquireOptions): {
  pid: number;
  ownerId?: string;
  coordinatorEndpoint?: string;
  coordinatorSecret?: string;
} {
  const pid = options.pid ?? process.pid;
  const ownerId =
    options.ownerId === undefined && pid === process.pid ? defaultOwnerId(pid) : options.ownerId;
  return {
    pid,
    ...(ownerId ? { ownerId } : {}),
    ...(options.coordinatorEndpoint ? { coordinatorEndpoint: options.coordinatorEndpoint } : {}),
    ...(options.coordinatorSecret ? { coordinatorSecret: options.coordinatorSecret } : {}),
  };
}

function defaultOwnerId(pid: number): string {
  return `${pid}:${process.ppid}:${PROCESS_STARTED_AT}`;
}

function lockPath(scopePath: string): string {
  return isFileScope(scopePath) ? `${scopePath}.writer.lock` : join(scopePath, "writer.lock");
}

function acceptedActionStorePath(scopePath: string): string {
  return isFileScope(scopePath)
    ? `${scopePath}.accepted-actions.json`
    : join(scopePath, "accepted-actions.json");
}

function isFileScope(scopePath: string): boolean {
  if (scopePath.endsWith(".jsonl")) return true;
  try {
    return statSync(scopePath).isFile();
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
