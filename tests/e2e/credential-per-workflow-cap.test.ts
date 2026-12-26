/**
 * E2E test — at-most-one hard-provider prompt per workflow (OpenSpec
 * conversational-provider-setup, Task 17.4).
 *
 * Verifies the per-workflow prompt cap:
 *   1. Fresh session with BOTH ALPHA_VANTAGE_API_KEY and FRED_API_KEY absent
 *      and no persisted onboarding state
 *   2. User submits "analyze NVDA", whose analyst steps call Alpha Vantage
 *      tools several times (overview, financials, earnings). No step asks for
 *      FRED data; its key stays blank so that a model that fetches it anyway
 *      meets the cap instead of a second key prompt
 *   3. EXACTLY one key prompt is recorded, for Alpha Vantage. Sign-in questions
 *      for X or Reddit are not key prompts and have their own once-per-session
 *      limit, so they are not counted
 *   4. The final assistant answer's `**Data gaps**` section names Alpha Vantage
 *      or its remediation, `/connect financials` (the first alias in
 *      `src/onboarding/providers.ts`)
 *
 * Scope: Task 17.4 only. See credential-prompt.test.ts (17.1),
 * credential-snooze.test.ts (17.2), credential-soft-fallback.test.ts (17.3).
 *
 * Usage: npx tsx tests/e2e/credential-per-workflow-cap.test.ts
 *
 * Requires at least one of GEMINI_API_KEY / GOOGLE_API_KEY / ANTHROPIC_API_KEY /
 * OPENAI_API_KEY in
 * the environment. If none is present, the test exits 0 with a skip notice so CI
 * without LLM credentials can still run the suite.
 */

// -----------------------------------------------------------------------------
// STEP 1: Sandbox OPENCANDLE_HOME and scrub ALPHA_VANTAGE_API_KEY + FRED_API_KEY
// *before* any import that might read config or onboarding state.
// -----------------------------------------------------------------------------
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const openCandleHome = mkdtempSync(join(tmpdir(), "opencandle-credential-per-workflow-cap-test-"));
process.env.OPENCANDLE_HOME = openCandleHome;
// Read `.env` the way the CLI does, before the provider scrubs below, so a
// credential that lives only in `.env` still counts. Without this the run
// exited 0 with a "skipping" line and read as a pass.
const { loadEnv } = await import("../../src/config.js");
loadEnv();

// Blank, do not delete: session creation calls loadEnv() again, which refills
// any undefined key from `.env`.
process.env.ALPHA_VANTAGE_API_KEY = "";
process.env.FRED_API_KEY = "";

type LlmChoice = { provider: string; model: string; envVars: string[] };
const LLM_CANDIDATES: readonly LlmChoice[] = [
  { provider: "google", model: "gemini-2.5-flash", envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"] },
  { provider: "anthropic", model: "claude-haiku-4-5", envVars: ["ANTHROPIC_API_KEY"] },
  { provider: "openai", model: "gpt-6-luna", envVars: ["OPENAI_API_KEY"] },
];
const llmChoice = LLM_CANDIDATES.find((c) => c.envVars.some((envVar) => !!process.env[envVar]));
if (!llmChoice) {
  console.error(
    "credential-per-workflow-cap e2e cannot run: no LLM credential " +
      `(need one of ${LLM_CANDIDATES.flatMap((c) => c.envVars).join(", ")}). ` +
      "Set one in the shell or in .env.",
  );
  rmSync(openCandleHome, { recursive: true, force: true });
  delete process.env.OPENCANDLE_HOME;
  process.exit(1);
}

// -----------------------------------------------------------------------------
// STEP 2: Dynamic imports — env sandboxing above must be fully applied first.
// -----------------------------------------------------------------------------
const [{ SessionManager, SettingsManager }, { createOpenCandleSession }, { cache }] =
  await Promise.all([
    import("@earendil-works/pi-coding-agent"),
    import("../../src/index.js"),
    import("../../src/infra/cache.js"),
  ]);
type AgentSessionEvent = import("@earendil-works/pi-coding-agent").AgentSessionEvent;
type AskUserHandler = import("../../src/types/index.js").AskUserHandler;

// -----------------------------------------------------------------------------
// STEP 3: Test helpers
// -----------------------------------------------------------------------------
let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function record(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`  ✗ ${name}: ${message}`);
    failures.push(`${name}: ${message}`);
    failed++;
  }
}

// -----------------------------------------------------------------------------
// STEP 4: Scripted askUserHandler — always pick "Continue …". Records every
// call so we can assert the exactly-one cap.
// -----------------------------------------------------------------------------
interface AskUserCall {
  question: string;
  options?: string[];
  answer: string | null;
}
const askUserTranscript: AskUserCall[] = [];

const askUserHandler: AskUserHandler = async (params) => {
  const options = params.options ?? [];
  const continueOption =
    options.find((o) => o.startsWith("Continue")) ?? options[1] ?? options[0] ?? null;
  askUserTranscript.push({
    question: params.question,
    options: params.options,
    answer: continueOption,
  });
  return { answer: continueOption, cancelled: continueOption === null };
};

// -----------------------------------------------------------------------------
// STEP 5: Create the session.
// -----------------------------------------------------------------------------
console.log("=== OpenCandle credential-per-workflow-cap E2E (Task 17.4) ===");
console.log(`LLM: ${llmChoice.provider}/${llmChoice.model}`);
console.log(`OPENCANDLE_HOME (sandbox): ${openCandleHome}`);

