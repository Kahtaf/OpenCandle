import { describe, expect, it } from "vitest";
import {
  composerLabels,
  expectModelPicker,
  expectVisible,
  hasCompletedAnswer,
  hasCompletedNvdaAnswer,
  heldModelSettlement,
  lastAssistantModel,
  openSession,
  pickModel,
  recordComposerLabels,
  requestModels,
  sessionIdFromUrl,
  settlesWithin,
  startNewSession,
  submitPrompt,
  userMessageCount,
  waitFor,
  waitForCondition,
  waitForRunIdle,
  watchSessionSnapshotRuns,
} from "../support/gui-journey/journey-actions.js";
import {
  QUOTE_PROMPT,
  SECOND_PROMPT,
  STREAM_HOLD_PROMPT,
} from "../support/gui-journey/journey-model.js";
import {
  GUI_JOURNEY_MODEL_ID,
  GUI_JOURNEY_SECOND_MODEL_ID,
} from "../support/gui-journey/pi-config.js";
import { useSessionJourney } from "../support/gui-journey/session-journey.js";

describe("GUI session journey: chats beside a held run", () => {
  const journey = useSessionJourney();

  it("passive reload does not cancel; the held run completes normally", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

    // Establish an active run that has already produced the real tool result and
    // is mid native answer stream, then passively disconnect. This is the
    // preserved behavior: only explicit Stop cancels.
    await startNewSession(page);
    // Capture the hold baseline before submitting: the request can reach the
    // gate during the submit round-trip, so a post-submit baseline would wait
    // for a second request that never arrives.
    const waitCountBefore = journey.answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const runSessionId = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => journey.answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(
      journey.harness,
      "Stream the NVDA answer",
      "native_answer",
    );
    expect(heldSettlement).toBeDefined();

    // Passive disconnect: full page navigation away without pressing Stop.
    // This is intentionally NOT a cancel; the server-side run must keep going.
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

    journey.answerHold.release();
    // The held upstream request completes normally and the run finishes,
    // persisting the completed answer. This guards a regression that was fixed
    // when GUI cancellation became durable: a passive disconnect used to abort
    // the run at the application layer, persisting the native assistant message
    // with stopReason "aborted" and only the first streamed half. The provider
    // HTTP itself completes; only explicit Stop is supposed to cancel.
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    const completed = await waitFor(
      () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(runSessionId)),
      15_000,
    );
    expect(completed).toBe(true);
    expect(hasCompletedNvdaAnswer(journey.harness.readSessionEntries(runSessionId))).toBe(true);
  }, 120_000);

  it("New chat during a held run starts a second session that completes while the first keeps streaming", async () => {
    const page = journey.harness.page;
    const snapshotRuns = watchSessionSnapshotRuns(page);
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

    // Session A: a run held mid native answer stream.
    await startNewSession(page);
    const waitCountBefore = journey.answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => journey.answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(
      journey.harness,
      "Stream the NVDA answer",
      "native_answer",
    );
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
    expect(hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA))).toBe(false);
    // The server releases B's run only after its stream ended. Until that
    // release reaches the page, a snapshot still naming the finished run must
    // not bring Stop back (#393).
    await waitForCondition(() => {
      const runs = snapshotRuns.get(sessionB) ?? [];
      return runs.some((run) => run !== null) && runs.at(-1) === null;
    }, 15_000);
    expect(await composerLabels(page)).toEqual(["Send message", "Stop response", "Send message"]);

    // A's stream was not disrupted: releasing the hold completes it normally.
    journey.answerHold.release();
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    expect(
      await waitFor(
        () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA)),
        15_000,
      ),
    ).toBe(true);
    expect(userMessageCount(journey.harness, sessionA)).toBe(1);
    expect(userMessageCount(journey.harness, sessionB)).toBe(1);
    expect(JSON.stringify(journey.harness.readSessionEntries(sessionB))).not.toContain(
      "NVDA answer",
    );
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
  }, 120_000);

  it("home during a held run is a new chat whose send starts its own session", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

    await startNewSession(page);
    const waitCountBefore = journey.answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => journey.answerHold.waitCount > waitCountBefore, 10_000);
    const heldSettlement = heldModelSettlement(
      journey.harness,
      "Stream the NVDA answer",
      "native_answer",
    );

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
    expect(hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA))).toBe(false);

    journey.answerHold.release();
    expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
    expect(
      await waitFor(
        () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA)),
        15_000,
      ),
    ).toBe(true);
    expect(userMessageCount(journey.harness, sessionA)).toBe(1);
    expect(userMessageCount(journey.harness, sessionB)).toBe(1);
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
  }, 120_000);

  it.each([1280, 390])(
    "a reloaded home during a held run starts its new chat beside the running session at width %i",
    async (width) => {
      const page = journey.harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

      if (width === 390)
        await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
      await startNewSession(page);
      const waitCountBefore = journey.answerHold.waitCount;
      await submitPrompt(page, STREAM_HOLD_PROMPT);
      const sessionA = sessionIdFromUrl(page);
      await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
      await waitForCondition(() => journey.answerHold.waitCount > waitCountBefore, 10_000);
      const heldSettlement = heldModelSettlement(
        journey.harness,
        "Stream the NVDA answer",
        "native_answer",
      );

      // A fresh page load knows nothing about A's run in this browser; the
      // server still owns it as its current session. Home must still open a new
      // chat rather than binding to A.
      await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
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
      expect(hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA))).toBe(false);

      journey.answerHold.release();
      expect(await settlesWithin(heldSettlement!.completed, 10_000)).toBe(true);
      expect(
        await waitFor(
          () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA)),
          15_000,
        ),
      ).toBe(true);
      expect(userMessageCount(journey.harness, sessionA)).toBe(1);
      expect(userMessageCount(journey.harness, sessionB)).toBe(1);
      expect(journey.harness.unexpectedServerRequests()).toEqual([]);
    },
    120_000,
  );
});

