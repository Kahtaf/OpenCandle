import { afterEach, beforeEach } from "vitest";
import { type GuiJourneyHarness, startGuiJourneyHarness } from "./journey-harness.js";
import { createHoldGate, createJourneyModelScript, type HoldGate } from "./journey-model.js";

/**
 * Full-stack deterministic GUI journeys.
 *
 * A real Playwright browser drives the real `gui/server/server.ts` child
 * process, which runs the real OpenCandle session loop against a local HTTP
 * model fixture and local external-data fixtures. Nothing in the GUI server,
 * coordinator, providers, or storage is faked; the only fixture is external
 * HTTP (model provider, Yahoo, Ticker Line, Google Fonts).
 *
 * The scripted model replies are fixture synthesis at the transport boundary:
 * they are not evidence of model intelligence. The assertions instead check
 * transport and persistence: the real tool result reaching the model, the
 * answer and tool event reaching the persisted Pi session, and session
 * isolation across reloads.
 *
 * Isolation: every case starts its own harness (temp HOME/agent/session dir,
 * model fixture, aux HTTP fixture, GUI child, and browser) in `beforeEach` and
 * tears it down in `afterEach`. Each case creates the sessions it needs, so no
 * case depends on another's state and every case runs independently (`-t`) and
 * under a shuffled seed.
 *
 * Cancellation semantics under test: only the explicit **Stop** control cancels
 * a run (it sends an authenticated cancel POST and the server must tear down
 * the in-flight provider request). Passive navigation/disconnect, such as a
 * reload or leaving the page, intentionally does NOT cancel; the run continues
 * to completion.
 *
 * Front-door command (builds the GUI web bundle, then runs this project):
 *   npm run test:gui:journey
 *
 * The cases live in several `gui-session-journey*.test.ts` files so Vitest can
 * run them in parallel; the per-case isolation above is what makes that safe.
 */
export interface SessionJourney {
  harness: GuiJourneyHarness;
  /** Holds are per-case; a fresh set is created before each case. */
  routerHold: HoldGate;
  answerHold: HoldGate;
  toolHold: HoldGate;
  compareHold: HoldGate;
  compareHoldActive: boolean;
  /** The fixture quotes are always served unless a held-tool case arms the hold. */
  quoteHoldActive: boolean;
}

/** Registers the per-case setup and teardown; read the fields inside a case. */
export function useSessionJourney(options: { extraModelIds?: string[] } = {}): SessionJourney {
  const journey = {} as SessionJourney;

  beforeEach(async () => {
    journey.routerHold = createHoldGate();
    journey.answerHold = createHoldGate();
    journey.toolHold = createHoldGate();
    journey.compareHold = createHoldGate();
    journey.quoteHoldActive = false;
    journey.compareHoldActive = false;

    journey.harness = await startGuiJourneyHarness({
      modelScript: createJourneyModelScript({
        routerHold: journey.routerHold,
        answerHold: journey.answerHold,
        compareHold: journey.compareHold,
        compareHoldActive: () => journey.compareHoldActive,
      }),
      fixture: {
        holdQuote: {
          symbol: "NVDA",
          isActive: () => journey.quoteHoldActive,
          gate: journey.toolHold,
        },
      },
      extraModelIds: options.extraModelIds,
    });
  });

  afterEach(async () => {
    // Release any gate a cancelled or failed case left held before teardown.
    journey.routerHold?.release();
    journey.answerHold?.release();
    journey.toolHold?.release();
    journey.compareHold?.release();
    await journey.harness?.stop();
  });

  return journey;
}
