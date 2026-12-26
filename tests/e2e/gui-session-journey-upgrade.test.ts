import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  expectVisible,
  openSession,
  submitPrompt,
  waitForRunIdle,
} from "../support/gui-journey/journey-actions.js";
import {
  type GuiJourneyHarness,
  startGuiJourneyHarness,
} from "../support/gui-journey/journey-harness.js";
import { createHoldGate, createJourneyModelScript } from "../support/gui-journey/journey-model.js";
import { installSavedHome, missingSavedRows } from "../support/gui-journey/saved-home.js";

const SERVED_MODEL = "gpt-6-luna";
const FOLLOW_UP = "What is AAPL trading at?";

/** A person who used 0.15.1 starts today's GUI on the home it left behind. */
describe("GUI session journey: upgrade from 0.15.1", () => {
  let harness: GuiJourneyHarness;

  beforeAll(async () => {
    harness = await startGuiJourneyHarness({
      modelScript: createJourneyModelScript({
        routerHold: createHoldGate(),
        answerHold: createHoldGate(),
        compareHold: createHoldGate(),
        compareHoldActive: () => false,
      }),
      providerId: "openai",
      modelId: SERVED_MODEL,
      prepareHome(home) {
        installSavedHome(home);
        mkdirSync(join(home.agentDir, "extensions"));
        writeFileSync(
          join(home.agentDir, "extensions", "broken-add-on.ts"),
          'throw new Error("broken on purpose");\n',
        );
      },
    });
  });

  afterAll(async () => {
    await harness?.stop();
  });

  it("opens saved chats, keeps saved data and names what changed", async () => {
    const { page } = harness;
    await page.goto(harness.baseUrl, { waitUntil: "networkidle" });
    // The add-on that cannot load is named once, not left silent.
    await expectVisible(page.getByText(/broken-add-on\.ts.*broken on purpose/).first());

    await openSession(page, "Apple quote and history");
    await expectVisible(page.getByText("Quote and history for Apple").first());
    // A tool result 0.15.1 saved still renders as its card.
    await page
      .getByRole("button", { name: /\d steps$/ })
      .first()
      .click();
    await expectVisible(page.getByLabel("Tool run timeline").getByText("$345.67").first());

    await openSession(page, "Greeting");
    await expectVisible(page.getByText("Say hello from the o4-mini chat").first());
    await expectVisible(
      page.getByText(
        `This chat's model openai/o4-mini is no longer available. Using openai/${SERVED_MODEL} instead.`,
      ),
    );
    expect(missingSavedRows(join(harness.openCandleHome, "state.db"))).toEqual([]);

    // The old chat still answers, on the same provider, without the tool that was turned off.
    await submitPrompt(page, FOLLOW_UP);
    await expectVisible(page.getByText("AAPL is trading at $189.42").first(), 30_000);
    await waitForRunIdle(page);
    const offered = harness.modelServer.requests
      .map((request) => JSON.stringify(request.tools ?? []))
      .filter((tools) => tools.includes('"get_stock_quote"'));
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.filter((tools) => tools.includes('"get_reddit_sentiment"'))).toEqual([]);
  });

  it("says in Settings that the saved default model is gone, until one is chosen", async () => {
    const { page } = harness;
    await page.goto(`${harness.baseUrl}/settings`, { waitUntil: "networkidle" });
    const notice = page.locator('[data-slot="default-model-notice"]');
    await expectVisible(notice);
    await expect(notice.textContent()).resolves.toContain("openai/o4-mini");
    await page.getByLabel("Default model").selectOption({ label: `openai/${SERVED_MODEL}` });
    await notice.waitFor({ state: "detached" });
  });
});