describe("GUI session journey: per-session model", () => {
  const journey = useSessionJourney({ extraModelIds: [GUI_JOURNEY_SECOND_MODEL_ID] });

  it("a model picked in a new chat started during a held run is the one its first run uses", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

    // Session A: a run held mid native answer stream.
    await startNewSession(page);
    const waitCountBefore = journey.answerHold.waitCount;
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await expectVisible(page.getByRole("button", { name: "Stop response" }), 30_000);
    await waitForCondition(() => journey.answerHold.waitCount > waitCountBefore, 10_000);

    // New chat while A runs is a detached, unsaved session. It starts on the
    // saved default, and a pick in it lands on it.
    await startNewSession(page);
    const sessionB = sessionIdFromUrl(page);
    expect(sessionB).not.toBe(sessionA);
    await expectModelPicker(page, GUI_JOURNEY_MODEL_ID);
    await pickModel(page, GUI_JOURNEY_MODEL_ID, GUI_JOURNEY_SECOND_MODEL_ID);

    const beforeB = journey.harness.modelServer.requests.length;
    await submitPrompt(page, QUOTE_PROMPT);
    await expectVisible(page.getByText("$189.42").first(), 30_000);
    // Wait on the state asserted below, B's persisted answer, not on the
    // composer: its Send control can flip back to Stop for a moment after the
    // run ends, while A is still running (#388).
    await waitForCondition(
      () => hasCompletedAnswer(journey.harness.readSessionEntries(sessionB), "AAPL is trading at"),
      30_000,
    );
    expect(sessionIdFromUrl(page)).toBe(sessionB);
    expect(requestModels(journey.harness, beforeB)).toEqual([GUI_JOURNEY_SECOND_MODEL_ID]);
    expect(lastAssistantModel(journey.harness.readSessionEntries(sessionB))).toBe(
      GUI_JOURNEY_SECOND_MODEL_ID,
    );

    // A keeps the model it started on.
    journey.answerHold.release();
    expect(
      await waitFor(
        () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionA)),
        15_000,
      ),
    ).toBe(true);
    expect(lastAssistantModel(journey.harness.readSessionEntries(sessionA))).toBe(
      GUI_JOURNEY_MODEL_ID,
    );
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
  }, 150_000);

  it("runs a reopened session on its own model, and the picker shows it", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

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
    const beforeB = journey.harness.modelServer.requests.length;
    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(page.getByText("$512.34").first(), 30_000);
    await waitForRunIdle(page);
    expect(requestModels(journey.harness, beforeB)).toEqual([GUI_JOURNEY_MODEL_ID]);

    // Reopening A (not the server's current session) shows and runs A's model.
    await page.reload({ waitUntil: "networkidle" });
    await openSession(page, "AAPL quote journey");
    expect(sessionIdFromUrl(page)).toBe(sessionA);
    await expectModelPicker(page, GUI_JOURNEY_SECOND_MODEL_ID);
    const beforeReopen = journey.harness.modelServer.requests.length;
    await submitPrompt(page, QUOTE_PROMPT);
    await waitForCondition(() => userMessageCount(journey.harness, sessionA) === 2, 30_000);
    await waitForRunIdle(page);
    expect(requestModels(journey.harness, beforeReopen)).toEqual([GUI_JOURNEY_SECOND_MODEL_ID]);
    expect(lastAssistantModel(journey.harness.readSessionEntries(sessionA))).toBe(
      GUI_JOURNEY_SECOND_MODEL_ID,
    );

    // The pick survives a reload, and B keeps its own model.
    await page.reload({ waitUntil: "networkidle" });
    await expectModelPicker(page, GUI_JOURNEY_SECOND_MODEL_ID);
    await openSession(page, "MSFT quote journey");
    await expectModelPicker(page, GUI_JOURNEY_MODEL_ID);
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
  }, 150_000);
});
