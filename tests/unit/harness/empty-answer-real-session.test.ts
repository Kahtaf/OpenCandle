import { readFileSync, statSync } from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { runOpenCandleSession } from "../../harness/opencandle-runner.js";
import type { ModelScript } from "../../helpers/deterministic-model-server.js";
import { SCRIPTED_MODEL, startScriptedModel, withRouter } from "../../helpers/scripted-session.js";
import { tempHome } from "../../support/temp-dir.js";

// Long enough to outlast the settle grace below, so a run that stops waiting at
// the first idle moment still fails the backoff case.
const RETRY_BASE_DELAY_MS = 200;

const ROUTE = {
  routeKind: "agent_task",
  entities: { symbols: [] },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["clarification"],
  diagnostics: [],
  reasoning: "General educational question.",
};

async function runSession(script: ModelScript, settleGraceMs = 20, timeoutMs = 20_000) {
  const { guard, modelRuntime, server } = await startScriptedModel(withRouter(ROUTE, script));
  const manager = SessionManager.inMemory();
  const result = await runOpenCandleSession({
    prompt: "Explain investment uncertainty.",
    cwd: process.cwd(),
    openCandleHome: tempHome(),
    modelRuntime,
    sessionManager: manager,
    ...SCRIPTED_MODEL,
    settleGraceMs,
    timeoutMs,
    retryBaseDelayMs: RETRY_BASE_DELAY_MS,
  });
  expect(guard.unrecognizedUrls).toEqual([]);
  return { ...result, entries: manager.getEntries(), requests: server.requests };
}

const clarification = {
  kind: "tool_call" as const,
  id: "ask-1",
  name: "ask_user",
  arguments: { question: "Would you like an example?", question_type: "confirm" },
};

describe("real session terminal completion contract", () => {
  it("waits through Pi retry backoff after a canceled clarification without replaying tools", {
    timeout: 20_000,
  }, async () => {
    let calls = 0;
    const result = await runSession(() => {
      calls += 1;
      if (calls === 1) return clarification;
      if (calls === 2 || calls === 3) return { kind: "error", message: "503 upstream unavailable" };
      return {
        kind: "text",
        text: "You cancelled the example. Investment outcomes are uncertain and losses are possible.",
      };
    }, 100);
    expect(result.agentTrace.finalText).toContain("losses are possible");
    expect(calls).toBe(4);
    expect(result.agentTrace.retryEvents).toEqual([
      {
        type: "auto_retry_start",
        attempt: 1,
        delayMs: RETRY_BASE_DELAY_MS,
        errorCategory: "provider_error",
      },
      {
        type: "auto_retry_start",
        attempt: 2,
        delayMs: RETRY_BASE_DELAY_MS * 2,
        errorCategory: "provider_error",
      },
      { type: "auto_retry_end", attempt: 2, success: true },
    ]);
    expect(result.agentTrace.toolSequence).toEqual(["ask_user"]);
    expect(result.agentTrace.terminalOutcome).toMatchObject({
      stopReason: "stop",
      errorPresent: false,
      textEmpty: false,
    });
  });
  it("rejects exhausted empty responses even when a disclaimer entry exists", {
    timeout: 20_000,
  }, async () => {
    const failure = await runSession(() => ({ kind: "text", text: "" })).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain("OpenCandle session did not complete:");
    const diagnostic = JSON.parse(readFileSync(message.split("Diagnostic: ")[1], "utf8"));
    expect(diagnostic.terminalOutcome).toMatchObject({
      stopReason: "error",
      errorPresent: true,
      textEmpty: true,
    });
    expect(diagnostic.retryEvents).toContainEqual(
      expect.objectContaining({ type: "auto_retry_end", success: false }),
    );
  });

  it("rejects a terminal provider error and persists only safe metadata", async () => {
    let failure: unknown;
    try {
      await runSession(() => ({ kind: "error", message: "401 invalid api key SECRET_TEST_VALUE" }));
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain("authentication");
    expect(message).not.toContain("SECRET_TEST_VALUE");
    const path = message.split("Diagnostic: ")[1];
    const diagnostic = readFileSync(path, "utf8");
    expect(diagnostic).not.toContain("SECRET_TEST_VALUE");
    expect(JSON.parse(diagnostic)).toMatchObject({
      reason: "authentication",
      terminalOutcome: { errorPresent: true, textEmpty: true, errorCategory: "authentication" },
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("fails the harness deadline during retry backoff instead of treating it as completion", async () => {
    await expect(
      runSession(() => ({ kind: "error", message: "503 upstream unavailable" }), 20, 150),
    ).rejects.toThrow("timeout");
  });
});
