import type { Locator, Page, Response as PlaywrightResponse } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type GuiJourneyHarness,
  startGuiJourneyHarness,
} from "../support/gui-journey/journey-harness.js";
import {
  ASK_USER_PROMPT,
  ASK_USER_STOP_PROMPT,
  CANCEL_PROMPT,
  COMPARE_HOLD_PROMPT,
  COMPARE_VERDICT_TEXT,
  createHoldGate,
  createJourneyModelScript,
  MODEL_FAILURE_PROMPT,
  OVERFLOW_ANSWER,
  OVERFLOW_PROMPT,
  OVERFLOW_SETUP_PROMPT,
  PREFERENCE_PROMPT,
  QUOTE_PROMPT,
  SECOND_PROMPT,
  SETUP_STOP_PROMPT,
  STREAM_HOLD_PROMPT,
  TOOL_HOLD_PROMPT,
} from "../support/gui-journey/journey-model.js";
import {
  GUI_JOURNEY_MODEL_ID,
  GUI_JOURNEY_SECOND_MODEL_ID,
} from "../support/gui-journey/pi-config.js";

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
 */

let harness: GuiJourneyHarness;
// A distinct prompt that must never run: it is POSTed while a held run owns the
// session, so admission must reject it rather than queue it.
const DISTINCT_CHAT_PROMPT = "A distinct second chat that must never run.";
// Holds are per-case; a fresh set is created in `beforeEach`.
let routerHold = createHoldGate();
let answerHold = createHoldGate();
let toolHold = createHoldGate();
let compareHold = createHoldGate();
const compareHoldActive = { value: false };
// The fixture quotes are always served unless the held-tool case arms the hold.
const quoteHoldActive = { value: false };

