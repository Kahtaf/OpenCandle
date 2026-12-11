import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cache } from "../../../src/infra/cache.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { createOpenCandleSessionCore } from "../../../src/pi/session-core.js";
import { getOpenCandleToolDefinitions } from "../../../src/pi/tool-adapter.js";
import { clearCrumbCache } from "../../../src/providers/yahoo-finance.js";
import { OPTION_RECOMMENDATION_ENTRY } from "../../../src/workflows/option-recommendation.js";
import regularFixture from "../../fixtures/yahoo/options-AAPL-regular.json";
import { installDeterministicFetchGuard } from "../../helpers/deterministic-fetch-guard.js";
import { startDeterministicModelServer } from "../../helpers/deterministic-model-server.js";
import { yahooOptionsFetch } from "../../helpers/option-chain-results.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

// Wednesday 11:00 ET, inside the regular session the fixture was captured in.
const REGULAR_NOW = new Date("2026-05-20T15:00:00.000Z");

// The fixture's 200 call on its only expiry.
const ANSWER = `Sell the 200 call for premium income.
| Role | Underlying | Type | Strike | Expiry |
| --- | --- | --- | --- | --- |
| Primary | AAPL | call | 200 | 2026-06-19 |`;

const ROUTE = JSON.stringify({
  routeKind: "workflow_dispatch",
  workflow: "options_screener",
  entities: {
    symbols: ["AAPL"],
    optionStrategy: "covered_call",
    shareQuantity: 100,
    direction: "neutral",
    dteTarget: "25_to_45_days",
  },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market", "options"],
  diagnostics: [],
  reasoning: "Sell calls against an owned position.",
});

type Entries = ReturnType<ReturnType<typeof SessionManager.inMemory>["getEntries"]>;

let home: string | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  cache.clear();
  clearCrumbCache();
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

/**
 * Two covered-call turns in one session. The model fetches a chain on the
 * first turn; on the follow-up's fetch step it answers from the chain already
 * in the conversation without calling a tool, as cheap models often do.
 * `fetchOnRepair` says whether it fetches once told the step must.
 */
async function runFollowUp(fetchOnRepair: boolean) {
  let screenPrompts = 0;
  let chainCalls = 0;
  const chainCall = () => {
    chainCalls += 1;
    return {
      kind: "tool_call" as const,
      id: `chain-${chainCalls}`,
      name: "get_option_chain",
      arguments: { symbol: "AAPL", expiration: "2026-06-19", type: "call" },
    };
  };
  const turns = await runTurns(
    ["I own 100 AAPL. Covered calls about a month out?", "What about a different strike instead?"],
    (content) => {
      if (
        content.includes("Now rank and present") ||
        content.includes("recommended contract record failed validation")
      ) {
        return { kind: "text", text: ANSWER };
      }
      if (content.includes("Screen and rank options contracts")) {
        screenPrompts += 1;
        return screenPrompts === 1
          ? chainCall()
          : { kind: "text", text: "The AAPL chain fetched earlier still applies." };
      }
      // Any other prompt is the workflow asking this step to fetch.
      return fetchOnRepair ? chainCall() : { kind: "text", text: "The earlier chain is enough." };
    },
  );
  return { followUp: turns[1], chainCalls };
}

type ScriptedReply =
  | { kind: "text"; text: string }
  | { kind: "tool_call"; id: string; name: string; arguments: Record<string, unknown> };

/**
 * Runs covered-call workflow turns in one session against a scripted model
 * (`reply` gets the last prompt; a tool result always gets a short text) and
 * returns each turn's session entries. `tools` filters the session's tools.
 */
