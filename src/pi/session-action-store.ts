import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asRecord, isPlainObject } from "../infra/untyped-values.js";

/** The on-disk record of chat actions a session accepted or is still running. */
export interface SessionActionStore {
  acceptedActionIds: string[];
  pendingActions: PendingActionRecord[];
  actionFingerprints: Record<string, string>;
}

export interface PendingActionRecord {
  id: string;
  pendingAtMs: number;
  durable?: boolean;
}

const MAX_ACTIONS = 500;
const PENDING_ACTION_TTL_MS = 2 * 60 * 1000;

export function isFileScope(scopePath: string): boolean {
  if (scopePath.endsWith(".jsonl")) return true;
  try {
    return statSync(scopePath).isFile();
  } catch {
    return false;
  }
}

export function sessionActionStorePath(scopePath: string): string {
  return isFileScope(scopePath)
    ? `${scopePath}.accepted-actions.json`
    : join(scopePath, "accepted-actions.json");
}

/** Undefined when the file does not exist; any other read or parse failure throws. */
export function readSessionActionStore(storePath: string): SessionActionStore | undefined {
  try {
    return parseSessionActionStore(readFileSync(storePath, "utf8"));
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

export function writeSessionActionStore(storePath: string, store: SessionActionStore): void {
  mkdirSync(dirname(storePath), { recursive: true });
  const onDisk = {
    acceptedActionIds: store.acceptedActionIds,
    pendingActionIds: store.pendingActions,
    actionFingerprints: retainedFingerprints(store),
  };
  writeFileSync(storePath, JSON.stringify(onDisk, null, 2), { mode: 0o600 });
}

export function parseSessionActionStore(content: string): SessionActionStore {
  const parsed = asRecord(JSON.parse(content));
  const store: SessionActionStore = {
    acceptedActionIds: Array.isArray(parsed.acceptedActionIds)
      ? parsed.acceptedActionIds
          .filter((id): id is string => typeof id === "string")
          .slice(-MAX_ACTIONS)
      : [],
    pendingActions: parsePendingActions(parsed.pendingActionIds).slice(-MAX_ACTIONS),
    actionFingerprints: Object.fromEntries(
      Object.entries(asRecord(parsed.actionFingerprints)).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  };
  return { ...store, actionFingerprints: retainedFingerprints(store) };
}

/** Combine two stores of one session; `target` ids come first and win over pending ones. */
export function mergeSessionActionStores(
  target: SessionActionStore,
  source: SessionActionStore,
): SessionActionStore {
  const acceptedActionIds = [
    ...new Set([...target.acceptedActionIds, ...source.acceptedActionIds]),
  ].slice(-MAX_ACTIONS);
  const pending = new Map<string, PendingActionRecord>();
  for (const action of [...target.pendingActions, ...source.pendingActions]) {
    if (!acceptedActionIds.includes(action.id)) pending.set(action.id, action);
  }
  const actionFingerprints = { ...source.actionFingerprints };
  for (const [id, fingerprint] of Object.entries(target.actionFingerprints)) {
    const existing = Object.hasOwn(actionFingerprints, id) ? actionFingerprints[id] : undefined;
    if (existing && existing !== fingerprint) {
      throw new Error(`Conflicting action fingerprint while migrating ${id}`);
    }
    actionFingerprints[id] = fingerprint;
  }
  return {
    acceptedActionIds,
    pendingActions: [...pending.values()].slice(-MAX_ACTIONS),
    actionFingerprints,
  };
}

export function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/** Fingerprints of the ids the store still lists. */
function retainedFingerprints(store: SessionActionStore): Record<string, string> {
  const ids = new Set([...store.acceptedActionIds, ...store.pendingActions.map(({ id }) => id)]);
  return Object.fromEntries(Object.entries(store.actionFingerprints).filter(([id]) => ids.has(id)));
}

/** Pending actions that are durable or recent enough to still be running. */
function parsePendingActions(value: unknown): PendingActionRecord[] {
  if (!Array.isArray(value)) return [];
  const now = Date.now();
  return value.flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const { id, pendingAtMs, durable } = entry;
    if (typeof id !== "string" || typeof pendingAtMs !== "number") return [];
    if (durable !== true && now - pendingAtMs > PENDING_ACTION_TTL_MS) return [];
    return [{ id, pendingAtMs, ...(durable === true ? { durable: true } : {}) }];
  });
}
