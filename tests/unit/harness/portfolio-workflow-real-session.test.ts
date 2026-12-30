import { readFileSync, rmSync } from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { EVIDENCE_GAP_NOTICE_TYPE } from "../../../src/runtime/evidence-gap-notice.js";
import { captureToolEvidence, extractAssistantText } from "../../../src/runtime/prompt-step.js";
import {
  drainOpenCandleCustomEntries,
  runOpenCandleSession,
} from "../../harness/opencandle-runner.js";
import type {
  ModelChatRequest,
  ModelScriptedReply,
} from "../../helpers/deterministic-model-server.js";
import {
  AAPL_QUOTE_ROUTE,
  callThenSay,
  lastUserText,
  PORTFOLIO_ROUTE,
  PORTFOLIO_ROUTES,
  SCRIPTED_MODEL,
  SCRIPTED_MODEL_KEY,
  startScriptedModel,
  textOf,
  withRouter,
  yahooRoutes,
} from "../../helpers/scripted-session.js";
import { tempDir, tempHome } from "../../support/temp-dir.js";

/**
 * Real Pi/session proof for the portfolio-builder evidence guard.
 *
 * This suite drives the production `runOpenCandleSession` stack (real Pi
 * AgentSession, real router model request, real workflow dispatch, real
 * registered tools) with a transport-level scripted model. It exists to pin the
 * exact failure mode behind the `portfolio-builder-conservative` release case:
 * a scripted model that answers the `fetch_candidates` step with a complete
 * no-tool portfolio draft instead of calling a pricing tool.
 *
 * It asserts the runtime contract we depend on (guard runs, one repair attempt,
 * failed terminal status) and records the observed outcome (the fabricated
 * draft is what the trace preserves). The contrast case proves the same stack
 * captures real tool calls from fixture HTTP responses and completes even
 * when Pi must retry the risk review.
 */

const USER_PROMPT = "Build me a portfolio with $50k";
// The real coordinator waits for workflow completion. A scripted fixture
// only needs a short quiet window after that signal.
const SETTLE_GRACE_MS = 20;

const FETCH_DRAFT_MARKER = "ORCHESTRATED_NO_TOOL_DRAFT";
const REPAIR_DRAFT_MARKER = "ORCHESTRATED_NO_TOOL_REPAIR_DRAFT";

const NO_TOOL_DRAFT = `Assumptions: $50,000 budget, balanced profile, 1y+ horizon.
Bottom line: a diversified six-fund portfolio.
${FETCH_DRAFT_MARKER}
| Symbol | Allocation % |
| VOO | 20% |
| VXUS | 15% |
| BND | 20% |
| SHY | 15% |
| TIP | 15% |
| BNDX | 15% |
Why this fits the horizon: growth and stability are balanced.`;

const NO_TOOL_REPAIR_DRAFT = `${REPAIR_DRAFT_MARKER}
Bottom line: the same portfolio without a fresh quote.
| Symbol | Allocation % |
| VOO | 20% |
| VXUS | 15% |
| BND | 20% |
| SHY | 15% |
| TIP | 15% |
| BNDX | 15%`;

/** Runs the portfolio prompt; `script` answers each workflow step from its last user message. */
async function runPortfolio(
  script: (userText: string, request: ModelChatRequest) => ModelScriptedReply | undefined,
  routes = PORTFOLIO_ROUTES,
  options: { retryBaseDelayMs?: number } = {},
) {
  const { guard, modelRuntime, server } = await startScriptedModel(
    withRouter(
      PORTFOLIO_ROUTE,
      (request) =>
        script(lastUserText(request), request) ?? {
          kind: "text",
          text: "unexpected scripted request",
        },
    ),
    { routes },
  );
  const sessionManager = SessionManager.create(process.cwd(), tempDir());
  // Settled rather than thrown, so the failing case can inspect its session too.
  const [outcome] = await Promise.allSettled([
    runOpenCandleSession({
      prompt: USER_PROMPT,
      cwd: process.cwd(),
      openCandleHome: tempHome(),
      modelRuntime,
      sessionManager,
      ...SCRIPTED_MODEL,
      settleGraceMs: SETTLE_GRACE_MS,
      timeoutMs: 60_000,
      ...options,
    }),
  ]);
  return { outcome, guard, server, sessionManager };
}