async function runTurns(
  prompts: string[],
  reply: (lastPrompt: string) => ScriptedReply,
  tools: (name: string) => boolean = () => true,
): Promise<Entries[]> {
  vi.useFakeTimers({ toFake: ["Date"], now: REGULAR_NOW });
  home = mkdtempSync(join(tmpdir(), "oc-options-follow-up-"));
  vi.stubEnv("OPENCANDLE_HOME", home);
  cache.clear();
  clearCrumbCache();
  rateLimiter.configure("yahoo", 5, 5);
  const server = await startDeterministicModelServer((request) => {
    const last = request.messages.at(-1);
    if (last?.role === "tool") return { kind: "text", text: "Fetched the chain." };
    return reply(JSON.stringify(last?.content));
  });
  const guard = installDeterministicFetchGuard([{ prefix: server.baseUrl, passthrough: true }]);
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = yahooOptionsFetch(regularFixture, guardedFetch);
  let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
  try {
    const { modelRuntime } = await createTestModelRuntime();
    modelRuntime.registerProvider("follow-up", {
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "test-only",
      models: [
        {
          id: "local",
          name: "Local follow-up",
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
        defaultProvider: "follow-up",
        defaultModel: "local",
      }),
      askUserHandler: async () => ({ answer: null, cancelled: true }),
      toolDefinitions: getOpenCandleToolDefinitions().filter((tool) => tools(tool.name)),
      titleCompletion: async () => "Covered call",
      routerLlmClient: { complete: async () => ROUTE },
    });
    const turns: Entries[] = [];
    for (const prompt of prompts) {
      const start = manager.getEntries().length;
      await created.session.prompt(prompt);
      await created.waitForSettled();
      turns.push(manager.getEntries().slice(start));
    }
    expect(guard.unrecognizedUrls).toEqual([]);
    return turns;
  } finally {
    created?.session.dispose();
    globalThis.fetch = guardedFetch;
    guard.restore();
    await server.stop();
  }
}

function custom(entries: Entries, customType: string) {
  return entries.filter(
    (entry) => entry.type === "custom" && entry.customType === customType,
  ) as Array<{ data: Record<string, unknown> }>;
}

describe("options follow-up turn", () => {
  it("refetches the chain for the follow-up and records its grounded contract", {
    timeout: 30_000,
  }, async () => {
    const { followUp, chainCalls } = await runFollowUp(true);

    expect(chainCalls).toBe(2);
    expect(custom(followUp, "opencandle-workflow-complete").at(-1)?.data).toMatchObject({
      workflow: "options_screener",
      status: "completed",
    });
    expect(custom(followUp, OPTION_RECOMMENDATION_ENTRY).at(-1)?.data).toMatchObject({
      primary: { underlying: "AAPL", type: "call", strike: 200, expiry: "2026-06-19" },
    });
  });

  it("fails the follow-up with the validation notice when the model never refetches", {
    timeout: 30_000,
  }, async () => {
    const { followUp, chainCalls } = await runFollowUp(false);

    expect(chainCalls).toBe(1);
    expect(custom(followUp, "opencandle-workflow-complete").at(-1)?.data).toMatchObject({
      status: "failed",
    });
    // An earlier turn's chain never grounds this turn's contract.
    expect(custom(followUp, OPTION_RECOMMENDATION_ENTRY)).toEqual([]);
    expect(
      followUp.some(
        (entry) =>
          entry.type === "custom_message" && entry.customType === "Workflow validation failed",
      ),
    ).toBe(true);
  });

  it("leaves the fetch unchecked when the option-chain tool is turned off", {
    timeout: 30_000,
  }, async () => {
    // The GUI can turn get_option_chain off; the answer then honestly names no contract.
    const [turn] = await runTurns(
      ["I own 100 AAPL. Covered calls about a month out?"],
      (content) =>
        content.includes("Now rank and present")
          ? {
              kind: "text",
              text: "No contract recommended: the option-chain tool is turned off, so no chain was fetched.",
            }
          : { kind: "text", text: "The option-chain tool is not available in this session." },
      (name) => name !== "get_option_chain",
    );

    expect(custom(turn, "opencandle-workflow-complete").at(-1)?.data).toMatchObject({
      workflow: "options_screener",
      status: "completed",
    });
    expect(custom(turn, OPTION_RECOMMENDATION_ENTRY).at(-1)?.data).toMatchObject({
      primary: null,
      noContractReason: "the option-chain tool is turned off, so no chain was fetched.",
    });
    expect(
      turn.some(
        (entry) =>
          entry.type === "custom_message" && entry.customType === "Workflow validation failed",
      ),
    ).toBe(false);
  });
});
