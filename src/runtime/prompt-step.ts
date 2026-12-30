import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { FreshnessStamp } from "../infra/freshness.js";
import { asRecord, stringValue } from "../infra/untyped-values.js";
import type { EvidenceRecord, ToolEvidenceOutcome } from "./evidence.js";
import { classifyToolOutcome } from "./evidence.js";
import { extractQuoteStatusSummary } from "./quote-freshness.js";
import {
  extractAssetIdentity,
  extractAssetMix,
  extractDcfCurrencyRefusal,
  extractInstrumentType,
  extractOptionChainSummary,
  extractRiskStats,
  serializeToolValue,
  truncateToolValue,
} from "./tool-evidence-utils.js";
import type { StepOutput, WorkflowStep } from "./workflow-types.js";

/**
 * A workflow step definition that carries its prompt text.
 * In Pi's model, each step is a prompt sent to the LLM.
 */
export interface PromptStep extends Omit<WorkflowStep, "status"> {
  prompt: string;
  outputValidation?: PromptOutputValidation;
  /**
   * A gap in the evidence gathered before this step, as a user-facing
   * disclosure. This step and later ones are told about it and the run ends
   * with the notice, unless the step's own tool calls close the gap. The
   * evidence covers the session's earlier turns too, because steps reuse data
   * already fetched there.
   */
  priorEvidenceGap?(evidence: readonly EvidenceRecord[]): string | undefined;
}

/**
 * Authoritative captured evidence handed to a step output validator.
 * `currentEvidence` is captured for the step being validated (including any
 * attempt already spent on its repair); `priorEvidence` comes from prior
 * completed steps. Validators must never trust the model's text as proof that
 * a tool ran.
 */
export interface PromptValidationContext {
  stepType: string;
  currentEvidence: EvidenceRecord[];
  priorEvidence: EvidenceRecord[];
  /** Disclosures the run already owes, so a validator does not repeat one. */
  evidenceGaps?: readonly string[];
}

export interface PromptOutputValidation {
  validate(rawText: string, context?: PromptValidationContext): string[];
  repairPrompt(errors: string[], context?: PromptValidationContext): string;
  /**
   * Consulted only when the step still fails validation after its single
   * repair. Returns a user-facing disclosure when the captured evidence shows
   * the missing evidence is a known provider gap the run may complete with;
   * the step then completes and the run discloses the gap. Returns undefined
   * to fail the step, unless `unmetRequest` reports the failure.
   */
  evidenceGap?(context: PromptValidationContext, rawText: string): string | undefined;
  /**
   * Consulted after `evidenceGap` finds no gap. Returns a user-facing notice
   * when the repaired text misses only a user request the run may complete
   * without, such as a requested split the positions cannot hold; the step
   * then completes and the run shows the notice. Returns undefined to fail
   * the step.
   */
  unmetRequest?(context: PromptValidationContext, rawText: string): string | undefined;
  /**
   * A structured record of the output, built only once the step's output has
   * passed validation (never after a disclosed gap or a failure). The
   * coordinator appends it to the session as a custom entry, so later checks
   * read structured data instead of re-parsing the answer text.
   */
  record?(rawText: string, context: PromptValidationContext): PromptOutputRecord | undefined;
  /**
   * A user-facing notice owed for output that passed validation or completed
   * with an unmet request, built from the structured record and captured
   * evidence, never from the model's wording. The coordinator shows it once
   * the run completes.
   */
  notice?(rawText: string, context: PromptValidationContext): PromptOutputNotice | undefined;
}

/** A fixed notice shown after a validated answer; `customType` is also its visible label. */
export interface PromptOutputNotice {
  customType: string;
  text: string;
}

/** A custom session entry describing a validated step output. */
export interface PromptOutputRecord {
  customType: string;
  data: Record<string, unknown>;
}

/**
 * Run several independent output contracts on one step. Errors are combined;
 * the repair prompt gives each contract the errors it raised (an error the
 * last validation did not raise goes to every contract). A gap is disclosed
 * only when every failing contract discloses one, and the first contract that
 * builds a record (or owes a notice) supplies it.
 */
