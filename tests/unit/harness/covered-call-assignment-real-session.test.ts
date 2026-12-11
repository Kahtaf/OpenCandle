import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { createOpenCandleSessionCore } from "../../../src/pi/session-core.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { ASSIGNMENT_NOTICE_TYPE } from "../../../src/workflows/option-recommendation.js";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";
import { installDeterministicFetchGuard } from "../../helpers/deterministic-fetch-guard.js";
import { startDeterministicModelServer } from "../../helpers/deterministic-model-server.js";
import { yahooOptionsFetch } from "../../helpers/option-chain-results.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

// Wednesday 11:00 ET, inside the regular session the fixture was captured in,
// so the chain is live and no quote notice is owed.
const REGULAR_NOW = new Date("2026-05-20T15:00:00.000Z");

/** An answer recommending the fixture's 200 call, whose bid is 46.75, without naming any loss. */
function answer(strike: number): string {
  return `Sell the ${strike} call for premium income.
| Role | Underlying | Type | Strike | Expiry |
| --- | --- | --- | --- | --- |
| Primary | AAPL | call | ${strike} | 2026-06-19 |`;
}

/** Runs one real covered-call workflow turn with the given stated basis and recommended strike. */
async function runCoveredCall(
  costBasis: number,
  strike: number,
  slots: Record<string, unknown> = {},
  statedBasis = `$${costBasis}`,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: REGULAR_NOW });
  const home = mkdtempSync(join(tmpdir(), "oc-covered-call-"));
  vi.stubEnv("OPENCANDLE_HOME", home);
  cache.clear();
  clearCrumbCache();
  rateLimiter.configure("yahoo", 5, 5);
  let chainCalls = 0;
  const server = await startDeterministicModelServer((request) => {
    const last = request.messages.at(-1);
    if (last?.role === "tool") return { kind: "text", text: "Fetched the chain." };
    if (JSON.stringify(last?.content).includes("Now rank and present")) {
      return { kind: "text", text: answer(strike) };
    }
    chainCalls += 1;
    return {
      kind: "tool_call",
      id: `chain-${chainCalls}`,
      name: "get_option_chain",
      arguments: { symbol: "AAPL", expiration: "2026-06-19", type: "call" },
    };
  });
  const guard = installDeterministicFetchGuard([{ prefix: server.baseUrl, passthrough: true }]);
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = yahooOptionsFetch(regularFixture, guardedFetch);
  let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
  try {
    const { modelRuntime } = await createTestModelRuntime();
    modelRuntime.registerProvider("covered-call", {
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "test-only",
      models: [
        {
          id: "local",
          name: "Local covered call",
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
        defaultProvider: "covered-call",
        defaultModel: "local",
      }),
      askUserHandler: async () => ({ answer: null, cancelled: true }),
      toolDefinitions: getOpenCandleToolDefinitions(),
      titleCompletion: async () => "Covered call",
      routerLlmClient: {
        complete: async () =>
          JSON.stringify({
            routeKind: "workflow_dispatch",
            workflow: "options_screener",
            entities: {
              symbols: ["AAPL"],
              optionStrategy: "covered_call",
              costBasis,
              // The router cites the user's words for a basis (#248).
              costBasisSource: {
                turn: 0,
                span: `my cost basis is ${statedBasis}`,
                kind: "per_share",
              },
              direction: "neutral",
              dteTarget: "25_to_45_days",
            },
            slots,
            preference_updates: [],
            missing_required: [],
            tool_bundles: ["core_market", "options"],
            diagnostics: [],
            reasoning: "Sell calls against an owned position.",
          }),
      },
    });
    await created.session.prompt(
      `I own 100 shares of AAPL and my cost basis is ${statedBasis}. Which covered call should I sell?`,
    );
    await created.waitForSettled();
    const all = manager.getEntries();
    expect(guard.unrecognizedUrls).toEqual([]);
    expect(
      all.findLast(
        (entry) => entry.type === "custom" && entry.customType === "opencandle-workflow-complete",
      ),
    ).toMatchObject({ data: { workflow: "options_screener", status: "completed" } });
    return all;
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
}

function notices(entries: Awaited<ReturnType<typeof runCoveredCall>>) {
  return entries.filter(
    (entry) => entry.type === "custom_message" && entry.customType === ASSIGNMENT_NOTICE_TYPE,
  ) as Array<{ content: unknown; display: boolean }>;
}

describe("real covered-call workflow assignment notice", () => {
  it("flags the per-share loss when the recommended strike is below the stated basis", {
    timeout: 20_000,
  }, async () => {
    const entries = await runCoveredCall(260, 200);

    const shown = notices(entries);
    expect(shown).toHaveLength(1);
    expect(shown[0].display).toBe(true);
    // 200 + 46.75 bid = 246.75 per share against a 260 basis.
    expect(JSON.stringify(shown[0].content)).toContain(
      "If assigned, you sell at $200.00 plus the $46.75 premium (bid), $246.75 per share: a realized loss of $13.25 per share against your basis.",
    );
    const lastAssistant = entries.findLastIndex(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    expect(entries.indexOf(shown[0] as never)).toBeGreaterThan(lastAssistant);
  });

  it("shows no notice when the recommended strike is above the basis", {
    timeout: 20_000,
  }, async () => {
    expect(notices(await runCoveredCall(190, 200))).toEqual([]);
  });

  it("shows no notice when the router's entity and slot bases disagree", {
    timeout: 20_000,
  }, async () => {
    // A $26,000 position total for 100 shares: the entity kept 26000 while the
    // router's slot read it as 260 per share, so the per-share basis is unknown.
    const entries = await runCoveredCall(
      26_000,
      200,
      { cost_basis: { value: 260, source: "user", confidence: "high" } },
      "$26,000",
    );
    expect(notices(entries)).toEqual([]);
  });

  it("still flags the loss when the router's slot agrees with the per-share basis", {
    timeout: 20_000,
  }, async () => {
    const entries = await runCoveredCall(260, 200, {
      cost_basis: { value: 260, source: "user", confidence: "high" },
    });
    expect(JSON.stringify(notices(entries)[0]?.content)).toContain(
      "a realized loss of $13.25 per share against your basis.",
    );
  });
});
