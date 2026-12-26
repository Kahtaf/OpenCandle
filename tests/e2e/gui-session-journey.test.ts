import type { Page } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  expectVisible,
  openSession,
  readPreferences,
  sessionIdFromUrl,
  startNewSession,
  submitPrompt,
  userMessageCount,
  waitForCondition,
  waitForRunIdle,
} from "../support/gui-journey/journey-actions.js";
import {
  type GuiJourneyHarness,
  startGuiJourneyHarness,
} from "../support/gui-journey/journey-harness.js";
import {
  ASK_USER_PROMPT,
  createHoldGate,
  createJourneyModelScript,
  OVERFLOW_ANSWER,
  OVERFLOW_PROMPT,
  OVERFLOW_SETUP_PROMPT,
  PREFERENCE_PROMPT,
  QUOTE_PROMPT,
  SECOND_PROMPT,
} from "../support/gui-journey/journey-model.js";
import { useSessionJourney } from "../support/gui-journey/session-journey.js";

describe("GUI session journey", () => {
  const journey = useSessionJourney();

  it("delivers a real tool result to the model and persists the answer across reload", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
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
      journey.harness.modelServer.requests.some((request) =>
        request.messages.some(
          (message) => message.role === "tool" && JSON.stringify(message).includes("189.42"),
        ),
      ),
    ).toBe(true);

    const sessionId = sessionIdFromUrl(page);
    expect(sessionId).toBeTruthy();
    const entries = journey.harness.readSessionEntries(sessionId);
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
    expect(userMessageCount(journey.harness, sessionId)).toBe(1);

    const transcript = JSON.stringify(entries);
    expect(transcript).toContain("get_stock_quote");
    expect(transcript).toContain("189.42");
    expect(transcript).toContain("2026-07-15T20:00:00.000Z");
    expect(transcript).not.toContain("test-gui-journey-key");
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
    expect(journey.harness.browserGuard.unexpected).toEqual([]);
  }, 90_000);

  it("keeps two sessions isolated when switching back and forth", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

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
    expect(userMessageCount(journey.harness, msftSessionId)).toBe(1);
    expect(userMessageCount(journey.harness, aaplSessionId)).toBe(1);
  }, 90_000);

  it("lists a new chat at once, and after deleting it while open the next message starts another", async () => {
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, QUOTE_PROMPT);
    await waitForRunIdle(page);
    const deleted = sessionIdFromUrl(page);
    const row = page.getByRole("button", { name: "AAPL quote journey", exact: true });
    await expectVisible(row, 5_000);

    page.once("dialog", (dialog) => void dialog.accept());
    await row.hover();
    await page.getByRole("button", { name: "Session options for AAPL quote journey" }).click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await row.waitFor({ state: "detached" });

    await submitPrompt(page, SECOND_PROMPT);
    await expectVisible(page.getByText("MSFT is trading at $512.34").first(), 30_000);
    await waitForRunIdle(page);
    expect(sessionIdFromUrl(page)).not.toBe(deleted);
    await expectVisible(page.getByRole("button", { name: "MSFT quote journey", exact: true }));
    expect(journey.harness.readSessionEntries(deleted)).toEqual([]);
  }, 120_000);

  it("persists a watchlist item and a learned preference across reopen", async () => {
    const page = journey.harness.page;
    await page.goto(`${journey.harness.baseUrl}/watchlists`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Add ticker" }).first().click();
    await page.getByRole("combobox", { name: "Search ticker or company" }).fill("AAPL");
    const option = page.getByRole("option", { name: /AAPL/ }).first();
    await expectVisible(option, 20_000);
    await option.click();
    await expectVisible(page.getByText("Selected AAPL").first(), 20_000);
    await page.getByRole("button", { name: "Close panel" }).click();

    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
    await submitPrompt(page, PREFERENCE_PROMPT);
    await waitForRunIdle(page);
    const preferences = await readPreferences(page);
    expect(JSON.stringify(preferences)).toContain("risk_profile");
    expect(JSON.stringify(preferences)).toContain("aggressive");

    // Reopen both surfaces: the watchlist row and the learned preference persist.
    await page.goto(`${journey.harness.baseUrl}/watchlists`, { waitUntil: "networkidle" });
    await expectVisible(page.getByText("AAPL").first(), 20_000);
    await page.reload({ waitUntil: "networkidle" });
    await expectVisible(page.getByText("AAPL").first(), 20_000);
    const reopenedPreferences = await readPreferences(page);
    expect(JSON.stringify(reopenedPreferences)).toContain("aggressive");
    expect(journey.harness.unexpectedServerRequests()).toEqual([]);
  }, 90_000);

  it.each([1280, 390])(
    "continues an ask_user clarification in the real composer at width %i",
    async (width) => {
      const page = journey.harness.page;
      await page.setViewportSize({ width, height: 844 });
      await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });
      await submitPrompt(page, ASK_USER_PROMPT);
      await expectVisible(page.getByText("Which horizon should the plan target?").first(), 30_000);
      await page.getByRole("button", { name: "1 year" }).click();
      await expectVisible(page.getByText(/Plan for a 1 year horizon/).first(), 30_000);
      await waitForRunIdle(page);

      // The ask_user answer reached the model as a tool result.
      expect(
        journey.harness.modelServer.requests.some((request) =>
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
    const page = journey.harness.page;
    await page.goto(journey.harness.baseUrl, { waitUntil: "networkidle" });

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
      journey.harness.modelServer.requests.some((request) =>
        request.messages.some(
          (message) => message.role === "tool" && JSON.stringify(message).includes("User answered"),
        ),
      ),
    ).toBe(true);
    expect(sessionIdFromUrl(page)).toBe(reopenedSessionId);
  }, 120_000);
});

describe("GUI session journey: silent context overflow", () => {
  const EMPTY_REPLY_CARD = "Model response ended without visible text or tool calls.";
  let harness: GuiJourneyHarness;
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