export function combineOutputValidations(
  ...validations: PromptOutputValidation[]
): PromptOutputValidation {
  const owners = new Map<string, number>();
  const failing = () =>
    validations.filter((_validation, index) => [...owners.values()].includes(index));
  return {
    validate(rawText, context) {
      owners.clear();
      const errors: string[] = [];
      validations.forEach((validation, index) => {
        for (const error of validation.validate(rawText, context)) {
          if (!owners.has(error)) owners.set(error, index);
          errors.push(error);
        }
      });
      return [...new Set(errors)];
    },
    repairPrompt(errors, context) {
      return validations
        .flatMap((validation, index) => {
          const own = errors.filter((error) => (owners.get(error) ?? index) === index);
          return own.length > 0 ? [validation.repairPrompt(own, context)] : [];
        })
        .join("\n\n");
    },
    evidenceGap(context, rawText) {
      const disclosures = failing().map((validation) => validation.evidenceGap?.(context, rawText));
      return disclosures.length > 0 && disclosures.every(Boolean)
        ? disclosures.join(" ")
        : undefined;
    },
    record(rawText, context) {
      for (const validation of validations) {
        const record = validation.record?.(rawText, context);
        if (record) return record;
      }
      return undefined;
    },
    notice(rawText, context) {
      for (const validation of validations) {
        const notice = validation.notice?.(rawText, context);
        if (notice) return notice;
      }
      return undefined;
    },
  };
}

/**
 * A complete workflow definition: typed step metadata + prompt text for each step.
 */
export interface WorkflowDefinition {
  workflowType: string;
  steps: PromptStep[];
}

/**
 * Create a prompt-based step definition.
 */
export function promptStep(
  stepType: string,
  description: string,
  prompt: string,
  options: {
    skippable?: boolean;
    requiredInputs?: string[];
    expectedOutputs?: string[];
    outputValidation?: PromptOutputValidation;
    priorEvidenceGap?: PromptStep["priorEvidenceGap"];
  } = {},
): PromptStep {
  return {
    stepType,
    description,
    prompt,
    skippable: options.skippable ?? false,
    requiredInputs: options.requiredInputs ?? [],
    expectedOutputs: options.expectedOutputs ?? [],
    ...(options.outputValidation ? { outputValidation: options.outputValidation } : {}),
    ...(options.priorEvidenceGap ? { priorEvidenceGap: options.priorEvidenceGap } : {}),
  };
}

/**
 * The user's own words for a workflow's answer step. A workflow replaces the
 * user's turn with its step prompts, so without this the answer step sees only
 * the resolved slots and drops any question they do not capture.
 */
export function userRequestSection(userRequest: string): string {
  return `The user's request, verbatim:
"""
${userRequest.trim()}
"""
Answer every question in that request from the data already gathered, alongside the required output above. Put each figure in the table or format this prompt specifies for that kind of figure. If the request and the stated assumptions differ, keep the assumptions and point out the difference. If the gathered data cannot answer a question, say what is missing instead of estimating.`;
}

/** Create a StepOutput for a prompt-based step. */
export function promptStepOutput(
  stepIndex: number,
  stepType: string,
  options: { evidence?: EvidenceRecord[]; rawText?: string } = {},
): StepOutput {
  return {
    stepIndex,
    stepType,
    evidence: options.evidence ?? [],
    ...(options.rawText ? { rawText: options.rawText } : {}),
  };
}

/** Capture compact evidence records from session entries produced by one step. */
export function captureToolEvidence(entries: SessionEntry[]): EvidenceRecord[] {
  const calls = new Map<string, { tool: string; args: unknown; startedAt: string }>();
  const evidence: EvidenceRecord[] = [];

  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as unknown as Record<string, unknown>;

    if (message.role === "assistant") {
      for (const part of Array.isArray(message.content) ? message.content : []) {
        const record = asRecord(part);
        if (record.type !== "toolCall") continue;
        const id = stringValue(record.id);
        const tool = stringValue(record.name);
        if (!id || !tool) continue;
        calls.set(id, {
          tool,
          args: record.arguments ?? record.args ?? {},
          startedAt: entry.timestamp,
        });
      }
      continue;
    }

    if (message.role !== "toolResult") continue;
    const toolCallId = stringValue(message.toolCallId);
    const pending = toolCallId ? calls.get(toolCallId) : undefined;
    const tool = pending?.tool ?? stringValue(message.toolName);
    if (!tool) continue;
    const isError = message.isError === true;
    evidence.push(
      toolEvidenceRecord({
        tool,
        args: pending?.args ?? {},
        result: message.details ?? message.content ?? "",
        outcome: classifyToolOutcome(
          { details: message.details, content: message.content },
          isError,
          tool,
        ),
        startedAt: pending?.startedAt ?? entry.timestamp,
        completedAt: entry.timestamp,
        isError,
      }),
    );
  }

  return evidence;
}