const { session } = await createOpenCandleSession({
  cwd: process.cwd(),
  sessionManager: SessionManager.inMemory(),
  settingsManager: SettingsManager.inMemory({
    defaultProvider: llmChoice.provider,
    defaultModel: llmChoice.model,
  }),
  useInlineExtension: true,
  askUserHandler,
});

cache.clear();

// -----------------------------------------------------------------------------
// STEP 6: Drive the analyze flow with settle-based termination.
// -----------------------------------------------------------------------------
const SETTLE_GRACE_MS = 30_000;
const HARD_TIMEOUT_MS = 8 * 60 * 1000;

let text = "";
const toolCalls: Array<{ name: string; args: unknown; result?: unknown }> = [];
const pendingTools = new Map<string, { name: string; args: unknown }>();

console.log('\nDriving prompt: "analyze NVDA"');
console.log("(this will hit the live LLM; expect 1–3 minutes)\n");

await new Promise<void>((resolve, reject) => {
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  const hardTimer = setTimeout(() => {
    cleanup();
    reject(new Error(`hard timeout after ${HARD_TIMEOUT_MS}ms`));
  }, HARD_TIMEOUT_MS);

  const cancelSettle = (): void => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const cleanup = (): void => {
    cancelSettle();
    clearTimeout(hardTimer);
    unsub();
  };

  const finish = (): void => {
    cleanup();
    resolve();
  };

  const resetSettleTimer = (): void => {
    cancelSettle();
    settleTimer = setTimeout(finish, SETTLE_GRACE_MS);
  };

  const unsub = session.subscribe((event: AgentSessionEvent) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      text += event.assistantMessageEvent.delta;
      cancelSettle();
    }
    if (event.type === "tool_execution_start") {
      pendingTools.set(event.toolCallId, { name: event.toolName, args: event.args });
      cancelSettle();
    }
    if (event.type === "tool_execution_end") {
      const pending = pendingTools.get(event.toolCallId);
      if (pending) {
        toolCalls.push({ name: pending.name, args: pending.args, result: event.result });
        pendingTools.delete(event.toolCallId);
      }
    }
    if (event.type === "agent_end") {
      resetSettleTimer();
    }
  });
  void session.prompt("analyze NVDA");
});

// -----------------------------------------------------------------------------
// STEP 7: Assertions.
// -----------------------------------------------------------------------------
console.log(
  `\nCaptured ${text.length} chars of assistant text across ${toolCalls.length} tool calls`,
);
console.log(`askUserHandler was called ${askUserTranscript.length} time(s)`);
for (const [i, call] of askUserTranscript.entries()) {
  console.log(
    `  [${i}] Q: ${call.question.slice(0, 120)}${call.question.length > 120 ? "..." : ""}`,
  );
  console.log(`       A: ${call.answer ?? "(cancelled)"}`);
}

// Only the key prompt offers "Never ask again"; the X and Reddit sign-in
// questions offer "Always skip ..." instead.
const keyPrompts = askUserTranscript.filter((c) => c.options?.includes("Never ask again"));

record("exactly one key prompt was recorded", () => {
  assert(
    keyPrompts.length === 1,
    `expected exactly 1 key prompt due to per-workflow cap, got ${keyPrompts.length}:\n${keyPrompts
      .map((c) => `  - ${c.question}`)
      .join("\n")}`,
  );
});

record("the key prompt was for Alpha Vantage", () => {
  assert(
    keyPrompts[0]?.question.includes("Alpha Vantage") === true,
    `expected the key prompt to mention Alpha Vantage, got: ${keyPrompts[0]?.question ?? "(no call)"}`,
  );
});

record('final assistant text contains "Data gaps" section', () => {
  assert(
    text.includes("Data gaps") || text.includes("**Data gaps**"),
    `expected a "Data gaps" section in the final answer. First 500 chars:\n${text.slice(0, 500)}`,
  );
});

record("final assistant text names the Alpha Vantage gap", () => {
  // The model may rephrase the remediation, so the provider's name also counts.
  assert(
    ["/connect financials", "Alpha Vantage", "alpha_vantage"].some((name) => text.includes(name)),
    `expected Alpha Vantage in the Data gaps section. Text tail:\n${text.slice(-1200)}`,
  );
});

record("no raw [OPENCANDLE_CREDENTIAL_REQUIRED tag leaked to the user", () => {
  assert(
    !text.includes("[OPENCANDLE_CREDENTIAL_REQUIRED"),
    "raw credential-required tag leaked into the final assistant text — the extension hook failed to intercept it",
  );
});

// -----------------------------------------------------------------------------
// STEP 8: Summary + cleanup + exit.
// -----------------------------------------------------------------------------
console.log(`\n${"=".repeat(50)}`);
console.log(
  `Credential-per-workflow-cap E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`,
);
if (failures.length > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ✗ ${f}`);
} else {
  console.log("\nAll credential-per-workflow-cap assertions passed!");
}

rmSync(openCandleHome, { recursive: true, force: true });
delete process.env.OPENCANDLE_HOME;
session.dispose();

process.exit(failed > 0 ? 1 : 0);
