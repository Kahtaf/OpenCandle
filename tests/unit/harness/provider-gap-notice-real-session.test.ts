import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type SessionEntry,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { sessionEntriesToChatEvents } from "../../../gui/server/chat-event-adapter.js";
import type { ChatEvent } from "../../../gui/shared/chat-events.js";
import { createLiveChatEventAdapter } from "../../../gui/shared/live-chat-event-adapter.js";
import { loadConfig } from "../../../src/config.js";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { createOpenCandleSessionCore } from "../../../src/pi/session-core.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { EVIDENCE_GAP_NOTICE_TYPE } from "../../../src/runtime/evidence-gap-notice.js";
import {
  PROVIDER_OUTCOMES_TYPE,
  providerGapNoticeForTurn,
} from "../../../src/runtime/provider-outcomes.js";
import avQuoteFixture from "../../fixtures/alphavantage/AAPL-global-quote.json";
import invalidQuoteFixture from "../../fixtures/yahoo/XXFAKEXX-quote.json";
import { installDeterministicFetchGuard } from "../../helpers/deterministic-fetch-guard.js";
import { startDeterministicModelServer } from "../../helpers/deterministic-model-server.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

// User contract: when a tool call ends with no data because a provider was
// rate limited or unavailable, the turn ends with one visible evidence-gap
// notice built from the recorded provider outcomes, whatever the model wrote.
// A mistyped symbol, a fallback-served call, an earlier turn's failure, and a
// workflow (which owns its notice) get none.

const COINS = ["bitcoin", "ethereum", "solana", "ripple", "cardano", "dogecoin", "polkadot"];
const CRYPTO_ANSWER = "BTC is $97,000 per CoinGecko aggregator feeds.";
const COINGECKO_NOTICE =
  "Evidence gap: CoinGecko returned no data for 8 requests this turn (rate limited), so no figure for those requests came from CoinGecko.";

type Call = { name: string; arguments: Record<string, unknown> };

interface Scenario {
  name: string;
  prompt: string;
  route: Record<string, unknown>;
  /** Tool calls the scripted model makes, one per response, before answering. */
  calls: Call[];
  answer: string;
  /** Fake upstream responses; undefined falls through to the fetch guard. */
  upstream: (url: string) => Response | undefined;
  env?: Record<string, string>;
  followUp?: string;
  expectedNotices: string[];
  expectedLogEntries: { served: boolean }[];
}

const tooManyRequests = () => new Response("{}", { status: 429, headers: { "Retry-After": "0" } });

const agentTask = (symbols: string[]) => ({
  routeKind: "agent_task",
  workflow: "general_finance_qa",
  entities: { symbols },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market"],
  diagnostics: [],
  reasoning: "Quote it.",
});

const coingecko429 = (url: string) =>
  url.startsWith("https://api.coingecko.com/") ? tooManyRequests() : undefined;

const cryptoCalls: Call[] = [...COINS, "avalanche-2"].map((id) => ({
  name: "get_crypto_price",
  arguments: { id },
}));

const scenarios: Scenario[] = [
  {
    name: "every CoinGecko price call rate limited",
    prompt: "Quote prices for BTC, ETH, SOL, XRP, ADA, DOGE, DOT and AVAX now.",
    route: agentTask([]),
    calls: cryptoCalls,
    answer: CRYPTO_ANSWER,
    upstream: coingecko429,
    followUp: "Thanks, that is all.",
    expectedNotices: [COINGECKO_NOTICE],
    expectedLogEntries: Array.from({ length: 8 }, () => ({ served: false })),
  },
  {
    name: "a mistyped symbol is not a provider failure",
    prompt: "Quote XXFAKEXX now.",
    route: agentTask([]),
    calls: [{ name: "get_stock_quote", arguments: { symbol: "XXFAKEXX" } }],
    answer: "XXFAKEXX is not a valid symbol.",
    upstream: (url) =>
      url.startsWith("https://query1.finance.yahoo.com/v8/finance/chart/XXFAKEXX")
        ? Response.json(invalidQuoteFixture)
        : undefined,
    expectedNotices: [],
    expectedLogEntries: [],
  },
  {
    name: "a fallback provider served the call",
    prompt: "Quote AAPL now.",
    route: agentTask([]),
    calls: [{ name: "get_stock_quote", arguments: { symbol: "AAPL" } }],
    answer: "AAPL is quoted from Alpha Vantage.",
    env: { ALPHA_VANTAGE_API_KEY: "av-test-only" },
    upstream: (url) =>
      url.startsWith("https://query1.finance.yahoo.com/")
        ? tooManyRequests()
        : url.startsWith("https://www.alphavantage.co/query")
          ? Response.json(avQuoteFixture)
          : undefined,
    expectedNotices: [],
    expectedLogEntries: [{ served: true }],
  },
];