describe("GUI session journey", () => {
  beforeEach(async () => {
    routerHold = createHoldGate();
    answerHold = createHoldGate();
    toolHold = createHoldGate();
    compareHold = createHoldGate();
    quoteHoldActive.value = false;
    compareHoldActive.value = false;

    harness = await startGuiJourneyHarness({
      modelScript: createJourneyModelScript({
        routerHold,
        answerHold,
        compareHold,
        compareHoldActive: () => compareHoldActive.value,
      }),
      fixture: {
        holdQuote: {
          symbol: "NVDA",
          isActive: () => quoteHoldActive.value,
          gate: toolHold,
        },
      },
    });
  });

  afterEach(async () => {
    // Release any gate a cancelled or failed case left held before teardown.
    routerHold.release();
    answerHold.release();
    toolHold.release();
    compareHold.release();
    await harness?.stop();
  });

  it("delivers a real tool result to the model and persists the answer across reload", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, QUOTE_PROMPT);
    await waitForRunIdle(page);
    // Inspect the settled result through the same explicit action used after
    // reload, rather than racing the live drawer's automatic opening/updates.
    await page.keyboard.press("Escape");
    const completedSteps = page.locator("button").filter({ hasText: "1 of 1 step" }).first();
    await expectVisible(completedSteps, 30_000);
    await completedSteps.click();
    await expectVisible(page.getByText("Stock quote").first(), 30_000);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    // Card-only tool-result values (absent from the scripted answer text).
    await expectVisible(page.getByText("Prev close").first(), 30_000);
    await expectVisible(page.getByText("$187.00").first(), 30_000);
    await expectVisible(
      page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
    );
    await waitForRunIdle(page);

    // The real tool result reached the model as a tool message.
    expect(
      harness.modelServer.requests.some((request) =>
        request.messages.some(
          (message) => message.role === "tool" && JSON.stringify(message).includes("189.42"),
        ),
      ),
    ).toBe(true);

    const sessionId = sessionIdFromUrl(page);
    expect(sessionId).toBeTruthy();
    const entries = harness.readSessionEntries(sessionId);
    expect(entries.length).toBeGreaterThan(0);

    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    // Restored tool timelines start collapsed; expand the real persisted tool
    // run and assert card-only evidence (not in the scripted answer text) so
    // the check proves the tool event was rehydrated, not just the message.
    const restoredSteps = page.locator("button").filter({ hasText: "1 of 1 step" }).first();
    await expectVisible(restoredSteps, 30_000);
    await restoredSteps.click();
    await expectVisible(page.getByText("Stock quote").first(), 30_000);
    await expectVisible(page.getByText("Prev close").first(), 30_000);
    await expectVisible(page.getByText("$187.00").first(), 30_000);
    await expect(page.locator('[data-scroll-anchor="true"]').count()).resolves.toBe(1);
    expect(userMessageCount(harness, sessionId)).toBe(1);

    const transcript = JSON.stringify(entries);
    expect(transcript).toContain("get_stock_quote");
    expect(transcript).toContain("189.42");
    expect(transcript).toContain("2026-07-15T20:00:00.000Z");
    expect(transcript).not.toContain("test-gui-journey-key");
    expect(harness.unexpectedServerRequests()).toEqual([]);
    expect(harness.browserGuard.unexpected).toEqual([]);
  }, 90_000);

  it("keeps two sessions isolated when switching back and forth", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // This case seeds BOTH sessions itself; it depends on no other case.
    await startNewSession(page);
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    await waitForRunIdle(page);
    const aaplSessionId = sessionIdFromUrl(page);

    // Reload so the sidebar lists freshly generated session titles.
    await page.reload({ waitUntil: "networkidle" });
    await startNewSession(page);
    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(page.getByText("$512.34").first(), 30_000);
    await waitForRunIdle(page);
    const msftSessionId = sessionIdFromUrl(page);
    await page.reload({ waitUntil: "networkidle" });

    await openSession(page, "AAPL quote journey");
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    await expect(page.getByText("$512.34").count()).resolves.toBe(0);

    await expectVisible(
      page.getByRole("button", { name: "MSFT quote journey", exact: true }),
      15_000,
    );
    await openSession(page, "MSFT quote journey");
    await expectVisible(page.getByText("$512.34").first(), 30_000);
    await expect(page.getByText("$189.42").count()).resolves.toBe(0);

    // Each session persists exactly its own single user turn.
    expect(userMessageCount(harness, msftSessionId)).toBe(1);
    expect(userMessageCount(harness, aaplSessionId)).toBe(1);
  }, 90_000);

  it("persists a watchlist item and a learned preference across reopen", async () => {
    const page = harness.page;
    await page.goto(`${harness.baseUrl}/watchlists`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Add ticker" }).first().click();
    await page.getByRole("combobox", { name: "Search ticker or company" }).fill("AAPL");
    const option = page.getByRole("option", { name: /AAPL/ }).first();
    await expectVisible(option, 20_000);
    await option.click();
    await expectVisible(page.getByText("Selected AAPL").first(), 20_000);
    await page.getByRole("button", { name: "Close panel" }).click();

    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, PREFERENCE_PROMPT);
    await waitForRunIdle(page);
    const preferences = await readPreferences(page);
    expect(JSON.stringify(preferences)).toContain("risk_profile");
    expect(JSON.stringify(preferences)).toContain("aggressive");

    // Reopen both surfaces: the watchlist row and the learned preference persist.
    await page.goto(`${harness.baseUrl}/watchlists`, { waitUntil: "networkidle" });
    await expectVisible(page.getByText("AAPL").first(), 20_000);
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByText("AAPL").first(), 20_000);
    const reopenedPreferences = await readPreferences(page);
    expect(JSON.stringify(reopenedPreferences)).toContain("aggressive");
    expect(harness.unexpectedServerRequests()).toEqual([]);
  }, 90_000);

  it.each([1280, 390])(
    "continues an ask_user clarification in the real composer at width %i",
    async (width) => {
      const page = harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
      await submitPrompt(page, ASK_USER_PROMPT);
      await expectVisible(page.getByText("Which horizon should the plan target?").first(), 30_000);
      await page.getByRole("button", { name: "1 year" }).click();
      await expectVisible(page.getByText(/Plan for a 1 year horizon/).first(), 30_000);
      await waitForRunIdle(page);

      // The ask_user answer reached the model as a tool result.
      expect(
        harness.modelServer.requests.some((request) =>
          request.messages.some(
            (message) =>
              message.role === "tool" && JSON.stringify(message).includes("User answered"),
          ),
        ),
      ).toBe(true);
    },
    90_000,
  );

  it("answers an ask_user question in a reopened session that is not the server's current one", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Session A answers a quote, then New chat makes B the server's current
    // session. Reopening A from the sidebar leaves the server on B, so the
    // ask_user run below targets a non-current session owned by this process.
    await startNewSession(page);
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    await waitForRunIdle(page);
    const reopenedSessionId = sessionIdFromUrl(page);
    await page.reload({ waitUntil: "networkidle" });
    await startNewSession(page);
    expect(sessionIdFromUrl(page)).not.toBe(reopenedSessionId);
    await openSession(page, "AAPL quote journey");
    expect(sessionIdFromUrl(page)).toBe(reopenedSessionId);

    await submitPrompt(page, ASK_USER_PROMPT);
    await expectVisible(page.getByText("Which horizon should the plan target?").first(), 30_000);
    await page.getByRole("button", { name: "1 year" }).click();
    await expectVisible(page.getByText(/Plan for a 1 year horizon/).first(), 30_000);
    await waitForRunIdle(page);

    // The answer reached the model as the ask_user tool result.
    expect(
      harness.modelServer.requests.some((request) =>
        request.messages.some(
          (message) => message.role === "tool" && JSON.stringify(message).includes("User answered"),
        ),
      ),
    ).toBe(true);
    expect(sessionIdFromUrl(page)).toBe(reopenedSessionId);
  }, 120_000);

  it("explicit Stop while an ask_user question is open ends the run and frees the session", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const runActionId = await submitPromptAndCaptureRunActionId(page, ASK_USER_PROMPT);
    expect(runActionId).toMatch(/^chat-/);
    const stoppedSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByText("Which horizon should the plan target?").first(), 30_000);
    await expectVisible(page.getByRole("button", { name: "1 year" }), 15_000);

    await stopAndAwaitCancelAccepted(page, {
      sessionId: stoppedSessionId,
      targetActionId: runActionId,
    });

    // The server must actually retire the run, not just acknowledge the Stop:
    // the tool waiting on the open question settles as cancelled.
    expect(
      await waitForRunCancelReason(page, stoppedSessionId, runActionId, "no_active_run", 10_000),
    ).toBe(true);
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);

    // The stale question is no longer answerable.
    await page
      .getByRole("button", { name: "1 year" })
      .waitFor({ state: "detached", timeout: 10_000 });

    // The model never received an answer for the stopped question.
    expect(
      harness.modelServer.requests.some((request) =>
        request.messages.some(
          (message) => message.role === "tool" && JSON.stringify(message).includes("User answered"),
        ),
      ),
    ).toBe(false);

    // The same session accepts the next send (no 409 "still working").
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(
      page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    expect(sessionIdFromUrl(page)).toBe(stoppedSessionId);
  }, 120_000);

  it("Stop during a tool call persists cancellation and renders Stopped, live and after reload", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const runActionId = await submitPromptAndCaptureRunActionId(page, ASK_USER_STOP_PROMPT);
    const stoppedSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByText("Which horizon should the plan target?").first(), 30_000);

    await stopAndAwaitCancelAccepted(page, {
      sessionId: stoppedSessionId,
      targetActionId: runActionId,
    });
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
    // Pi 1.5.2 normalizes the aborted follow-up request to its canonical
    // cancellation reason rather than an abort-shaped provider error.
    const snapshot = await waitForSessionEntries(page, stoppedSessionId, (entries) =>
      assistantMessages(entries).some((message) => message.stopReason === "aborted"),
    );
    expect(
      assistantMessages(snapshot.entries).some((message) => message.stopReason === "aborted"),
    ).toBe(true);

    await expectStoppedTurn(page);
    await page.reload({ waitUntil: "networkidle" });
    await expectStoppedTurn(page);
  }, 120_000);

  it.each([1280, 390])(
    "reload keeps an active run stoppable at width %i",
    async (width) => {
      const page = harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        30_000,
      );
      await waitForRunIdle(page);
      const actionId = await submitPromptAndCaptureRunActionId(page, STREAM_HOLD_PROMPT);
      await page.waitForURL(/\/sessions\/[^/]+$/);
      const sessionId = sessionIdFromUrl(page);
      await waitForCondition(() => answerHold.waitCount > 0, 15_000);
      const held = heldModelSettlement(harness, "Stream the NVDA answer", "native_answer");
      expect(held).toBeDefined();

      await page.reload({ waitUntil: "networkidle" });
      await expectVisible(page.getByRole("button", { name: "Stop response" }), 10_000);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        10_000,
      );
      await expectVisible(page.getByText(STREAM_HOLD_PROMPT, { exact: true }), 10_000);
      expect(sessionIdFromUrl(page)).toBe(sessionId);
      await stopAndAwaitCancelAccepted(page, { sessionId, targetActionId: actionId });
      await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
      answerHold.release();
      expect(await settlesWithin(held!.aborted, 10_000)).toBe(true);
      await waitForSessionEntries(
        page,
        sessionId,
        (entries) => findRunCancelledMarker(entries, STREAM_HOLD_PROMPT) !== undefined,
      );
      expect(userMessageCount(harness, sessionId)).toBe(2);
      expect(hasCompletedNvdaAnswer(harness.readSessionEntries(sessionId))).toBe(false);
    },
    120_000,
  );

  it("shows a failed run's model failure card without a reload when the event channel never boots", async () => {
    const page = harness.page;
    // The socket opens but never sends its boot frame, as on a slow server, so
    // the page falls back to HTTP and no snapshot is pushed after the run.
    await page.routeWebSocket(/\/ws$/, () => {});
    const httpBootstrap = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/bootstrap",
    );
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await httpBootstrap;
    await submitPrompt(page, MODEL_FAILURE_PROMPT);
    await waitForCondition(() => {
      const sessionId = sessionIdFromUrl(page);
      return (
        sessionId !== "" &&
        assistantMessages(harness.readSessionEntries(sessionId)).some(
          (message) => message.stopReason === "error",
        )
      );
    }, 30_000);

    await expectVisible(page.getByText("Model connection failed").first(), 30_000);
    await expectVisible(page.getByRole("button", { name: "Retry" }).first());
    await expectVisible(page.getByText(MODEL_FAILURE_PROMPT, { exact: true }));
    await waitForRunIdle(page);
  }, 90_000);

  it("re-enables the chat after an offline connection returns", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(
      page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    await page.context().setOffline(true);
    await page
      .getByRole("textbox", { name: "Message OpenCandle" })
      .and(page.locator(":disabled"))
      .waitFor();
    await page.context().setOffline(false);
    await page
      .getByRole("textbox", { name: "Message OpenCandle" })
      .and(page.locator(":enabled"))
      .waitFor({ timeout: 10_000 });
    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(
      page.getByText("MSFT is trading at $512.34 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
  }, 90_000);

  it("refreshes a restored background run that finishes while disconnected", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await waitForCondition(() => answerHold.waitCount > 0, 15_000);
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionB = sessionIdFromUrl(page);
    expect(sessionB).not.toBe(sessionA);
    await waitForCondition(() => answerHold.waitCount > 1, 15_000);
    await page.addInitScript(() => {
      const sockets: WebSocket[] = [];
      Object.assign(window, { auditSockets: sockets });
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(Target, args) {
          const socket = new Target(args[0], args[1]);
          sockets.push(socket);
          return socket;
        },
      });
    });
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 10_000);
    await page.context().setOffline(true);
    await page.evaluate(() => {
      for (const socket of (window as unknown as { auditSockets: WebSocket[] }).auditSockets)
        socket.close();
    });
    answerHold.release();
    await waitForCondition(
      () => hasCompletedNvdaAnswer(harness.readSessionEntries(sessionB)),
      15_000,
    );
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            `${harness.baseUrl}/api/sessions/${sessionB}/bootstrap`,
            {
              headers: { Origin: harness.baseUrl },
            },
          );
          expect(response.ok()).toBe(true);
          return (await response.json()).snapshot.activeRun;
        },
        { timeout: 15_000 },
      )
      .toBeNull();
    await page.context().setOffline(false);
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
    await expectVisible(
      page.getByText("NVDA is trading at $185.25 as of 2026-07-15T20:00:00.000Z.").first(),
      15_000,
    );
    expect(sessionIdFromUrl(page)).toBe(sessionB);
  }, 120_000);

  it("discards a superseded reconnect read after a background run finishes", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    await waitForCondition(() => answerHold.waitCount > 0, 15_000);
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionId = sessionIdFromUrl(page);
    await waitForCondition(() => answerHold.waitCount > 1, 15_000);
    let ownershipReleased = false;
    page.on("websocket", (socket) => {
      socket.on("framereceived", ({ payload }) => {
        const message = JSON.parse(String(payload)) as {
          type?: string;
          sessionId?: string;
          activeRun?: unknown;
        };
        if (
          message.type === "session.snapshot" &&
          message.sessionId === sessionId &&
          message.activeRun === null
        )
          ownershipReleased = true;
      });
    });
    await page.addInitScript(() => {
      const sockets: WebSocket[] = [];
      Object.assign(window, { auditSockets: sockets });
      window.WebSocket = new Proxy(window.WebSocket, {
        construct(Target, args) {
          const socket = new Target(args[0], args[1]);
          sockets.push(socket);
          return socket;
        },
      });
    });
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 10_000);
    await page.context().setOffline(true);
    await page.evaluate(() => {
      for (const socket of (window as unknown as { auditSockets: WebSocket[] }).auditSockets)
        socket.close();
    });
    let releaseRead!: () => void;
    let readStarted = false;
    let staleBody = "";
    const heldRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const url = `${harness.baseUrl}/api/sessions/${sessionId}/bootstrap`;
    await page.route(url, async (route) => {
      const response = await route.fetch();
      staleBody = await response.text();
      readStarted = true;
      await heldRead;
      await route.fulfill({ response, body: staleBody });
    });
    await page.context().setOffline(false);
    await waitForCondition(() => readStarted, 15_000);
    expect(JSON.parse(staleBody).snapshot.activeRun).not.toBeNull();
    answerHold.release();
    await waitForCondition(() => ownershipReleased, 15_000);
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
    const responseDelivered = page.waitForResponse(url);
    releaseRead();
    await (await responseDelivered).finished();
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
    expect(await page.getByRole("button", { name: "Stop response" }).count()).toBe(0);
    await expectVisible(
      page.getByText("NVDA is trading at $185.25 as of 2026-07-15T20:00:00.000Z.").first(),
      15_000,
    );
    expect(sessionIdFromUrl(page)).toBe(sessionId);
  }, 120_000);

  it.each([1280, 390])(
    "discards a superseded ordinary session load at width %i",
    async (width) => {
      const page = harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await startNewSession(page);
      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(page.getByText("$189.42").first(), 30_000);
      await waitForRunIdle(page);
      const sessionId = sessionIdFromUrl(page);
      await page.reload({ waitUntil: "networkidle" });
      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await startNewSession(page);
      await submitPrompt(page, SECOND_PROMPT);
      await expectVisible(page.getByText("$512.34").first(), 30_000);
      await waitForRunIdle(page);
      await page.reload({ waitUntil: "networkidle" });
      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await openSession(page, "AAPL quote journey");
      await submitPrompt(page, STREAM_HOLD_PROMPT);
      await waitForCondition(() => answerHold.waitCount > 0, 15_000);
      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await openSession(page, "MSFT quote journey");
      // B remains the server's current chat while A runs in the background.
      // After reload, reopening A requires an ordinary session read.
      await page.reload({ waitUntil: "networkidle" });
      let releaseRead!: () => void;
      let readStarted = false;
      let staleBody = "";
      const heldRead = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const url = `${harness.baseUrl}/api/sessions/${sessionId}/bootstrap`;
      await page.route(url, async (route) => {
        const response = await route.fetch();
        staleBody = await response.text();
        readStarted = true;
        await heldRead;
        await route.fulfill({ response, body: staleBody });
      });
      try {
        if (width === 390)
          await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
        await page.getByRole("button", { name: "AAPL quote journey", exact: true }).click();
        await waitForCondition(() => readStarted, 15_000);
        expect(JSON.parse(staleBody).snapshot.activeRun).not.toBeNull();
        answerHold.release();
        await expectVisible(
          page.getByText("NVDA is trading at $185.25 as of 2026-07-15T20:00:00.000Z.").first(),
          15_000,
        );
        await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
        const responseDelivered = page.waitForResponse(url);
        releaseRead();
        await (await responseDelivered).finished();
        await page.evaluate(async () => {
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        });
        await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
        expect(await page.getByRole("button", { name: "Stop response" }).count()).toBe(0);
        expect(sessionIdFromUrl(page)).toBe(sessionId);
      } finally {
        releaseRead();
      }
    },
    120_000,
  );

  it("passive reload does not cancel; the held run completes normally", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Establish an active run that has already produced the real tool result and
    // is mid native answer stream, then passively disconnect. This is the
    // preserved behavior: only explicit Stop cancels.
    await startNewSession(page);
    // Capture the hold baseline before submitting: the request can reach the
    // gate during the submit round-trip, so a post-submit baseline would wait
    // for a second request that never arrives.
    const waitCountBefore = answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const runSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(harness, "Stream the NVDA answer", "native_answer");
    expect(heldSettlement).toBeDefined();

    // Passive disconnect: full page navigation away without pressing Stop.
    // This is intentionally NOT a cancel; the server-side run must keep going.
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    answerHold.release();
    // The held upstream request completes normally and the run finishes,
    // persisting the completed answer. This guards a regression that was fixed
    // when GUI cancellation became durable: a passive disconnect used to abort
    // the run at the application layer, persisting the native assistant message
    // with stopReason "aborted" and only the first streamed half. The provider
    // HTTP itself completes; only explicit Stop is supposed to cancel.
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    const completed = await waitFor(
      () => hasCompletedNvdaAnswer(harness.readSessionEntries(runSessionId)),
      15_000,
    );
    expect(completed).toBe(true);
    expect(hasCompletedNvdaAnswer(harness.readSessionEntries(runSessionId))).toBe(true);
  }, 120_000);

  it("New chat during a held run starts a second session that completes while the first keeps streaming", async () => {
    const page = harness.page;
    const snapshotRuns = watchSessionSnapshotRuns(page);
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Session A: a run held mid native answer stream.
    await startNewSession(page);
    const waitCountBefore = answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(harness, "Stream the NVDA answer", "native_answer");
    expect(heldSettlement).toBeDefined();

    // New chat while A is still running lands on a new, idle session.
    await startNewSession(page);
    const sessionB = sessionIdFromUrl(page);
    expect(sessionB).not.toBe(sessionA);
    await expect(page.getByRole("button", { name: "Stop response" }).count()).resolves.toBe(0);

    // B's run is admitted and completes while A is still held.
    await recordComposerLabels(page);
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(
      page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    expect(sessionIdFromUrl(page)).toBe(sessionB);
    expect(hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA))).toBe(false);
    // The server releases B's run only after its stream ended. Until that
    // release reaches the page, a snapshot still naming the finished run must
    // not bring Stop back (#393).
    await waitForCondition(() => {
      const runs = snapshotRuns.get(sessionB) ?? [];
      return runs.some((run) => run !== null) && runs.at(-1) === null;
    }, 15_000);
    expect(await composerLabels(page)).toEqual(["Send message", "Stop response", "Send message"]);

    // A's stream was not disrupted: releasing the hold completes it normally.
    answerHold.release();
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    expect(
      await waitFor(() => hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA)), 15_000),
    ).toBe(true);
    expect(userMessageCount(harness, sessionA)).toBe(1);
    expect(userMessageCount(harness, sessionB)).toBe(1);
    expect(JSON.stringify(harness.readSessionEntries(sessionB))).not.toContain("NVDA answer");
    expect(harness.unexpectedServerRequests()).toEqual([]);
  }, 120_000);

  it("home during a held run is a new chat whose send starts its own session", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const waitCountBefore = answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(harness, "Stream the NVDA answer", "native_answer");

    // Going home while A runs shows a new-chat draft, not A's running transcript.
    await page.getByRole("button", { name: "Go to new chat" }).click();
    await waitForCondition(() => new URL(page.url()).pathname === "/", 10_000);
    await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);
    await expect(page.getByRole("button", { name: "Stop response" }).count()).resolves.toBe(0);

    await submitPrompt(page, QUOTE_PROMPT);
    await waitForCondition(() => {
      const current = sessionIdFromUrl(page);
      return current !== "" && current !== sessionA;
    }, 15_000);
    const sessionB = sessionIdFromUrl(page);
    await expectVisible(
      page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    expect(hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA))).toBe(false);

    answerHold.release();
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    expect(
      await waitFor(() => hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA)), 15_000),
    ).toBe(true);
    expect(userMessageCount(harness, sessionA)).toBe(1);
    expect(userMessageCount(harness, sessionB)).toBe(1);
    expect(harness.unexpectedServerRequests()).toEqual([]);
  }, 120_000);

  it.each([1280, 390])(
    "a reloaded home during a held run starts its new chat beside the running session at width %i",
    async (width) => {
      const page = harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await startNewSession(page);
      const waitCountBefore = answerHold.waitCount;
      await submitPrompt(page, STREAM_HOLD_PROMPT);
      const sessionA = sessionIdFromUrl(page);
      await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
      await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);
      const heldSettlement = heldModelSettlement(
        harness,
        "Stream the NVDA answer",
        "native_answer",
      );

      // A fresh page load knows nothing about A's run in this browser; the
      // server still owns it as its current session. Home must still open a new
      // chat rather than binding to A.
      await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
      await waitForCondition(() => {
        const current = sessionIdFromUrl(page);
        return current !== "" && current !== sessionA;
      }, 15_000);
      const sessionB = sessionIdFromUrl(page);
      await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);

      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        30_000,
      );
      await waitForRunIdle(page);
      expect(sessionIdFromUrl(page)).toBe(sessionB);
      expect(hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA))).toBe(false);

      answerHold.release();
      expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
      expect(
        await waitFor(() => hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA)), 15_000),
      ).toBe(true);
      expect(userMessageCount(harness, sessionA)).toBe(1);
      expect(userMessageCount(harness, sessionB)).toBe(1);
      expect(harness.unexpectedServerRequests()).toEqual([]);
    },
    120_000,
  );

  it("explicit Stop cancels the run while the router is held", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // A saved session proves the owning server stays usable after the cancel.
    await startNewSession(page);
    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(page.getByText("$512.34").first(), 30_000);
    await waitForRunIdle(page);

    const nvdaRequestsBefore = nvdaQuoteRequests(harness);

    // Start a run whose router response is held so the run is genuinely active.
    await startNewSession(page);
    // Baseline before submit: the held router request can start during submit.
    const waitCountBefore = routerHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, CANCEL_PROMPT);
    expect(runActionId).toMatch(/^chat-/);
    const cancelledSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => routerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(harness, "Hold the NVDA router", "router");
    expect(heldSettlement).toBeDefined();

    // A distinct second chat prompt while this run is active is rejected with
    // 409 session_busy by the real server. It must not be queued to execute
    // after the first run settles.
    const secondChat = await postChatRun(page, cancelledSessionId, {
      actionId: `chat-queued-${Date.now()}`,
      prompt: DISTINCT_CHAT_PROMPT,
    });
    expect(secondChat.status).toBe(409);
    expect(secondChat.json).toMatchObject({ code: "session_busy" });
    expect(String(secondChat.json.error)).toContain("still working");

    try {
      // A stale target while the run is active is acknowledged without
      // cancelling: the Stop must name the run it is actually stopping.
      const stale = await postRunCancel(page, cancelledSessionId, {
        sessionId: cancelledSessionId,
        actionId: `stop-stale-${Date.now()}`,
        targetActionId: "chat-not-the-active-run",
      });
      expect(stale.status).toBe(200);
      expect(stale.json).toMatchObject({ ok: true, cancelled: false, reason: "stale_target" });

      // Only the explicit Stop control cancels. It must reach the server as an
      // authenticated cancel POST and succeed BEFORE the held model is released.
      // Passive navigation/disconnect never calls this and intentionally does
      // not cancel (covered by the passive test below).
      const { body: cancelBody } = await stopAndAwaitCancelAccepted(page, {
        sessionId: cancelledSessionId,
        targetActionId: runActionId,
      });
      expect(cancelBody).toMatchObject({ ok: true, cancelled: true, duplicate: false });
      await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);

      // Release the held model. Once the cancel signal reaches the provider
      // call, the upstream HTTP request is torn down: the socket closes before
      // the scripted response completes.
      routerHold.release();
      expect(await settlesWithin(heldSettlement!.aborted, 10_000)).toBe(true);

      // Terminal state from the server's own live session snapshot (the same
      // state the reopened transcript renders). The original input legitimately
      // still contains "NVDA"; assert no completed assistant answer, no later
      // quote-tool dispatch, and the exact cancelled marker.
      const snapshot = await waitForSessionEntries(
        page,
        cancelledSessionId,
        (entries) => findRunCancelledMarker(entries, CANCEL_PROMPT) !== undefined,
      );
      expect(findRunCancelledMarker(snapshot.entries, CANCEL_PROMPT)).toBeDefined();
      expect(hasCompletedNvdaAnswer(snapshot.entries)).toBe(false);
      expect(nvdaQuoteRequests(harness)).toBe(nvdaRequestsBefore);

      // Reopen the stopped session: the durable marker renders as a Stopped turn.
      await page.goto(`${harness.baseUrl}/sessions/${cancelledSessionId}`, {
        waitUntil: "networkidle",
      });
      await expectVisible(page.getByText("Stopped").first(), 15_000);
      await expectVisible(
        page.getByText("Run stopped before it produced an answer.").first(),
        15_000,
      );

      // Once the run is retired, the same target reports no active run.
      expect(
        await waitForRunCancelReason(
          page,
          cancelledSessionId,
          runActionId,
          "no_active_run",
          10_000,
        ),
      ).toBe(true);

      // The rejected second prompt never ran: no queued invocation reached the
      // model or produced a second user turn once the first run settled.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(
        harness.modelServer.requests.some((request) =>
          JSON.stringify(request.messages).includes(DISTINCT_CHAT_PROMPT),
        ),
      ).toBe(false);
      expect(JSON.stringify(harness.readSessionEntries(cancelledSessionId))).not.toContain(
        DISTINCT_CHAT_PROMPT,
      );

      // The owning server is free again: a subsequent prompt runs to completion.
      await startNewSession(page);
      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        30_000,
      );
      await waitForRunIdle(page);
    } finally {
      routerHold.release();
    }
  }, 120_000);

  it("Retry on a stopped turn starts a fresh run with a new action id", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const waitCountBefore = routerHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, CANCEL_PROMPT);
    const stoppedSessionId = sessionIdFromUrl(page);
    await waitForCondition(() => routerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(harness, "Hold the NVDA router", "router");

    await stopAndAwaitCancelAccepted(page, {
      sessionId: stoppedSessionId,
      targetActionId: runActionId,
    });
    routerHold.release();
    expect(await settlesWithin(heldSettlement!.aborted, 10_000)).toBe(true);
    expect(
      await waitForRunCancelReason(page, stoppedSessionId, runActionId, "no_active_run", 10_000),
    ).toBe(true);

    // The live stopped turn offers Retry without a reload.
    await expectVisible(page.getByText("Stopped").first(), 15_000);
    const retry = page.getByRole("button", { name: "Retry" });
    await expectVisible(retry, 15_000);
    await expect(retry.isEnabled()).resolves.toBe(true);

    const retryRequest = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname ===
          `/api/sessions/${encodeURIComponent(stoppedSessionId)}/runs`,
    );
    await retry.click();
    const retryBody = (await retryRequest).postDataJSON() as {
      actionId?: string;
      prompt?: string;
    };
    expect(retryBody.prompt).toBe(CANCEL_PROMPT);
    expect(String(retryBody.actionId)).toMatch(/^chat-/);
    expect(retryBody.actionId).not.toBe(runActionId);

    // The retried run actually runs to a completed answer.
    await expectVisible(
      page.getByText("NVDA is trading at $185.25 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    expect(hasCompletedNvdaAnswer(harness.readSessionEntries(stoppedSessionId))).toBe(true);
  }, 120_000);

  it("explicit Stop cancels the run mid native answer stream", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    // Baseline before submit: the native answer request can start during submit.
    const waitCountBefore = answerHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, STREAM_HOLD_PROMPT);
    expect(runActionId).toMatch(/^chat-/);
    const cancelledSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);

    // The tool already ran to produce the tool result that seeds the answer
    // stream. Capture the dispatch count now; Stop must not add another.
    const nvdaRequestsBefore = nvdaQuoteRequests(harness);

    // Distinguish the streams: this hold is on the NATIVE Pi answer request, not
    // the router response. The held request carries tools and the real quote
    // tool result, and is not a router prompt.
    const heldSettlement = heldModelSettlement(harness, "Stream the NVDA answer", "native_answer");
    expect(heldSettlement).toBeDefined();
    const heldRequestText = JSON.stringify(heldSettlement!.request.messages);
    expect(heldRequestText).not.toContain("routing agent");
    expect(heldSettlement!.request.tools?.length ?? 0).toBeGreaterThan(0);
    expect(
      heldSettlement!.request.messages.some(
        (message) => message.role === "tool" && JSON.stringify(message).includes("185.25"),
      ),
    ).toBe(true);

    try {
      await stopAndAwaitCancelAccepted(page, {
        sessionId: cancelledSessionId,
        targetActionId: runActionId,
      });
      await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);

      answerHold.release();
      expect(await settlesWithin(heldSettlement!.aborted, 10_000)).toBe(true);

      const snapshot = await waitForSessionEntries(page, cancelledSessionId, (entries) =>
        hasAbortedNvdaAnswer(entries),
      );
      // The mid-stream Stop settles the native Pi assistant turn as aborted:
      // the partial first half is durable with stopReason "aborted", and no
      // completed answer is ever persisted. (The input-phase
      // `opencandle-run-cancelled` marker belongs to a cancel that lands before
      // the agent run starts, not to an aborted native answer stream.)
      expect(hasAbortedNvdaAnswer(snapshot.entries)).toBe(true);
      expect(hasCompletedNvdaAnswer(snapshot.entries)).toBe(false);
      expect(nvdaQuoteRequests(harness)).toBe(nvdaRequestsBefore);

      // Reopen: the aborted answer renders as a Stopped turn, not as a
      // complete-looking answer, and offers Retry.
      await page.goto(`${harness.baseUrl}/sessions/${cancelledSessionId}`, {
        waitUntil: "networkidle",
      });
      await expectVisible(page.getByText("Stopped").first(), 15_000);
      await expectVisible(
        page.getByText("Run stopped before it finished its answer.").first(),
        15_000,
      );
      const retry = page.getByRole("button", { name: "Retry" });
      await expectVisible(retry, 15_000);

      // Retry after reload re-sends the stopped prompt as a fresh run.
      const retryRequest = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/api/sessions/${encodeURIComponent(cancelledSessionId)}/runs`,
      );
      await retry.click();
      const retryBody = (await retryRequest).postDataJSON() as {
        actionId?: string;
        prompt?: string;
      };
      expect(retryBody.prompt).toBe(STREAM_HOLD_PROMPT);
      expect(String(retryBody.actionId)).toMatch(/^chat-/);
      expect(retryBody.actionId).not.toBe(runActionId);
      await waitForRunIdle(page);
      expect(
        await waitFor(
          () => hasCompletedNvdaAnswer(harness.readSessionEntries(cancelledSessionId)),
          15_000,
        ),
      ).toBe(true);
    } finally {
      answerHold.release();
    }
  }, 120_000);

  it("explicit Stop during a held tool fetch prevents any later answer", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Arm the aux fixture so the real NVDA tool fetch is genuinely in flight.
    quoteHoldActive.value = true;
    const nvdaRequestsBefore = nvdaQuoteRequests(harness);
    await startNewSession(page);
    // Baseline before submit: the held tool fetch can open during submit.
    const waitCountBefore = toolHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, TOOL_HOLD_PROMPT);
    expect(runActionId).toMatch(/^chat-/);
    const cancelledSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => toolHold.waitCount > waitCountBefore, 10_000);

    // The real tool fetch opened; it is held, not faked or aborted.
    expect(nvdaQuoteRequests(harness)).toBe(nvdaRequestsBefore + 1);

    // Snapshot how many model requests have carried the NVDA tool result so far.
    const toolResultRequestsBefore = nvdaToolResultRequests(harness);

    try {
      await stopAndAwaitCancelAccepted(page, {
        sessionId: cancelledSessionId,
        targetActionId: runActionId,
      });
      await expectVisible(page.getByRole("button", { name: "Send message" }), 15_000);

      // Cooperative cancellation: release the held provider response and let the
      // in-flight read-only tool fetch settle. Stop must prevent continuation.
      toolHold.release();
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      // No tool result was ever sent back to the model, and no completed answer
      // was produced. The underlying quote HTTP is NOT asserted to be aborted:
      // the read-only fetch may settle, but Stop must prevent continuation.
      expect(nvdaToolResultRequests(harness)).toBe(toolResultRequestsBefore);
      const snapshot = await fetchSessionSnapshot(page, cancelledSessionId);
      expect(hasCompletedNvdaAnswer(snapshot.entries)).toBe(false);

      // Known terminal settlement: the run retires, which frees the owning
      // session for the next prompt.
      expect(
        await waitForRunCancelReason(
          page,
          cancelledSessionId,
          runActionId,
          "no_active_run",
          10_000,
        ),
      ).toBe(true);

      // The owning server is free again: a subsequent prompt runs to completion.
      await startNewSession(page);
      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        30_000,
      );
      await waitForRunIdle(page);
    } finally {
      toolHold.release();
    }
  }, 120_000);

  it("Stop between workflow steps shows Stopped, and an immediate Retry starts the workflow again", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    compareHoldActive.value = true;
    await startNewSession(page);
    const waitCountBefore = compareHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, COMPARE_HOLD_PROMPT);
    const stoppedSessionId = sessionIdFromUrl(page);
    // The workflow's AAPL tool already returned; the next model request is held.
    await waitForCondition(() => compareHold.waitCount > waitCountBefore, 30_000);
    compareHoldActive.value = false;

    await stopAndAwaitCancelAccepted(page, {
      sessionId: stoppedSessionId,
      targetActionId: runActionId,
    });
    const stoppedAt = Date.now();

    // The steps card reads Stopped, never Completed or Answer.
    const stoppedCard = page.locator('[data-run-status="stopped"]').first();
    await expectVisible(stoppedCard, 10_000);
    await expect(stoppedCard.innerText()).resolves.toContain("Stopped");
    await expect(page.locator('[data-run-status="completed"]').count()).resolves.toBe(0);
    await stoppedCard.getByRole("button").first().click();
    const drawerStatus = page.locator('[data-drawer-run-status="stopped"]');
    await expectVisible(drawerStatus, 10_000);
    await expect(drawerStatus.innerText()).resolves.toBe("Stopped");
    await page.keyboard.press("Escape");

    // Retry right after Stop is admitted: the stopped workflow frees the
    // session promptly instead of holding it for the workflow settle grace.
    // While the server finishes releasing it (a few hundred milliseconds at
    // most) the GUI waits and then starts the Retry itself, never surfacing
    // the busy rejection.
    const retry = page.getByRole("button", { name: "Retry" }).first();
    await expectVisible(retry, 5_000);
    const runsPath = `/api/sessions/${encodeURIComponent(stoppedSessionId)}/runs`;
    const retryStatuses: number[] = [];
    page.on("response", (response) => {
      if (response.request().method() === "POST" && new URL(response.url()).pathname === runsPath) {
        retryStatuses.push(response.status());
      }
    });
    const admitted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === runsPath &&
        response.status() === 200,
      { timeout: 15_000 },
    );
    const clickedAt = Date.now();
    await retry.click();
    const response = await admitted;
    expect(Date.now() - clickedAt).toBeLessThan(2_000);
    expect(Date.now() - stoppedAt).toBeLessThan(10_000);
    expect(retryStatuses.every((status) => status === 200 || status === 409)).toBe(true);
    expect((response.request().postDataJSON() as { prompt?: string }).prompt).toBe(
      COMPARE_HOLD_PROMPT,
    );
    await expectNoBusyError(page);

    // The retried workflow runs both steps to its verdict.
    await expectVisible(page.getByText(COMPARE_VERDICT_TEXT).first(), 30_000);
    await waitForRunIdle(page);

    // After reload the stopped run still reads Stopped.
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.locator('[data-run-status="stopped"]').first(), 30_000);
    await expectVisible(page.getByText(COMPARE_VERDICT_TEXT).first(), 30_000);
  }, 120_000);

  it("Stop during a held tool fetch frees the session so an immediate Retry completes", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    quoteHoldActive.value = true;
    await startNewSession(page);
    const waitCountBefore = toolHold.waitCount;
    const runActionId = await submitPromptAndCaptureRunActionId(page, TOOL_HOLD_PROMPT);
    const stoppedSessionId = sessionIdFromUrl(page);
    await waitForCondition(() => toolHold.waitCount > waitCountBefore, 30_000);
    // Later fetches are served; the held one stays held (never released here).
    quoteHoldActive.value = false;

    await stopAndAwaitCancelAccepted(page, {
      sessionId: stoppedSessionId,
      targetActionId: runActionId,
    });

    // The held tool does not keep the session busy.
    expect(
      await waitForRunCancelReason(page, stoppedSessionId, runActionId, "no_active_run", 5_000),
    ).toBe(true);
    await expectStoppedTurn(page);

    const retryResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/sessions/${encodeURIComponent(stoppedSessionId)}/runs`,
      { timeout: 15_000 },
    );
    await page.getByRole("button", { name: "Retry" }).first().click();
    expect((await retryResponse).status()).toBe(200);
    await expectVisible(
      page.getByText("NVDA is trading at $185.25 as of 2026-07-15T20:00:00.000Z.").first(),
      30_000,
    );
    await waitForRunIdle(page);
    await expectNoBusyError(page);
  }, 120_000);

  it("Stop during run start keeps the prompt and a Stopped marker on the session across reload", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const sessionId = sessionIdFromUrl(page);
    const runsPath = `/api/sessions/${encodeURIComponent(sessionId)}/runs`;
    // Hold the run request in the browser so the Stop reaches the server
    // while the run is still starting. route.fetch() still delivers the run
    // once released, even though the page aborted its own stream on Stop.
    let releaseRun!: () => void;
    const runReleased = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let runDelivered!: () => void;
    const delivered = new Promise<void>((resolve) => {
      runDelivered = resolve;
    });
    await page.route(
      (url) => url.pathname === runsPath,
      async (route) => {
        await runReleased;
        try {
          const upstream = await route.fetch();
          await upstream.body();
          await route.fulfill({ response: upstream }).catch(() => {});
        } finally {
          runDelivered();
        }
      },
    );

    const cancelResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === runCancelPath(sessionId),
      { timeout: 15_000 },
    );
    await submitPrompt(page, SETUP_STOP_PROMPT);
    await page.getByRole("button", { name: "Stop response" }).click();
    expect((await cancelResponse).ok()).toBe(true);
    releaseRun();
    await delivered;
    await page.unroute((url) => url.pathname === runsPath);

    // The prompt and the Stopped marker are durable on this session.
    await waitForCondition(
      () =>
        Boolean(findRunCancelledMarker(harness.readSessionEntries(sessionId), SETUP_STOP_PROMPT)),
      10_000,
    );
    await page.reload({ waitUntil: "networkidle" });
    expect(sessionIdFromUrl(page)).toBe(sessionId);
    await expectVisible(page.getByText(SETUP_STOP_PROMPT).first(), 30_000);
    await expectStoppedTurn(page);
  }, 120_000);
});

