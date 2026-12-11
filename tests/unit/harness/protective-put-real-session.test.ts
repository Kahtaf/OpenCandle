import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { createOpenCandleSessionCore } from "../../../src/pi/session-core.js";
import { drainOpenCandleCustomEntries } from "../../harness/opencandle-runner.js";
import { assertSessionCompleted } from "../../harness/session-completion.js";
import { createTraceCollector } from "../../harness/trace-collector.js";
import { installDeterministicFetchGuard } from "../../helpers/deterministic-fetch-guard.js";
import {
  type ModelChatRequest,
  startDeterministicModelServer,
} from "../../helpers/deterministic-model-server.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const CORRECTED = `Standard-contract illustration: assuming 100 shares per put contract; verify the actual multiplier before trading.
Owned position: 375 shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
| 3 puts | 300 shares | 75 shares | 0 shares |
| 4 puts | 400 shares | 0 shares | 25 shares |
The uncovered shares remain exposed. Rounding up adds surplus put exposure.
Premium percentage unavailable: quotes were unavailable. Verify executable prices with a broker. Premium can be lost; protection begins at the strike for covered shares.
No contract recommended: the option chain was unavailable, so no fetched contract can be named.`;

const YAHOO_DOWN = [
  "https://fc.yahoo.com/",
  "https://query1.finance.yahoo.com/",
  "https://query2.finance.yahoo.com/",
];

function lastUserText(request: ModelChatRequest): string {
  const lastUser = [...request.messages].reverse().find((message) => message.role === "user");
  return typeof lastUser?.content === "string"
    ? lastUser.content
    : JSON.stringify(lastUser?.content);
}

/** Runs one real protective-put workflow turn for 375 MSFT shares against a scripted model. */
async function runProtectivePutTurn(prompt: string, script: (lastUser: string) => string) {
  const home = mkdtempSync(join(tmpdir(), "oc-put-repair-"));
  vi.stubEnv("OPENCANDLE_HOME", home);
  const server = await startDeterministicModelServer((request) =>
    // The fetch step calls the chain tool; the provider is down, so the tool
    // reports the chain unavailable and the script answers from that.
    request.messages.at(-1)?.role === "user" &&
    lastUserText(request).includes("Screen and rank options contracts")
      ? {
          kind: "tool_call",
          id: "chain-1",
          name: "get_option_chain",
          arguments: { symbol: "MSFT" },
        }
      : { kind: "text", text: script(lastUserText(request)) },
  );
  const guard = installDeterministicFetchGuard([
    { prefix: server.baseUrl, passthrough: true },
    ...YAHOO_DOWN.map((prefix) => ({ prefix, status: 503 })),
  ]);
  let created: Awaited<ReturnType<typeof createOpenCandleSessionCore>> | undefined;
  try {
    const { modelRuntime } = await createTestModelRuntime();
    modelRuntime.registerProvider("put-proof", {
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "test-only",
      models: [
        {
          id: "local",
          name: "Local put workflow",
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
        defaultProvider: "put-proof",
        defaultModel: "local",
      }),
      askUserHandler: async () => ({ answer: null, cancelled: true }),
      titleCompletion: async () => "Protective put sizing",
      routerLlmClient: {
        complete: async () =>
          JSON.stringify({
            routeKind: "workflow_dispatch",
            workflow: "options_screener",
            entities: {
              symbols: ["MSFT"],
              optionStrategy: "protective_put",
              shareQuantity: 375,
              direction: "bearish",
              dteTarget: "25_to_45_days",
            },
            slots: {},
            preference_updates: [],
            missing_required: [],
            tool_bundles: ["core_market", "options"],
            diagnostics: [],
            reasoning: "Hedge an owned stock position.",
          }),
      },
    });
    const collector = createTraceCollector(created.session, "protective-put proof");
    await created.session.prompt(prompt);
    await created.waitForSettled();
    const entries = manager.getEntries().filter((entry) => entry.type === "custom");
    const trace = { ...collector.getTrace(), customEntries: drainOpenCandleCustomEntries(manager) };
    collector.dispose();
    expect(guard.unrecognizedUrls).toEqual([]);
    return { entries, trace };
  } finally {
    created?.session.dispose();
    guard.restore();
    await server.stop();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}

describe("real protective-put workflow validation", () => {
  it.each([true, false])(
    "handles one financial repair, with recovery=%s and no repeated acquisition",
    {
      timeout: 20_000,
    },
    async (repairSucceeds) => {
      let repairCalls = 0;
      let fetchSteps = 0;
      const failed = readFileSync(
        "tests/fixtures/workflows/protective-put-missing-coverage.txt",
        "utf8",
      );
      const { entries, trace } = await runProtectivePutTurn(
        "I own 375 shares of MSFT and want to understand protective puts.",
        (text) => {
          if (text.includes("failed position-sizing or premium arithmetic validation")) {
            repairCalls += 1;
            return repairSucceeds ? CORRECTED : failed;
          }
          if (text.includes("Now rank and present")) return failed;
          fetchSteps += 1;
          return "Option chain unavailable; do not invent prices or executable premiums.";
        },
      );
      expect(fetchSteps).toBe(1);
      expect(repairCalls).toBe(1);
      expect(
        entries.filter(
          (entry) =>
            entry.customType === "opencandle-workflow-event" &&
            (entry.data as { eventType?: string }).eventType === "output_validation_failed",
        ),
      ).toHaveLength(repairSucceeds ? 1 : 2);
      expect(
        entries.findLast((entry) => entry.customType === "opencandle-workflow-complete")?.data,
      ).toMatchObject({ status: repairSucceeds ? "completed" : "failed" });
      const records = (trace.customEntries ?? []).filter(
        (entry) => entry.customType === "opencandle-option-recommendation",
      );
      if (repairSucceeds) {
        expect(() => assertSessionCompleted(trace)).not.toThrow();
        // The validated answer's contract record reaches the eval trace.
        expect(records.map((entry) => entry.data)).toEqual([
          {
            strategy: "protective_put",
            ownedSymbol: "MSFT",
            primary: null,
            alternatives: [],
            noContractReason:
              "the option chain was unavailable, so no fetched contract can be named.",
          },
        ]);
      } else {
        expect(() => assertSessionCompleted(trace)).toThrow("workflow_failed");
        expect(records).toEqual([]);
      }
    },
  );

  it("shows the answer step the user's own question", { timeout: 20_000 }, async () => {
    const request =
      "I own 375 shares of MSFT. Which put should I buy, and what is my P/L if it drops 20%?";
    const answerPrompts: string[] = [];
    await runProtectivePutTurn(request, (text) => {
      if (!text.includes("Now rank and present")) return "Option chain unavailable.";
      answerPrompts.push(text);
      return CORRECTED;
    });
    expect(answerPrompts).toHaveLength(1);
    expect(answerPrompts[0]).toContain(request);
  });

  it("repairs a recommended contract that no fetched chain contains", {
    timeout: 20_000,
  }, async () => {
    const ungrounded = CORRECTED.replace(
      /No contract recommended:.*$/m,
      "| Role | Underlying | Type | Strike | Expiry |\n| --- | --- | --- | --- | --- |\n| Primary | MSFT | put | 400 | 2026-12-18 |",
    );
    let repairs = 0;
    const { entries } = await runProtectivePutTurn(
      "I own 375 shares of MSFT and want to understand protective puts.",
      (text) => {
        if (text.includes("recommended contract record failed validation")) {
          repairs += 1;
          return CORRECTED;
        }
        if (text.includes("Now rank and present")) return ungrounded;
        return "Option chain unavailable.";
      },
    );
    expect(repairs).toBe(1);
    const failure = entries.find(
      (entry) =>
        entry.customType === "opencandle-workflow-event" &&
        (entry.data as { eventType?: string }).eventType === "output_validation_failed",
    );
    expect(JSON.stringify(failure?.data)).toContain("not in any option chain fetched");
    expect(
      entries.findLast((entry) => entry.customType === "opencandle-workflow-complete")?.data,
    ).toMatchObject({ status: "completed" });
  });
});
