import type { Locator, Page, Response as PlaywrightResponse } from "playwright-core";
import { expect } from "vitest";
import type { GuiJourneyHarness } from "./journey-harness.js";

/** Page actions and session assertions shared by the GUI session journey files. */

/** Distinct model ids the fixture model server saw since `from`. */
export function requestModels(harness: GuiJourneyHarness, from: number): string[] {
  return [...new Set(harness.modelServer.requests.slice(from).map((request) => request.model))];
}

export function lastAssistantModel(entries: readonly unknown[]): unknown {
  const assistants = entries.filter(
    (entry) => isRecord(entry) && isRecord(entry.message) && entry.message.role === "assistant",
  ) as Array<{ message: { model?: unknown } }>;
  return assistants.at(-1)?.message.model;
}

export async function expectModelPicker(page: Page, modelId: string): Promise<void> {
  await expectVisible(page.getByRole("button", { name: modelId, exact: true }), 15_000);
}

export async function pickModel(page: Page, fromModelId: string, toModelId: string): Promise<void> {
  await page.getByRole("button", { name: fromModelId, exact: true }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${toModelId}\\b`) }).click();
  await expectModelPicker(page, toModelId);
}

/** The session-busy rejection never reaches the user as an error. */
export async function expectNoBusyError(page: Page): Promise<void> {
  await expect(page.getByText("OpenCandle is still working").count()).resolves.toBe(0);
  await expect(page.getByText("Session already has an active run").count()).resolves.toBe(0);
}

/** A stopped turn shows the neutral Stopped marker with Retry, never a model failure. */
export async function expectStoppedTurn(page: Page): Promise<void> {
  await expectVisible(page.getByText("Stopped", { exact: true }).first(), 30_000);
  await expectVisible(page.getByRole("button", { name: "Retry" }).first(), 15_000);
  await expect(page.getByText("Model connection failed").count()).resolves.toBe(0);
  await expect(page.getByRole("button", { name: "Fix model key" }).count()).resolves.toBe(0);
}

export async function submitPrompt(page: Page, text: string): Promise<void> {
  await page.getByLabel("Message OpenCandle").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The `activeRun` of every session snapshot the page receives, in order, per session. */
export function watchSessionSnapshotRuns(page: Page): Map<string, unknown[]> {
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
export async function recordComposerLabels(page: Page): Promise<void> {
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

export async function composerLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as ComposerLabelWindow).__composerLabels ?? []);
}

export async function waitForRunIdle(page: Page): Promise<void> {
  await expectVisible(page.getByRole("button", { name: "Send message" }), 90_000);
}

export async function openSession(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).click();
  await expectVisible(page.getByLabel("Message OpenCandle"), 15_000);
}

/** Creates a fresh session and waits for the composer to settle before prompting. */
export async function startNewSession(page: Page): Promise<void> {
  const before = sessionIdFromUrl(page);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await waitForCondition(() => {
    const current = sessionIdFromUrl(page);
    return current !== "" && current !== before;
  }, 15_000);
  await expectVisible(page.getByLabel("Message OpenCandle"), 15_000);
}

export function sessionIdFromUrl(page: Page): string {
  const match = page.url().match(/\/sessions\/([^/?#]+)/);
  return match?.[1] ?? "";
}

export function userMessageCount(harness: GuiJourneyHarness, sessionId: string): number {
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

export async function readPreferences(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const response = await fetch("/api/preferences");
    return response.json();
  });
}

export async function expectVisible(locator: Locator, timeout = 10_000): Promise<void> {
  await locator.waitFor({ state: "visible", timeout });
  await expect(locator.isVisible()).resolves.toBe(true);
}

export async function waitForCondition(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for condition");
}

/** Bounded wait that returns whether the predicate became true (no throw). */
export async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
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
export function heldModelSettlement(
  harness: GuiJourneyHarness,
  needle: string,
  kind: HeldStreamKind,
) {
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
export function nvdaQuoteRequests(harness: GuiJourneyHarness): number {
  return harness.aux.requests.filter((request) =>
    request.path.includes("/fixture/yahoo/v8/finance/chart/NVDA"),
  ).length;
}

/** Model requests that carried the real NVDA quote tool result back to the model. */
export function nvdaToolResultRequests(harness: GuiJourneyHarness): number {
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

export function runCancelPath(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/run-cancel`;
}

/**
 * Presses the explicit Stop control and validates the finalized authenticated
 * cancel contract end to end:
 *   POST /api/sessions/<encoded sessionId>/run-cancel
 *   body { sessionId, actionId: "stop-…", targetActionId: <chat run action id> }
 *   success { ok: true, cancelled: true, duplicate: false }
 */
export async function stopAndAwaitCancelAccepted(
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
export async function postRunCancel(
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
export async function postChatRun(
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
export async function submitPromptAndCaptureRunActionId(page: Page, text: string): Promise<string> {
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
export async function settlesWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

/** Live server session state for a session (what the reopened transcript renders). */
export async function fetchSessionSnapshot(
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
export async function waitForSessionEntries(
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
export function hasCompletedNvdaAnswer(entries: readonly unknown[]): boolean {
  return assistantMessages(entries).some((message) => {
    if (message.stopReason === "aborted" || message.stopReason === "error") return false;
    const text = messageContentText(message.content);
    return text.includes("NVDA is trading at") || text.includes("$185.25");
  });
}

/** True for a completed assistant answer containing `text`. */
export function hasCompletedAnswer(entries: readonly unknown[], text: string): boolean {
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
export function hasAbortedNvdaAnswer(entries: readonly unknown[]): boolean {
  return assistantMessages(entries).some((message) => {
    if (message.stopReason !== "aborted") return false;
    const text = messageContentText(message.content);
    return text.includes("NVDA is trading at") || text.includes("$185.25");
  });
}

export function assistantMessages(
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

export function messageContentText(content: unknown): string {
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
export function findRunCancelledMarker(entries: readonly unknown[], expectedText: string): unknown {
  return entries.find((entry) => {
    if (!isRecord(entry) || entry.type !== "custom") return false;
    if (entry.customType !== "opencandle-run-cancelled") return false;
    return isRecord(entry.data) && entry.data.text === expectedText;
  });
}

/** Bounded poll for the documented no-active/stale run-cancel acknowledgement. */
export async function waitForRunCancelReason(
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