describe("GUI session journey: silent context overflow", () => {
  const EMPTY_REPLY_CARD = "Model response ended without visible text or tool calls.";
  let summaryHold = createHoldGate();
  const overflowAgain = { value: false };

  beforeEach(async () => {
    summaryHold = createHoldGate();
    overflowAgain.value = false;
    harness = await startGuiJourneyHarness({
      modelScript: createJourneyModelScript({
        summaryHold,
        overflowAgain: () => overflowAgain.value,
      }),
      // A short fixture chat stands in for a long one: Pi keeps only the
      // latest turn and summarizes the rest when the context overflows.
      compaction: { keepRecentTokens: 200, reserveTokens: 1024 },
    });
  });

  afterEach(async () => {
    summaryHold.release();
    await harness?.stop();
  });

  const overflowRequests = () =>
    harness.modelServer.requests.filter((request) => {
      const flat = JSON.stringify(request.messages);
      return (
        flat.includes(OVERFLOW_PROMPT) &&
        !flat.includes("routing agent") &&
        !flat.includes("context summarization assistant") &&
        !flat.includes("Write a 4-8 word title")
      );
    });

  async function overflowAfterOneTurn(page: Page): Promise<string> {
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, OVERFLOW_SETUP_PROMPT);
    await waitForRunIdle(page);
    const sessionId = sessionIdFromUrl(page);
    await submitPrompt(page, OVERFLOW_PROMPT);
    return sessionId;
  }

  it("retries once after Pi compacts the overflow and shows only the answer", async () => {
    const page = harness.page;
    const sessionId = await overflowAfterOneTurn(page);

    // While Pi compacts, the run is still going: no failure card yet.
    await waitForCondition(() => summaryHold.waitCount > 0, 30_000);
    await expectVisible(page.getByRole("button", { name: "Stop response" }));
    await expect(page.getByText(EMPTY_REPLY_CARD).count()).resolves.toBe(0);
    summaryHold.release();
    await expectVisible(page.getByText(OVERFLOW_ANSWER).first(), 60_000);
    await waitForRunIdle(page);
    await expect(page.getByText(EMPTY_REPLY_CARD).count()).resolves.toBe(0);
    expect(overflowRequests()).toHaveLength(2);
    const retry = overflowRequests()[1]!;
    expect(retry.messages.at(-1)?.role).toBe("user");

    const entries = harness.readSessionEntries(sessionId) as { type?: string }[];
    expect(entries.some((entry) => entry.type === "compaction")).toBe(true);
    expect(entries.some((entry) => entry.type === "context_edit")).toBe(true);
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByText(OVERFLOW_ANSWER).first(), 30_000);
    await expect(page.getByText(EMPTY_REPLY_CARD).count()).resolves.toBe(0);
  }, 120_000);

  it("shows the empty-reply card with Retry when the retry overflows again", async () => {
    const page = harness.page;
    overflowAgain.value = true;
    summaryHold.release();
    await overflowAfterOneTurn(page);

    await expectVisible(page.getByText(EMPTY_REPLY_CARD).first(), 60_000);
    await waitForRunIdle(page);
    await expect(page.getByText(EMPTY_REPLY_CARD).count()).resolves.toBe(1);
    expect(overflowRequests()).toHaveLength(2);

    overflowAgain.value = false;
    await page.getByRole("button", { name: "Retry" }).first().click();
    await expectVisible(page.getByText(OVERFLOW_ANSWER).first(), 60_000);
    await waitForRunIdle(page);
  }, 120_000);
});