function completedRun({ outcome }: Awaited<ReturnType<typeof runPortfolio>>) {
  if (outcome.status === "rejected") throw outcome.reason;
  const result = outcome.value;
  const entries = (result.agentTrace.customEntries ?? []).map(({ customType, data }) => ({
    customType,
    data,
  }));
  return { result, entries, workflow: summarizeWorkflow(entries) };
}

const quoteCandidate = (request: ModelChatRequest) =>
  callThenSay(request, "get_stock_quote", "AAPL is the candidate, quoted from the fixture.");

const ALLOCATION_TABLE = `| Symbol | Allocation % |
| VOO | 20% |
| VXUS | 15% |
| BND | 20% |
| SHY | 15% |
| TIP | 15% |
| BNDX | 15%`;

interface WorkflowEntrySummary {
  workflow: string | undefined;
  completeStatus: string | undefined;
  validationFailedSteps: string[];
}

function summarizeWorkflow(
  entries: Array<{ customType: string; data: unknown }>,
): WorkflowEntrySummary {
  const workflowEntry = entries.find((entry) => entry.customType === "opencandle-workflow");
  const completeEntry = [...entries]
    .reverse()
    .find((entry) => entry.customType === "opencandle-workflow-complete");
  const validationFailedSteps = entries
    .filter((entry) => entry.customType === "opencandle-workflow-event")
    .map((entry) => entry.data as { eventType?: string; stepType?: string })
    .filter((data) => data.eventType === "output_validation_failed")
    .map((data) => String(data.stepType));
  return {
    workflow: (workflowEntry?.data as { workflow?: string } | undefined)?.workflow,
    completeStatus: (completeEntry?.data as { status?: string } | undefined)?.status,
    validationFailedSteps,
  };
}

interface VisibleFailureMessage {
  customType: string;
  text: string;
  display: boolean;
  details: unknown;
}

/**
 * Read the user-visible terminal failure notice from the persisted session
 * transcript. `pi.sendMessage` persists a `custom_message` entry (distinct from
 * the `custom` entries the harness trace already drains).
 */
function visibleValidationFailureMessages(entries: readonly unknown[]): VisibleFailureMessage[] {
  return entries
    .filter(
      (
        entry,
      ): entry is {
        type: string;
        customType: string;
        content: unknown;
        display: boolean;
        details?: unknown;
      } => {
        if (typeof entry !== "object" || entry === null) return false;
        const record = entry as { type?: unknown; customType?: unknown };
        return (
          record.type === "custom_message" && record.customType === "Workflow validation failed"
        );
      },
    )
    .map((entry) => ({
      customType: entry.customType,
      text: textOf(entry.content),
      display: entry.display === true,
      details: entry.details,
    }));
}