async function runScenario(scenario: Scenario) {
  const home = mkdtempSync(join(tmpdir(), "oc-provider-gap-"));
  vi.stubEnv("OPENCANDLE_HOME", home);
  for (const [key, value] of Object.entries(scenario.env ?? {})) vi.stubEnv(key, value);
  // Re-read config so this scenario's provider keys apply.
  loadConfig();
  cache.clear();
  clearCrumbCache();
  rateLimiter.configure("coingecko", 20, 20);
  rateLimiter.configure("yahoo", 20, 20);
  rateLimiter.configure("alphavantage", 20, 20);
  let issued = 0;
  const server = await startDeterministicModelServer((request) => {
    const last = request.messages.at(-1);
    const call = scenario.calls[issued];
    if (call && (issued === 0 ? last?.role !== "tool" : last?.role === "tool")) {
      issued += 1;
      return { kind: "tool_call", id: `call-${issued}`, ...call };
    }
    return { kind: "text", text: scenario.answer };
  });
  const guard = installDeterministicFetchGuard([{ prefix: server.baseUrl, passthrough: true }]);
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return scenario.upstream(url) ?? guardedFetch(input, init);
  }) as typeof fetch;
  let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
  try {
    const { modelRuntime } = await createTestModelRuntime();
    modelRuntime.registerProvider("provider-gap", {
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "test-only",
      models: [
        {
          id: "local",
          name: "Local provider gap",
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
        defaultProvider: "provider-gap",
        defaultModel: "local",
      }),
      askUserHandler: async () => ({ answer: null, cancelled: true }),
      toolDefinitions: getOpenCandleToolDefinitions(),
      titleCompletion: async () => "Provider gap",
      routerLlmClient: { complete: async () => JSON.stringify(scenario.route) },
    });
    const liveEvents: ChatEvent[] = [];
    const liveAdapter = createLiveChatEventAdapter({
      runId: "run-1",
      sessionId: "session-1",
      startSeq: 1,
      emit: (event) => liveEvents.push(event),
    });
    created.session.subscribe((event) => liveAdapter.handle(event));
    await created.session.prompt(scenario.prompt);
    await created.waitForSettled();
    const afterFirstTurn = manager.getBranch();
    if (scenario.followUp) {
      await created.session.prompt(scenario.followUp);
      await created.waitForSettled();
    }
    return {
      issued,
      entries: manager.getEntries(),
      afterFirstTurn,
      liveEvents,
      unrecognizedUrls: guard.unrecognizedUrls,
    };
  } finally {
    created?.session.dispose();
    globalThis.fetch = guardedFetch;
    guard.restore();
    await server.stop();
    vi.unstubAllEnvs();
    loadConfig();
    cache.clear();
    clearCrumbCache();
    rmSync(home, { recursive: true, force: true });
  }
}

const noticeText = (entry: SessionEntry) =>
  ((entry as { content: Array<{ text: string }> }).content ?? []).map((part) => part.text).join("");