describe("GUI session journey: per-session model", () => {
  beforeEach(async () => {
    answerHold = createHoldGate();
    harness = await startGuiJourneyHarness({
      modelScript: createJourneyModelScript({ answerHold }),
      extraModelIds: [GUI_JOURNEY_SECOND_MODEL_ID],
    });
  });

  afterEach(async () => {
    answerHold.release();
    await harness?.stop();
  });

  it("a model picked in a new chat started during a held run is the one its first run uses", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Session A: a run held mid native answer stream.
    await startNewSession(page);
    const waitCountBefore = answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => answerHold.waitCount > waitCountBefore, 10_000);

    // New chat while A runs is a detached, unsaved session. It starts on the
    // saved default, and a pick in it lands on it.
    await startNewSession(page);
    const sessionB = sessionIdFromUrl(page);
    expect(sessionB).not.toBe(sessionA);
    await expectModelPicker(page, GUI_JOURNEY_MODEL_ID);
    await pickModel(page, GUI_JOURNEY_MODEL_ID, GUI_JOURNEY_SECOND_MODEL_ID);

    const beforeB = harness.modelServer.requests.length;
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    // Wait on the state asserted below, B's persisted answer, not on the
    // composer: its Send control can flip back to Stop for a moment after the
    // run ends, while A is still running (#388).
    await waitForCondition(
      () => hasCompletedAnswer(harness.readSessionEntries(sessionB), "AAPL is trading at"),
      30_000,
    );
    expect(sessionIdFromUrl(page)).toBe(sessionB);
    expect(requestModels(beforeB)).toEqual([GUI_JOURNEY_SECOND_MODEL_ID]);
    expect(lastAssistantModel(harness.readSessionEntries(sessionB))).toBe(
      GUI_JOURNEY_SECOND_MODEL_ID,
    );

    // A keeps the model it started on.
    answerHold.release();
    expect(
      await waitFor(() => hasCompletedNvdaAnswer(harness.readSessionEntries(sessionA)), 15_000),
    ).toBe(true);
    expect(lastAssistantModel(harness.readSessionEntries(sessionA))).toBe(GUI_JOURNEY_MODEL_ID);
    expect(harness.unexpectedServerRequests()).toEqual([]);
  }, 150_000);

  it("runs a reopened session on its own model, and the picker shows it", async () => {
    const page = harness.page;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });

    // Session A runs on the second model, picked in its composer.
    await startNewSession(page);
    await pickModel(page, GUI_JOURNEY_MODEL_ID, GUI_JOURNEY_SECOND_MODEL_ID);
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    await waitForRunIdle(page);
    const sessionA = sessionIdFromUrl(page);

    // Session B is new, so it starts on the saved default model and becomes
    // the server's current session.
    await page.reload({ waitUntil: "networkidle" });
    await startNewSession(page);
    await expectModelPicker(page, GUI_JOURNEY_MODEL_ID);
    const beforeB = harness.modelServer.requests.length;
    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(page.getByText("$512.34").first(), 30_000);
    await waitForRunIdle(page);
    expect(requestModels(beforeB)).toEqual([GUI_JOURNEY_MODEL_ID]);

    // Reopening A (not the server's current session) shows and runs A's model.
    await page.reload({ waitUntil: "networkidle" });
    await openSession(page, "AAPL quote journey");
    expect(sessionIdFromUrl(page)).toBe(sessionA);
    await expectModelPicker(page, GUI_JOURNEY_SECOND_MODEL_ID);
    const beforeReopen = harness.modelServer.requests.length;
    await submitPrompt(page, QUOTE_PROMPT);
    await waitForCondition(() => userMessageCount(harness, sessionA) === 2, 30_000);
    await waitForRunIdle(page);
    expect(requestModels(beforeReopen)).toEqual([GUI_JOURNEY_SECOND_MODEL_ID]);
    expect(lastAssistantModel(harness.readSessionEntries(sessionA))).toBe(
      GUI_JOURNEY_SECOND_MODEL_ID,
    );

    // The pick survives a reload, and B keeps its own model.
    await page.reload({ waitUntil: "networkidle" });
    await expectModelPicker(page, GUI_JOURNEY_SECOND_MODEL_ID);
    await openSession(page, "MSFT quote journey");
    await expectModelPicker(page, GUI_JOURNEY_MODEL_ID);
    expect(harness.unexpectedServerRequests()).toEqual([]);
  }, 150_000);
});

