import { AsyncLocalStorage } from "node:async_hooks";
import type { PromptResult } from "./prompt-user.js";
import type { ProviderId } from "./providers.js";
import { loadOnboardingState } from "./state.js";

/** What one chat session already knows about external-tool setup questions. */
export interface SessionSetupPrompts {
  /** Providers whose setup the user skipped once in this session. */
  readonly settled: Set<ProviderId>;
  /** Questions still on screen, so parallel tool calls share one answer. */
  readonly open: Map<ProviderId, Promise<PromptResult>>;
}

const activeSession = new AsyncLocalStorage<SessionSetupPrompts>();

export function createSessionSetupPrompts(): SessionSetupPrompts {
  return { settled: new Set(), open: new Map() };
}

// Kept per process, not per agent session: the GUI builds a new agent session
// for every message in a reopened chat.
const promptsBySessionId = new Map<string, SessionSetupPrompts>();

export function sessionSetupPromptsFor(sessionId: string): SessionSetupPrompts {
  let session = promptsBySessionId.get(sessionId);
  if (!session) {
    session = createSessionSetupPrompts();
    promptsBySessionId.set(sessionId, session);
  }
  return session;
}

/** Runs a tool so that setup questions it asks follow this session's answers. */
export function runWithSessionSetupPrompts<T>(session: SessionSetupPrompts, fn: () => T): T {
  return activeSession.run(session, fn);
}

/**
 * Asks a "Continue / Skip once / Always skip" setup question, or returns null
 * when the user already declined it in this session. "Continue" and a question
 * dismissed by Stop leave it open to being asked again. "Always skip" follows
 * the saved setting, so re-enabling the provider takes effect in open chats.
 * Outside a session, such as a tool run directly from the GUI, every call asks.
 */
export async function askSetupOncePerSession(
  provider: ProviderId,
  ask: () => Promise<PromptResult>,
  signal?: AbortSignal,
  session: SessionSetupPrompts | undefined = activeSession.getStore(),
): Promise<PromptResult | null> {
  if (!session) return ask();
  if (
    session.settled.has(provider) ||
    loadOnboardingState().providers[provider]?.status === "never_ask"
  ) {
    return null;
  }
  const alreadyOpen = session.open.get(provider);
  if (alreadyOpen) return alreadyOpen;

  const question = ask();
  session.open.set(provider, question);
  try {
    const result = await question;
    const skippedOnce = !/^(Continue|Always)/.test(result.answer ?? "");
    if (skippedOnce && !signal?.aborted) session.settled.add(provider);
    return result;
  } finally {
    session.open.delete(provider);
  }
}
