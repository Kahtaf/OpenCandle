import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../../../gui/shared/chat-events.js";
import { createLiveChatEventAdapter } from "../../../gui/shared/live-chat-event-adapter.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { createOpenCandleSessionCore } from "../../../src/pi/session-core.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { OPTION_QUOTE_NOTICE_TYPE } from "../../../src/runtime/quote-notice.js";
import afterHoursFixture from "../../fixtures/yahoo/options-AAPL-after-hours.json";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";
import { installDeterministicFetchGuard } from "../../helpers/deterministic-fetch-guard.js";
import { startDeterministicModelServer } from "../../helpers/deterministic-model-server.js";
import { yahooOptionsFetch } from "../../helpers/option-chain-results.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const UNDISCLOSED = `| Strike | Expiry | Premium | Delta |
| --- | --- | --- | --- |
| $210 | 2026-06-19 | $4.80 | 0.42 |
Bottom line: buy the $210 call for a $480 premium per contract. Max loss = premium. Verify with your broker before trading.`;

const AFTER_HOURS_NOTICE =
  "Options market is after hours. AAPL option prices shown are from the last regular session and are not executable now.";

interface Scenario {
  name: string;
  route: "workflow" | "agent_task";
  fixture: unknown;
  expectedNotice?: string;
  /** Send a same-symbol follow-up the model answers without fetching again. */
  followUp?: boolean;
  /** Route that follow-up to the options_screener workflow for MSFT and AAPL. */
  followUpWorkflow?: boolean;
}

const scenarios: Scenario[] = [
  {
    name: "options_screener workflow on an after-hours chain",
    route: "workflow",
    fixture: afterHoursFixture,
    expectedNotice: AFTER_HOURS_NOTICE,
  },
  { name: "options_screener workflow on a live chain", route: "workflow", fixture: regularFixture },
  {
    name: "single-turn agent task on an after-hours chain",
    route: "agent_task",
    fixture: afterHoursFixture,
    expectedNotice: AFTER_HOURS_NOTICE,
  },
  { name: "single-turn agent task on a live chain", route: "agent_task", fixture: regularFixture },
  {
    name: "same-symbol follow-up reusing an after-hours chain",
    route: "agent_task",
    fixture: afterHoursFixture,
    expectedNotice: AFTER_HOURS_NOTICE,
    followUp: true,
  },
  {
    name: "two-symbol workflow follow-up reusing an after-hours chain",
    route: "agent_task",
    fixture: afterHoursFixture,
    expectedNotice: AFTER_HOURS_NOTICE,
    followUp: true,
    followUpWorkflow: true,
  },
];

const FOLLOW_UP = "Follow-up: what about the 215 strike?";

// Wednesday 17:00 ET, the after-hours session the after-hours fixture was
// captured in. The follow-up notice restates its session from the clock.
const AFTER_HOURS_NOW = new Date("2026-05-20T21:00:00.000Z");

describe("real session non-live option quote notice", () => {
  it.each(scenarios)(
    "$name: deterministic notice, no model repair",
    { timeout: 20_000 },
    async (scenario) => {
      vi.useFakeTimers({ toFake: ["Date"], now: AFTER_HOURS_NOW });
      const home = mkdtempSync(join(tmpdir(), "oc-quote-gate-"));
      vi.stubEnv("OPENCANDLE_HOME", home);
      cache.clear();
      clearCrumbCache();
      rateLimiter.configure("yahoo", 5, 5);
      let chainCalls = 0;
      let routerCalls = 0;
      const server = await startDeterministicModelServer((request) => {
        const last = request.messages.at(-1);
        if (last?.role === "tool") return { kind: "text", text: UNDISCLOSED };
        // Rank from the chain already fetched: a second fetch would be a cache
        // read whose session is rechecked against the wall clock.
        if (
          JSON.stringify(last?.content).includes("Now rank and present") ||
          JSON.stringify(last?.content).includes("Follow-up:") ||
          (scenario.followUpWorkflow && chainCalls > 0)
        ) {
          return { kind: "text", text: UNDISCLOSED };
        }
        chainCalls += 1;
        return {
          kind: "tool_call",
          id: `chain-${chainCalls}`,
          name: "get_option_chain",
          arguments: { symbol: "AAPL" },
        };
      });
      const guard = installDeterministicFetchGuard([{ prefix: server.baseUrl, passthrough: true }]);
      const guardedFetch = globalThis.fetch;
      globalThis.fetch = yahooOptionsFetch(scenario.fixture, guardedFetch);
      let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
      try {
        const { modelRuntime } = await createTestModelRuntime();
        modelRuntime.registerProvider("quote-gate", {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "test-only",
          models: [
            {
              id: "local",
              name: "Local quote gate",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 16384,
              maxTokens: 2048,
            },
          ],
        });
        await modelRuntime.refresh({ allowNetwork: false });
        const manager = SessionManager.inMemory();
        created = await createOpenCandleSessionCore({
          cwd: process.cwd(),
          agentDir: join(home, "agent"),
          modelRuntime,
          sessionManager: manager,
          settingsManager: SettingsManager.inMemory({
            defaultProvider: "quote-gate",
            defaultModel: "local",
          }),
          askUserHandler: async () => ({ answer: null, cancelled: true }),
          toolDefinitions: getOpenCandleToolDefinitions(),
          titleCompletion: async () => "Call screen",
          routerLlmClient: {
            complete: async () =>
              JSON.stringify(
                scenario.followUpWorkflow && routerCalls++ > 0
                  ? {
                      routeKind: "workflow_dispatch",
                      workflow: "options_screener",
                      entities: {
                        symbols: ["MSFT", "AAPL"],
                        direction: "bullish",
                        dteTarget: "25_to_45_days",
                      },
                      slots: {},
                      preference_updates: [],
                      missing_required: [],
                      tool_bundles: ["core_market", "options"],
                      diagnostics: [],
                      reasoning: "Screen calls on both.",
                    }
                  : scenario.route === "workflow"
                    ? {
                        routeKind: "workflow_dispatch",
                        workflow: "options_screener",
                        entities: {
                          symbols: ["AAPL"],
                          direction: "bullish",
                          dteTarget: "25_to_45_days",
                        },
                        slots: {},
                        preference_updates: [],
                        missing_required: [],
                        tool_bundles: ["core_market", "options"],
                        diagnostics: [],
                        reasoning: "Screen calls.",
                      }
                    : {
                        routeKind: "agent_task",
                        entities: { symbols: ["AAPL"] },
                        slots: {},
                        preference_updates: [],
                        missing_required: [],
                        tool_bundles: ["core_market", "options"],
                        diagnostics: [],
                        reasoning: "Quote an option.",
                      },
              ),
          },
        });
        // The GUI's live transcript: each notice must reach it during the run,
        // not only once the run ends and persisted rows replace live ones.
        const liveEvents: ChatEvent[] = [];
        const liveAdapter = createLiveChatEventAdapter({
          runId: "run-1",
          sessionId: "session-1",
          startSeq: 1,
          emit: (event) => liveEvents.push(event),
        });
        created.session.subscribe((event) => liveAdapter.handle(event));
        await created.session.prompt("Find me a bullish AAPL call about a month out.");
        await created.waitForSettled();
        if (scenario.followUp) {
          await created.session.prompt(FOLLOW_UP);
          await created.waitForSettled();
        }
        const all = manager.getEntries();
        const validationEvents = all.filter(
          (entry) =>
            entry.type === "custom" &&
            entry.customType === "opencandle-workflow-event" &&
            (entry.data as { eventType?: string }).eventType === "output_validation_failed",
        );
        const notices = all.filter(
          (entry) =>
            entry.type === "custom_message" && entry.customType === OPTION_QUOTE_NOTICE_TYPE,
        );
        expect(chainCalls).toBe(1);
        const liveNotices = liveEvents.filter(
          (event) =>
            event.type === "custom.message" && event.customType === OPTION_QUOTE_NOTICE_TYPE,
        );
        expect(liveNotices.map((event) => (event as { content: unknown }).content)).toEqual(
          notices.map((notice) => (notice as { content: unknown }).content),
        );
        // No model repair is ever requested for quote freshness.
        expect(validationEvents).toEqual([]);
        if (scenario.followUp) {
          // The follow-up reuses the earlier chain without fetching it again,
          // so it gets its own notice, restated for the current session.
          expect(notices).toHaveLength(2);
          expect(JSON.stringify((notices[1] as { content: unknown }).content)).toContain(
            AFTER_HOURS_NOTICE,
          );
          if (scenario.followUpWorkflow) {
            // The workflow run fetched nothing; its notice comes from the
            // carried AAPL chain and names only AAPL.
            expect(JSON.stringify((notices[1] as { content: unknown }).content)).not.toContain(
              "MSFT",
            );
            expect(
              all.findLast(
                (entry) =>
                  entry.type === "custom" && entry.customType === "opencandle-workflow-complete",
              ),
            ).toMatchObject({ data: { workflow: "options_screener", status: "completed" } });
          }
        } else if (scenario.expectedNotice) {
          expect(notices).toHaveLength(1);
          const notice = notices[0] as { content: unknown; display: boolean };
          expect(JSON.stringify(notice.content)).toContain(scenario.expectedNotice);
          expect(notice.display).toBe(true);
          // The notice follows the final answer.
          const lastAssistant = all.findLastIndex(
            (entry) => entry.type === "message" && entry.message.role === "assistant",
          );
          expect(all.indexOf(notices[0])).toBeGreaterThan(lastAssistant);
        } else {
          expect(notices).toEqual([]);
        }
        if (scenario.route === "workflow") {
          expect(
            all.findLast(
              (entry) =>
                entry.type === "custom" && entry.customType === "opencandle-workflow-complete",
            ),
          ).toMatchObject({ data: { status: "completed" } });
        }
        expect(guard.unrecognizedUrls).toEqual([]);
      } finally {
        created?.session.dispose();
        globalThis.fetch = guardedFetch;
        guard.restore();
        await server.stop();
        vi.unstubAllEnvs();
        vi.useRealTimers();
        cache.clear();
        clearCrumbCache();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

// An options question whose first answer is a silent context overflow: Pi
// compacts, OpenCandle retries once, and the notice must follow the retried
// answer rather than reach the model as the retry's last message.
describe("real session option quote notice after an overflow retry", () => {
  it("posts the answer first and the notice once, after it", { timeout: 30_000 }, async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: AFTER_HOURS_NOW });
    const home = mkdtempSync(join(tmpdir(), "oc-quote-overflow-"));
    vi.stubEnv("OPENCANDLE_HOME", home);
    cache.clear();
    clearCrumbCache();
    rateLimiter.configure("yahoo", 5, 5);
    const SETUP_ANSWER = "Diversification spreads risk across many holdings. ".repeat(40).trim();
    const answerRequests: string[] = [];
    let modelRequests = 0;
    const server = await startDeterministicModelServer((request) => {
      const flat = JSON.stringify(request.messages);
      if (flat.includes("context summarization assistant")) {
        return { kind: "text", text: "## Goal\nThe user asked about diversification." };
      }
      modelRequests += 1;
      // 1: the earlier question, so compaction has a turn to summarize.
      if (modelRequests === 1) return { kind: "text", text: SETUP_ANSWER, promptTokens: 500 };
      if (modelRequests === 2) {
        return {
          kind: "tool_call",
          id: "chain-1",
          name: "get_option_chain",
          arguments: { symbol: "AAPL" },
        };
      }
      answerRequests.push(JSON.stringify(request.messages.at(-1)));
      // 3: a silent overflow, an empty STOP over the 16384-token window.
      if (modelRequests === 3) return { kind: "text", text: "", promptTokens: 20_000 };
      return { kind: "text", text: UNDISCLOSED };
    });
    const guard = installDeterministicFetchGuard([{ prefix: server.baseUrl, passthrough: true }]);
    const guardedFetch = globalThis.fetch;
    globalThis.fetch = yahooOptionsFetch(afterHoursFixture, guardedFetch);
    let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
    try {
      const { modelRuntime } = await createTestModelRuntime();
      modelRuntime.registerProvider("quote-gate", {
        api: "openai-completions",
        baseUrl: server.baseUrl,
        apiKey: "test-only",
        models: [
          {
            id: "local",
            name: "Local quote gate",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 16384,
            maxTokens: 2048,
          },
        ],
      });
      await modelRuntime.refresh({ allowNetwork: false });
      const manager = SessionManager.inMemory();
      created = await createOpenCandleSessionCore({
        cwd: process.cwd(),
        agentDir: join(home, "agent"),
        modelRuntime,
        sessionManager: manager,
        settingsManager: SettingsManager.inMemory({
          defaultProvider: "quote-gate",
          defaultModel: "local",
          retry: { enabled: false },
          compaction: { enabled: true, keepRecentTokens: 200, reserveTokens: 128 },
        }),
        askUserHandler: async () => ({ answer: null, cancelled: true }),
        toolDefinitions: getOpenCandleToolDefinitions(),
        titleCompletion: async () => "Call screen",
        routerLlmClient: {
          complete: async () =>
            JSON.stringify({
              routeKind: "agent_task",
              entities: { symbols: ["AAPL"] },
              slots: {},
              preference_updates: [],
              missing_required: [],
              tool_bundles: ["core_market", "options"],
              diagnostics: [],
              reasoning: "Quote an option.",
            }),
        },
      });
      const events: string[] = [];
      created.session.subscribe((event) => {
        if (event.type === "compaction_end") events.push(`${event.type}:${event.reason}`);
      });
      await created.session.prompt("Explain diversification first.");
      await created.waitForSettled();
      await created.session.prompt("Find me a bullish AAPL call about a month out.");
      await created.waitForSettled();

      expect(events).toEqual(["compaction_end:overflow"]);
      expect(answerRequests).toHaveLength(2);
      // The retry is not asked to answer the notice.
      expect(answerRequests[1]).not.toContain("not executable now");
      const all = manager.getEntries();
      const notices = all.filter(
        (entry) => entry.type === "custom_message" && entry.customType === OPTION_QUOTE_NOTICE_TYPE,
      );
      expect(notices).toHaveLength(1);
      expect(JSON.stringify((notices[0] as { content: unknown }).content)).toContain(
        AFTER_HOURS_NOTICE,
      );
      const answer = all.findLastIndex(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          JSON.stringify(entry.message.content).includes("Bottom line"),
      );
      expect(answer).toBeGreaterThan(-1);
      expect(all.indexOf(notices[0])).toBeGreaterThan(answer);
      expect(guard.unrecognizedUrls).toEqual([]);
    } finally {
      created?.session.dispose();
      globalThis.fetch = guardedFetch;
      guard.restore();
      await server.stop();
      vi.unstubAllEnvs();
      vi.useRealTimers();
      cache.clear();
      clearCrumbCache();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