/** Distinct model ids the fixture model server saw since `from`. */
function requestModels(from: number): string[] {
  return [...new Set(harness.modelServer.requests.slice(from).map((request) => request.model))];
}

function lastAssistantModel(entries: readonly unknown[]): unknown {
  const assistants = entries.filter(
    (entry) => isRecord(entry) && isRecord(entry.message) && entry.message.role === "assistant",
  ) as Array<{ message: { model?: unknown } }>;
  return assistants.at(-1)?.message.model;
}

async function expectModelPicker(page: Page, modelId: string): Promise<void> {
  await expectVisible(page.getByRole("button", { name: modelId, exact: true }), 15_000);
}

async function pickModel(page: Page, fromModelId: string, toModelId: string): Promise<void> {
  await page.getByRole("button", { name: fromModelId, exact: true }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${toModelId}\\b`) }).click();
  await expectModelPicker(page, toModelId);
}

/** The session-busy rejection never reaches the user as an error. */
async function expectNoBusyError(page: Page): Promise<void> {
  await expect(page.getByText("OpenCandle is still working").count()).resolves.toBe(0);
  await expect(page.getByText("Session already has an active run").count()).resolves.toBe(0);
}

/** A stopped turn shows the neutral Stopped marker with Retry, never a model failure. */
async function expectStoppedTurn(page: Page): Promise<void> {
  await expectVisible(page.getByText("Stopped", { exact: true }).first(), 30_000);
  await expectVisible(page.getByRole("button", { name: "Retry" }).first(), 15_000);
  await expect(page.getByText("Model connection failed").count()).resolves.toBe(0);
  await expect(page.getByRole("button", { name: "Fix model key" }).count()).resolves.toBe(0);
}

async function submitPrompt(page: Page, text: string): Promise<void> {
  await page.getByLabel("Message OpenCandle").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The `activeRun` of every session snapshot the page receives, in order, per session. */
function watchSessionSnapshotRuns(page: Page): Map<string, unknown[]> {
  const runs = new Map<string, unknown[]>();
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(String(payload)) as {
        type?: string;
        sessionId?: string;
        activeRun?: unknown;
      };
      if (message.type !== "session.snapshot" || !message.sessionId) return;
      runs.set(message.sessionId, [...(runs.get(message.sessionId) ?? []), message.activeRun]);
    });
  });
  return runs;
}

type ComposerLabelWindow = { __composerLabels?: string[] };

/** Records every label the composer's Send/Stop control shows from now on. */
async function recordComposerLabels(page: Page): Promise<void> {
  await page.evaluate(() => {
    const labels: string[] = [];
    (window as ComposerLabelWindow).__composerLabels = labels;
    const record = () => {
      const label = document.querySelector('button[aria-label="Stop response"]')
        ? "Stop response"
        : "Send message";
      if (labels.at(-1) !== label) labels.push(label);
    };
    record();
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });
  });
}

async function composerLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as ComposerLabelWindow).__composerLabels ?? []);
}

async function waitForRunIdle(page: Page): Promise<void> {
  await expectVisible(page.getByRole("button", { name: "Send message" }), 90_000);
}

async function openSession(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).click();
  await expectVisible(page.getByLabel("Message OpenCandle"), 15_000);
}

/** Creates a fresh session and waits for the composer to settle before prompting. */
async function startNewSession(page: Page): Promise<void> {
  const before = sessionIdFromUrl(page);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await waitForCondition(() => {
    const current = sessionIdFromUrl(page);
    return current !== "" && current !== before;
  }, 15_000);
  await expectVisible(page.getByLabel("Message OpenCandle"), 15_000);
}

function sessionIdFromUrl(page: Page): string {
  const match = page.url().match(/\/sessions\/([^/?#]+)/);
  return match?.[1] ?? "";
}

function userMessageCount(harness: GuiJourneyHarness, sessionId: string): number {
  return harness
    .readSessionEntries(sessionId)
    .filter(
      (entry): entry is { type: string; message?: { role?: string } } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { type?: string }).type === "message",
    )
    .filter((entry) => entry.message?.role === "user").length;
}

async function readPreferences(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const response = await fetch("/api/preferences");
    return response.json();
  });
}

async function expectVisible(locator: Locator, timeout = 10_000): Promise<void> {
  await locator.waitFor({ state: "visible", timeout });
  await expect(locator.isVisible()).resolves.toBe(true);
}

async function waitForCondition(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for condition");
}

/** Bounded wait that returns whether the predicate became true (no throw). */
async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

type HeldStreamKind = "router" | "native_answer";

/**
 * The held model request for a turn, classified by stream kind:
 *   - `router`: the auxiliary routing prompt (no tools, contains "routing agent")
 *   - `native_answer`: the real Pi answer request that follows the tool result
 *     (tools present and the quote tool result in its messages)
 */
function heldModelSettlement(harness: GuiJourneyHarness, needle: string, kind: HeldStreamKind) {
  return harness.modelServer.settlements.find((settlement) => {
    const messages = settlement.request.messages;
    const text = JSON.stringify(messages);
    if (!text.includes(needle)) return false;
    if (text.includes("routing agent")) return kind === "router";
    // Only this turn's tool result identifies the held answer request. Earlier
    // turns can also contain tools, before the new tool-call request is issued.
    const currentUserIndex = messages.findLastIndex((message) => message.role === "user");
    return (
      kind === "native_answer" &&
      messages.slice(currentUserIndex + 1).some((message) => message.role === "tool")
    );
  });
}

/** Count of NVDA quote dispatches actually served by the external fixture. */
function nvdaQuoteRequests(harness: GuiJourneyHarness): number {
  return harness.aux.requests.filter((request) =>
    request.path.includes("/fixture/yahoo/v8/finance/chart/NVDA"),
  ).length;
}

/** Model requests that carried the real NVDA quote tool result back to the model. */
function nvdaToolResultRequests(harness: GuiJourneyHarness): number {
  return harness.modelServer.requests.filter((request) =>
    request.messages.some(
      (message) => message.role === "tool" && JSON.stringify(message).includes("185.25"),
    ),
  ).length;
}

interface RunCancelContract {
  sessionId: string;
  targetActionId: string;
}

function runCancelPath(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/run-cancel`;
}

/**
 * Presses the explicit Stop control and validates the finalized authenticated
 * cancel contract end to end:
 *   POST /api/sessions/<encoded sessionId>/run-cancel
 *   body { sessionId, actionId: "stop-…", targetActionId: <chat run action id> }
 *   success { ok: true, cancelled: true, duplicate: false }
 */
async function stopAndAwaitCancelAccepted(
  page: Page,
  contract: RunCancelContract,
): Promise<{ response: PlaywrightResponse; body: Record<string, unknown> }> {
  const expectedPath = runCancelPath(contract.sessionId);
  const cancelResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === expectedPath,
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Stop response" }).click();
  const response = await cancelResponse;
  const requestBody = (response.request().postDataJSON() ?? {}) as Record<string, unknown>;
  expect(String(requestBody.sessionId)).toBe(contract.sessionId);
  expect(String(requestBody.actionId)).toMatch(/^stop-/);
  expect(String(requestBody.targetActionId)).toBe(contract.targetActionId);
  const body = (await response.json()) as Record<string, unknown>;
  expect(response.ok()).toBe(true);
  expect(body).toMatchObject({ ok: true, cancelled: true });
  expect(body.duplicate).toBe(false);
  return { response, body };
}

/** Posts the authenticated run-cancel route directly via the trusted browser cookie. */
async function postRunCancel(
  page: Page,
  sessionId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return page.evaluate(
    async ({ sessionId, body }) => {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/run-cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      let json: Record<string, unknown> = {};
      try {
        json = (await response.json()) as Record<string, unknown>;
      } catch {
        // A pre-patch server serves a non-JSON 404; the caller asserts on it.
      }
      return { status: response.status, json };
    },
    { sessionId, body },
  );
}

/** Posts a chat run over the trusted browser session, using the real runs route. */
async function postChatRun(
  page: Page,
  sessionId: string,
  body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return page.evaluate(
    async ({ sessionId: id, body: requestBody }) => {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      let json: Record<string, unknown> = {};
      try {
        json = (await response.json()) as Record<string, unknown>;
      } catch {
        // A rejected run may not carry JSON; the caller asserts on the status.
      }
      return { status: response.status, json };
    },
    { sessionId, body },
  );
}

/** Captures the original chat-run action id from the browser's runs POST. */
async function submitPromptAndCaptureRunActionId(page: Page, text: string): Promise<string> {
  const runRequest = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      /\/api\/sessions\/[^/]+\/runs$/.test(new URL(request.url()).pathname),
  );
  await submitPrompt(page, text);
  const body = (await runRequest).postDataJSON() as { actionId?: string };
  return String(body.actionId ?? "");
}