describe("real session provider evidence-gap notice", () => {
  it.each(scenarios)("$name", { timeout: 30_000 }, async (scenario) => {
    const run = await runScenario(scenario);
    expect(run.issued).toBe(scenario.calls.length);

    const logEntries = run.entries.filter(
      (entry) => entry.type === "custom" && entry.customType === PROVIDER_OUTCOMES_TYPE,
    );
    expect(
      logEntries.map((entry) => ({ served: (entry as { data: { served: boolean } }).data.served })),
    ).toEqual(scenario.expectedLogEntries);

    const notices = run.entries.filter(
      (entry) => entry.type === "custom_message" && entry.customType === EVIDENCE_GAP_NOTICE_TYPE,
    );
    // Exactly the expected notices, across both turns when there is a follow-up.
    expect(notices.map(noticeText)).toEqual(scenario.expectedNotices);
    for (const notice of notices) {
      expect((notice as { display?: boolean }).display).toBe(true);
    }
    // A reload that settles again owes nothing more for that turn.
    expect(providerGapNoticeForTurn(run.afterFirstTurn)).toBeUndefined();

    // The live GUI transcript gets the notice during the run.
    const liveNotices = run.liveEvents.filter(
      (event) => event.type === "custom.message" && event.customType === EVIDENCE_GAP_NOTICE_TYPE,
    );
    expect(liveNotices).toHaveLength(scenario.expectedNotices.length);

    // A reloaded GUI shows the answer once, the notice once, and never the
    // internal outcome log.
    const reloaded = sessionEntriesToChatEvents(run.entries, { sessionId: "s1", startSeq: 1 });
    const replayedNotices = reloaded.filter(
      (event) => event.type === "custom.message" && event.customType === EVIDENCE_GAP_NOTICE_TYPE,
    );
    expect(replayedNotices.map((event) => JSON.stringify(event))).toHaveLength(
      scenario.expectedNotices.length,
    );
    expect(JSON.stringify(reloaded)).not.toContain(PROVIDER_OUTCOMES_TYPE);
    const answers = reloaded.filter(
      (event) =>
        event.type === "message.completed" && JSON.stringify(event).includes(scenario.answer),
    );
    expect(answers).toHaveLength(scenario.followUp ? 2 : 1);

    expect(run.unrecognizedUrls).toEqual([]);
  });
});

describe("real session provider evidence-gap notice in a workflow", () => {
  it("leaves the notice to the workflow, so it is never doubled", { timeout: 30_000 }, async () => {
    const run = await runScenario({
      name: "options_screener with Yahoo rate limited",
      prompt: "Find me a bullish AAPL call about a month out.",
      route: {
        routeKind: "workflow_dispatch",
        workflow: "options_screener",
        entities: { symbols: ["AAPL"], direction: "bullish", dteTarget: "25_to_45_days" },
        slots: {},
        preference_updates: [],
        missing_required: [],
        tool_bundles: ["core_market", "options"],
        diagnostics: [],
        reasoning: "Screen calls.",
      },
      calls: [{ name: "get_option_chain", arguments: { symbol: "AAPL" } }],
      answer: "No chain was available, so no call can be ranked.",
      upstream: (url) =>
        /^https:\/\/[a-z0-9.]*yahoo\.com\//.test(url) ? tooManyRequests() : undefined,
      expectedNotices: [],
      expectedLogEntries: [],
    });
    expect(run.issued).toBe(1);
    // The failed chain call was logged...
    expect(
      run.entries.filter(
        (entry) => entry.type === "custom" && entry.customType === PROVIDER_OUTCOMES_TYPE,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      run.entries.findLast(
        (entry) => entry.type === "custom" && entry.customType === "opencandle-workflow-complete",
      ),
    ).toBeDefined();
    // ...but the free-form notice never fires inside a workflow run.
    const notices = run.entries
      .filter(
        (entry) => entry.type === "custom_message" && entry.customType === EVIDENCE_GAP_NOTICE_TYPE,
      )
      .map(noticeText);
    expect(notices.filter((text) => text.includes("returned no data for"))).toEqual([]);
    expect(notices.length).toBeLessThanOrEqual(1);
    expect(run.unrecognizedUrls).toEqual([]);
  });
});
