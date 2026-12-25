import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** Index of the latest user message on the branch, or -1 when there is none. */
export function latestUserMessageIndex(entries: readonly SessionEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") return i;
  }
  return -1;
}
