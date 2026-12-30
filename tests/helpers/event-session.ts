import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/** The part of a Pi session a trace collector subscribes to; `emit` plays an event into it. */
export function createMockSession() {
  let listener: ((event: AgentSessionEvent) => void) | null = null;
  return {
    subscribe(cb: (event: AgentSessionEvent) => void) {
      listener = cb;
      return () => {
        listener = null;
      };
    },
    emit(event: AgentSessionEvent) {
      listener?.(event);
    },
  };
}
