import { createElement } from "react";
import { vi } from "vitest";
import { TooltipProvider } from "../../gui/web/src/components/ui/tooltip.jsx";
import { ChatPanel } from "../../gui/web/src/features/chat/ChatPanel.jsx";
import { ToolDrawerProvider } from "../../gui/web/src/features/chat/tool-drawer-context.jsx";
import { render } from "./dom.js";

/** Renders the chat page for an idle writer with a ready model. */
export function renderChatPanel(props: Record<string, unknown> = {}) {
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(
        ToolDrawerProvider,
        null,
        createElement(ChatPanel, {
          events: [],
          liveEvents: [],
          askUserPrompts: [],
          modelSetup: { requirement: "ready", providers: [], availableModels: [] },
          role: "writer",
          runState: "ready",
          catalog: { tools: [], workflows: [], providers: [] },
          send: vi.fn(),
          startChatRun: vi.fn(),
          setToast: vi.fn(),
          onOpenCommandPalette: vi.fn(),
          sessionId: "s1",
          ...props,
        }),
      ),
    ),
  );
}