/** Bounded wait for a real settlement signal; never the sole success criterion. */
async function settlesWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

/** Live server session state for a session (what the reopened transcript renders). */
async function fetchSessionSnapshot(
  page: Page,
  sessionId: string,
): Promise<{ entries: unknown[]; events: unknown[] }> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/bootstrap`);
    const payload = (await response.json()) as {
      snapshot?: { entries?: unknown[]; events?: unknown[] };
    };
    return {
      entries: Array.isArray(payload.snapshot?.entries) ? payload.snapshot.entries : [],
      events: Array.isArray(payload.snapshot?.events) ? payload.snapshot.events : [],
    };
  }, sessionId);
}

/** Polls the live session snapshot until the predicate holds (bounded). */
async function waitForSessionEntries(
  page: Page,
  sessionId: string,
  predicate: (entries: readonly unknown[]) => boolean,
  timeoutMs = 10_000,
): Promise<{ entries: unknown[]; events: unknown[] }> {
  const deadline = Date.now() + timeoutMs;
  let snapshot = await fetchSessionSnapshot(page, sessionId);
  while (Date.now() < deadline) {
    if (predicate(snapshot.entries)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 100));
    snapshot = await fetchSessionSnapshot(page, sessionId);
  }
  return snapshot;
}

/**
 * True only for a *completed* assistant answer about NVDA, never the user's
 * original input and never an aborted/errored in-stream message.
 */
function hasCompletedNvdaAnswer(entries: readonly unknown[]): boolean {
  return assistantMessages(entries).some((message) => {
    if (message.stopReason === "aborted" || message.stopReason === "error") return false;
    const text = messageContentText(message.content);
    return text.includes("NVDA is trading at") || text.includes("$185.25");
  });
}

/** True for a completed assistant answer containing `text`. */
function hasCompletedAnswer(entries: readonly unknown[], text: string): boolean {
  return assistantMessages(entries).some(
    (message) =>
      message.stopReason !== "aborted" &&
      message.stopReason !== "error" &&
      messageContentText(message.content).includes(text),
  );
}

/**
 * True only for a native Pi assistant turn that Stop aborted mid answer stream:
 * it carries NVDA answer text and its stopReason is exactly "aborted".
 */
function hasAbortedNvdaAnswer(entries: readonly unknown[]): boolean {
  return assistantMessages(entries).some((message) => {
    if (message.stopReason !== "aborted") return false;
    const text = messageContentText(message.content);
    return text.includes("NVDA is trading at") || text.includes("$185.25");
  });
}

function assistantMessages(
  entries: readonly unknown[],
): Array<{ content: unknown; stopReason?: unknown }> {
  const messages: Array<{ content: unknown; stopReason?: unknown }> = [];
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
    if (entry.message.role !== "assistant") continue;
    messages.push({ content: entry.message.content, stopReason: entry.message.stopReason });
  }
  return messages;
}

function messageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .flatMap((block) =>
        isRecord(block) && block.type === "text" && typeof block.text === "string"
          ? [block.text]
          : [],
      )
      .join("");
  }
  return "";
}

/** Exact durable marker the finalized contract appends for a stopped turn. */
function findRunCancelledMarker(entries: readonly unknown[], expectedText: string): unknown {
  return entries.find((entry) => {
    if (!isRecord(entry) || entry.type !== "custom") return false;
    if (entry.customType !== "opencandle-run-cancelled") return false;
    return isRecord(entry.data) && entry.data.text === expectedText;
  });
}

/** Bounded poll for the documented no-active/stale run-cancel acknowledgement. */
async function waitForRunCancelReason(
  page: Page,
  sessionId: string,
  targetActionId: string,
  reason: "no_active_run" | "stale_target",
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await postRunCancel(page, sessionId, {
      sessionId,
      actionId: `stop-probe-${Date.now()}`,
      targetActionId,
    });
    if (probe.json.ok === true && probe.json.cancelled === false && probe.json.reason === reason) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
