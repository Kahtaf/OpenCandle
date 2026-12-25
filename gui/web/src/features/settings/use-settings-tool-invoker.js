import { useCallback } from "react";
import { buildToolInvokeHttpFallbackBody } from "../../hooks/useGuiConnection.jsx";
import { useRuntimeTransport } from "../../runtime/runtime-transport-context.js";

// Settings sections are rendered outside the chat shell, so they invoke tools
// straight through the runtime transport instead of the chat connection. The
// request shape stays the one the shared GUI tool route already accepts, and
// settings runs never enter a transcript.
export function useSettingsToolInvoker() {
  const transport = useRuntimeTransport();

  return useCallback(
    async (toolName, args = {}) => {
      const bootstrap = await transport.bootstrap();
      const sessionId = String(bootstrap?.sessionId ?? bootstrap?.snapshot?.sessionId ?? "").trim();
      if (!sessionId) throw new Error("OpenCandle could not open a session for this change.");
      // Match the chat shell's non-chat action guard: a session the TUI owns,
      // or one coordination reports as not writable, must not be mutated from
      // a settings section either.
      const coordination = bootstrap?.coordination;
      if (coordination?.ownerKind === "tui" || coordination?.writable === false) {
        throw new Error("OpenCandle is reconnecting to this session.");
      }
      return transport.invokeTool(
        buildToolInvokeHttpFallbackBody(toolName, args, sessionId, { recordTranscript: false }),
      );
    },
    [transport],
  );
}