/**
 * The compact evidence record of one tool call. `result` is the live tool
 * result (`{ content, details }`) or a persisted result's bare details.
 */
export function toolEvidenceRecord(input: {
  tool: string;
  args: unknown;
  result: unknown;
  outcome: ToolEvidenceOutcome;
  startedAt: string;
  completedAt: string;
  isError: boolean;
}): EvidenceRecord {
  const { tool, result } = input;
  const freshness = extractFreshness(result);
  const quoteStatus = extractQuoteStatusSummary(result);
  const asset = extractAssetIdentity(result);
  const assetMix = extractAssetMix(result);
  const instrumentType = extractInstrumentType(result);
  const riskStats = extractRiskStats(result);
  const optionChain = tool === "get_option_chain" ? extractOptionChainSummary(result) : undefined;
  const dcfCurrencyRefusal = tool === "compute_dcf" ? extractDcfCurrencyRefusal(result) : undefined;
  const serializedResult = serializeToolValue(result);
  return {
    label: `tool:${tool}`,
    value: {
      tool,
      args: truncateToolValue(serializeToolValue(input.args), 500),
      outcome: input.outcome,
      ...(freshness ? { freshness } : {}),
      ...(quoteStatus ? { quoteStatus } : {}),
      ...(asset ? { asset } : {}),
      ...(assetMix ? { assetMix } : {}),
      ...(instrumentType ? { instrumentType } : {}),
      ...(riskStats ? { riskStats } : {}),
      ...(optionChain ? { optionChain } : {}),
      ...(dcfCurrencyRefusal !== undefined ? { dcfCurrencyRefusal } : {}),
      resultDigest: {
        preview: truncateToolValue(serializedResult, 500),
        totalLength: serializedResult.length,
      },
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
    provenance: {
      source: "computed",
      timestamp: freshness?.providerDataAt ?? freshness?.fetchedAt ?? input.completedAt,
      provider: tool,
      confidence: input.isError ? 0.5 : undefined,
    },
  };
}

/** Extract assistant text emitted during a step, preserving final response order. */
export function extractAssistantText(entries: SessionEntry[]): string {
  return entries
    .filter((entry) => entry.type === "message")
    .flatMap((entry) => {
      const message = (entry as Extract<SessionEntry, { type: "message" }>)
        .message as unknown as Record<string, unknown>;
      if (message.role !== "assistant") return [];
      const content = message.content;
      if (typeof content === "string") return [content];
      if (!Array.isArray(content)) return [];
      return content
        .map((part) => asRecord(part))
        .filter((part) => part.type === "text")
        .map((part) => stringValue(part.text) ?? "")
        .filter(Boolean);
    })
    .join("\n")
    .trim();
}

/**
 * Extract just the WorkflowStep metadata from PromptStep definitions
 * (dropping the prompt field) for passing to WorkflowRunner.
 */
export function toStepDefinitions(steps: PromptStep[]): Omit<WorkflowStep, "status">[] {
  return steps.map(
    ({
      prompt: _prompt,
      outputValidation: _outputValidation,
      priorEvidenceGap: _priorEvidenceGap,
      ...step
    }) => step,
  );
}

function extractFreshness(value: unknown): FreshnessStamp | undefined {
  const record = asRecord(value);
  return [record.freshness, asRecord(record.details).freshness].find(isFreshnessStamp);
}

function isFreshnessStamp(value: unknown): value is FreshnessStamp {
  const record = asRecord(value);
  return (
    typeof record.fetchedAt === "string" &&
    typeof record.cacheStatus === "string" &&
    typeof record.marketSession === "string" &&
    typeof record.isStaleForSession === "boolean"
  );
}