describe("portfolio builder real-session evidence guard", () => {
  it("fails closed but preserves the fabricated no-tool draft when the model never calls a tool", {
    timeout: 90_000,
  }, async () => {
    const { outcome, guard, server, sessionManager } = await runPortfolio((userText) => {
      if (userText.includes("usable market price evidence")) {
        return { kind: "text", text: NO_TOOL_REPAIR_DRAFT };
      }
      if (userText.includes("Identify candidate holdings")) {
        return { kind: "text", text: NO_TOOL_DRAFT };
      }
    });
    const failure = outcome.status === "rejected" ? outcome.reason : undefined;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("workflow_failed");

    // 0. The session-completion diagnostic says WHY the workflow failed: both
    // validation attempts (initial + the single repair) with their errors, and
    // the durable event-log step failure read before the harness home is gone.
    const diagnosticPath = /Diagnostic: (.+)$/.exec((failure as Error).message)?.[1];
    expect(diagnosticPath).toBeDefined();
    const diagnostic = JSON.parse(readFileSync(diagnosticPath as string, "utf-8")) as {
      reason: string;
      workflowFailure?: {
        workflow?: string;
        terminalStatus?: string;
        validationAttempts: Array<{
          step: string;
          attempt: number;
          repairAttempted: boolean;
          errors: string[];
        }>;
        eventLogFailures: Array<{ eventType: string; step?: string; error?: string }>;
      };
    };
    rmSync(diagnosticPath as string, { force: true });
    expect(diagnostic.reason).toBe("workflow_failed");
    expect(diagnostic.workflowFailure?.workflow).toBe("portfolio_builder");
    expect(diagnostic.workflowFailure?.terminalStatus).toBe("failed");
    expect(
      diagnostic.workflowFailure?.validationAttempts.map(({ step, attempt, repairAttempted }) => ({
        step,
        attempt,
        repairAttempted,
      })),
    ).toEqual([
      { step: "fetch_candidates", attempt: 1, repairAttempted: false },
      { step: "fetch_candidates", attempt: 2, repairAttempted: true },
    ]);
    for (const attempt of diagnostic.workflowFailure?.validationAttempts ?? []) {
      expect(attempt.errors.join(" ")).toMatch(/no usable market price evidence/);
    }
    expect(diagnostic.workflowFailure?.eventLogFailures).toContainEqual(
      expect.objectContaining({ eventType: "step_failed", step: "fetch_candidates" }),
    );
    expect(JSON.stringify(diagnostic)).not.toContain(SCRIPTED_MODEL_KEY);

    const entries = drainOpenCandleCustomEntries(sessionManager);
    const workflow = summarizeWorkflow(entries);

    // 1. The router dispatched the real portfolio workflow.
    expect(workflow.workflow).toBe("portfolio_builder");

    // 2. The evidence guard ran on the fetch step and failed after exactly
    // one repair attempt. The coordinator records one failure per attempt:
    // the initial attempt and the repair attempt, both for fetch_candidates.
    expect(workflow.validationFailedSteps).toEqual(["fetch_candidates", "fetch_candidates"]);
    const repairRequests = server.requests.filter((request) =>
      lastUserText(request).includes("usable market price evidence"),
    );
    expect(repairRequests).toHaveLength(1);

    // 3. The run reached a terminal failed status (it never synthesized).
    expect(workflow.completeStatus).toBe("failed");
    expect(
      server.requests.some((request) =>
        lastUserText(request).includes("Present the final portfolio draft"),
      ),
    ).toBe(false);

    // 4. The harness rejects this failed workflow instead of returning a
    // scoreable answer. The persisted transcript retains the forensic draft
    // and proves no tool ran; it remains available for independent review.
    expect(captureToolEvidence(sessionManager.getEntries())).toEqual([]);
    expect(extractAssistantText(sessionManager.getEntries())).toContain(REPAIR_DRAFT_MARKER);

    // 5. A deterministic, user-visible terminal notice is persisted so the
    // fabricated draft is not presented as a validated answer. It carries the
    // workflow identity in details and no raw validation/provider errors.
    const visibleFailures = visibleValidationFailureMessages(sessionManager.getEntries());
    expect(visibleFailures).toHaveLength(1);
    expect(visibleFailures[0]?.display).toBe(true);
    expect(visibleFailures[0]?.text).toMatch(/unverified|do not rely/i);
    const failureDetails = visibleFailures[0]?.details as
      | { workflow?: string; reason?: string }
      | undefined;
    expect(failureDetails?.workflow).toBe("portfolio_builder");
    expect(failureDetails?.reason).toBe("output_validation_failed");
    // No unbacked rollback/write promise, and no implication that market
    // data was fetched when the failure is missing evidence.
    expect(visibleFailures[0]?.text).not.toMatch(/no changes were saved/i);
    expect(visibleFailures[0]?.text).not.toMatch(/\bfetched\b/i);

    expect(guard.unrecognizedUrls).toEqual([]);
  });

  it("captures tool evidence and completes after a transient risk-review error", {
    timeout: 90_000,
  }, async () => {
    let riskReviewErrors = 0;
    const run = await runPortfolio(
      (userText, request) => {
        if (userText.includes("Present the final portfolio draft")) {
          return {
            kind: "text",
            text: `Assumptions: $50,000 budget, defaults for scope and horizon.\n${ALLOCATION_TABLE}`,
          };
        }
        if (userText.includes("Now review the risk and diversification")) {
          // The first risk-review attempt fails transiently; Pi retries it.
          if (request.messages.at(-1)?.role !== "tool" && riskReviewErrors === 0) {
            riskReviewErrors += 1;
            return { kind: "error", message: "503 upstream unavailable" };
          }
          return callThenSay(request, "analyze_risk", "Risk reviewed from the returned metrics.");
        }
        if (userText.includes("Identify candidate holdings")) return quoteCandidate(request);
      },
      PORTFOLIO_ROUTES,
      { retryBaseDelayMs: 200 },
    );
    const { guard, server, sessionManager } = run;
    const { result, workflow } = completedRun(run);

    expect(riskReviewErrors).toBe(1);
    expect(result.agentTrace.retryEvents).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "auto_retry_end", success: true })]),
    );
    expect(result.agentTrace.toolSequence).toEqual(["get_stock_quote", "analyze_risk"]);
    expect(workflow.validationFailedSteps).toEqual([]);
    expect(workflow.completeStatus).toBe("completed");
    expect(result.agentTrace.workflowFailure).toBeUndefined();
    expect(result.evalTrace.workflowFailure).toBeUndefined();
    expect(visibleValidationFailureMessages(sessionManager.getEntries())).toEqual([]);
    expect(
      server.requests.some((request) =>
        lastUserText(request).includes("Present the final portfolio draft"),
      ),
    ).toBe(true);
    expect(guard.unrecognizedUrls).toEqual([]);
  });

  it("completes with a visible risk gap when the risk provider is down", {
    timeout: 90_000,
  }, async () => {
    const run = await runPortfolio(
      (userText, request) => {
        if (userText.includes("Present the final portfolio draft")) {
          return {
            kind: "text",
            text: `Risk metrics were unavailable, so volatility and drawdown were not checked.\n${ALLOCATION_TABLE}`,
          };
        }
        if (
          userText.includes("Now review the risk and diversification") ||
          userText.includes("usable risk or correlation evidence")
        ) {
          return callThenSay(
            request,
            "analyze_risk",
            "Risk metrics were unavailable from the provider.",
          );
        }
        if (userText.includes("Identify candidate holdings")) return quoteCandidate(request);
      },
      // The quote's session candle is served; every risk history request hits an outage.
      [AAPL_QUOTE_ROUTE, ...yahooRoutes(503)],
    );
    const { guard, server, sessionManager } = run;
    const { result, entries, workflow } = completedRun(run);

    // The risk step tried, got only unavailable results, and was repaired once.
    expect(result.agentTrace.toolSequence).toEqual([
      "get_stock_quote",
      "analyze_risk",
      "analyze_risk",
    ]);
    expect(workflow.validationFailedSteps).toEqual(["risk_review"]);
    expect(entries).toContainEqual({
      customType: "opencandle-workflow-event",
      data: expect.objectContaining({
        eventType: "evidence_gap_disclosed",
        stepType: "risk_review",
      }),
    });
    // The draft is still produced, with the gap handed to synthesis.
    expect(workflow.completeStatus).toBe("completed");
    expect(result.agentTrace.workflowFailure).toBeUndefined();
    const synthesis = server.requests.find((request) =>
      lastUserText(request).includes("Present the final portfolio draft"),
    );
    expect(synthesis && lastUserText(synthesis)).toMatch(/evidence gap/i);
    // A deterministic notice flags the unchecked risk in the transcript.
    const gapNotices = sessionManager
      .getEntries()
      .filter(
        (entry) => entry.type === "custom_message" && entry.customType === EVIDENCE_GAP_NOTICE_TYPE,
      );
    expect(gapNotices).toHaveLength(1);
    const notice = gapNotices[0] as { display?: boolean; content?: unknown };
    expect(notice.display).toBe(true);
    expect(textOf(notice.content)).toMatch(
      /risk metrics were unavailable.*volatility, drawdown, and correlation were not checked/i,
    );
    expect(visibleValidationFailureMessages(sessionManager.getEntries())).toEqual([]);
    expect(guard.unrecognizedUrls).toEqual([]);
  });
});
