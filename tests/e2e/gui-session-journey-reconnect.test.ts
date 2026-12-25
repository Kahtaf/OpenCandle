import { describe, expect, it } from "vitest";
import {
  assistantMessages,
  expectVisible,
  hasAbortedNvdaAnswer,
  hasCompletedNvdaAnswer,
  heldModelSettlement,
  openSession,
  sessionIdFromUrl,
  settlesWithin,
  startNewSession,
  stopAndAwaitCancelAccepted,
  submitPrompt,
  submitPromptAndCaptureRunActionId,
  userMessageCount,
  waitForCondition,
  waitForRunIdle,
  waitForSessionEntries,
} from "../support/gui-journey/journey-actions.js";
import {
  MODEL_FAILURE_PROMPT,
  QUOTE_PROMPT,
  SECOND_PROMPT,
  STREAM_HOLD_PROMPT,
} from "../support/gui-journey/journey-model.js";
import { useSessionJourney } from "../support/gui-journey/session-journey.js";

describe("GUI session journey: reload and reconnect", () => {
  const journey = useSessionJourney();

  it.each([1280, 390])(
    "reload keeps an active run stoppable at width %i",
    async (width) => {
      const page = journey.harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
      await submitPrompt(page, QUOTE_PROMPT);
      await expectVisible(
        page.getByText("AAPL is trading at $189.42 as of 2026-07-15T20:00:00.000Z.").first(),
        30_000,
      );
      await waitForRunIdle(page);
      const actionId = await submitPromptAndCaptureRunActionId(page, STREAM_HOLD_PROMPT);
      await page.waitForURL(/\/sessions\/[^/]+$/);
      const sessionId = sessionIdFromUrl(page);
      await waitForCondition(() => journey.answerHold.waitCount > 0, 15_000);
      const held = heldModelSettlement(journey.harness, "Stream the NVDA answer", "native_answer");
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
      journey.answerHold.release();
      expect(await settlesWithin(held!.aborted, 10_000)).toBe(true);
      // The cancel aborts a native answer stream, so the turn settles as aborted.
      const snapshot = await waitForSessionEntries(page, sessionId, hasAbortedNvdaAnswer);
      expect(hasAbortedNvdaAnswer(snapshot.entries)).toBe(true);
      expect(userMessageCount(journey.harness, sessionId)).toBe(2);
      expect(hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionId))).toBe(false);
    },
    120_000,
  );

  it("shows a failed run's model failure card without a reload when the event channel never boots", async () => {
    const page = journey.harness.page;
    // The socket opens but never sends its boot frame, as on a slow server, so
    // the page falls back to HTTP and no snapshot is pushed after the run.
    await page.routeWebSocket(/\/ws$/, () => {});
    const httpBootstrap = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/bootstrap",
    );
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
    await httpBootstrap;
    await submitPrompt(page, MODEL_FAILURE_PROMPT);
    await waitForCondition(() => {
      const sessionId = sessionIdFromUrl(page);
      return (
        sessionId !== "" &&
        assistantMessages(journey.harness.readSessionEntries(sessionId)).some(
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
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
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
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionA = sessionIdFromUrl(page);
    await waitForCondition(() => journey.answerHold.waitCount > 0, 15_000);
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionB = sessionIdFromUrl(page);
    expect(sessionB).not.toBe(sessionA);
    await waitForCondition(() => journey.answerHold.waitCount > 1, 15_000);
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
    journey.answerHold.release();
    await waitForCondition(
      () => hasCompletedNvdaAnswer(journey.harness.readSessionEntries(sessionB)),
      15_000,
    );
    await expect
      .poll(
        async () => {
          const response = await page.request.get(
            `${journey.harness.baseUrl}/api/sessions/${sessionB}/bootstrap`,
            {
              headers: { Origin: journey.harness.baseUrl },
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
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    await waitForCondition(() => journey.answerHold.waitCount > 0, 15_000);
    await startNewSession(page);
    await submitPrompt(page, STREAM_HOLD_PROMPT);
    const sessionId = sessionIdFromUrl(page);
    await waitForCondition(() => journey.answerHold.waitCount > 1, 15_000);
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
    const url = `${journey.harness.baseUrl}/api/sessions/${sessionId}/bootstrap`;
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
    journey.answerHold.release();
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
      const page = journey.harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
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
      await waitForCondition(() => journey.answerHold.waitCount > 0, 15_000);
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
      const url = `${journey.harness.baseUrl}/api/sessions/${sessionId}/bootstrap`;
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
        journey.answerHold.release();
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
});
