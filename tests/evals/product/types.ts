import type { WorkflowType } from "../../../src/routing/types.js";
import type { EvalTrace } from "../types.js";

export type PromptFamily =
  | "single_asset"
  | "compare_assets"
  | "portfolio"
  | "options"
  | "sentiment"
  | "macro"
  | "education";

export interface ProductEvalDimension {
  id: string;
  description: string;
  expectedWorkflow?: WorkflowType;
  requiredPatterns?: RegExp[];
  forbiddenPatterns?: RegExp[];
  // Named text predicates for contracts a single regex cannot express, such as
  // rejecting a negated marker. Evaluated like requiredPatterns, including the
  // family-aware fallback.
  requiredTextChecks?: ProductEvalTextCheck[];
  // Checks on structure the run recorded (a recommended-contract record, the
  // parsed allocation table). Unlike text checks they have no family-aware
  // text fallback: wording cannot pass a check the structure fails.
  requiredTraceChecks?: ProductEvalTraceCheck[];
  // Returns a reason when the trace gives this dimension nothing to grade (for
  // example missing_data_honesty when no tool reported a gap). The dimension is
  // then reported as not applicable and left out of the score and pass count
  // instead of passing automatically.
  notApplicableWhen?: (context: ProductEvalContext) => string | undefined;
  requiredToolNames?: string[];
  forbiddenToolNames?: string[];
  expectedAskUserCount?: number;
  askUserQuestionPatterns?: RegExp[];
  requiredResolvedSymbols?: string[];
  forbiddenResolvedSymbols?: string[];
  mandatory?: boolean;
  weight?: number;
}

export interface ProductEvalContext {
  trace: EvalTrace;
  evalCase: ProductEvalCase;
}

export interface ProductEvalTextCheck {
  name: string;
  test: (text: string, context: ProductEvalContext) => boolean;
}

export interface ProductEvalTraceCheck {
  name: string;
  /** Why the trace fails the check, or undefined when it passes. */
  failure: (context: ProductEvalContext, text: string) => string | undefined;
}

export interface ScenarioTemplate {
  id: string;
  family: PromptFamily;
  description: string;
  /** False when the case should answer without fetched data (education). */
  expectsToolData: boolean;
  dimensions: ProductEvalDimension[];
}

export interface ProductEvalCase {
  id: string;
  templateId: string;
  family: PromptFamily;
  tier?: "default" | "opt-in";
  prompt: string;
  prompts?: string[];
  answers?: string[];
  /** False when the case should answer without fetched data; evidence_use is then not applicable. */
  expectsToolData?: boolean;
  setup?: {
    marketStateFixture?: "e5_two_option_positions";
  };
  assertions?: {
    expectedWorkflow?: WorkflowType;
    requiredTools?: string[];
    forbiddenTools?: string[];
  };
  dimensions: ProductEvalDimension[];
}

export type ProductDimensionStatus = "passed" | "failed" | "not_applicable";

export interface ProductDimensionResult {
  id: string;
  description: string;
  status: ProductDimensionStatus;
  /** True only for status "passed"; a not-applicable dimension is not a pass. */
  passed: boolean;
  score: number;
  weight: number;
  mandatory: boolean;
  message: string;
}

export interface ProductEvalCaseResult {
  id: string;
  family: PromptFamily;
  prompt: string;
  score: number;
  passed: boolean;
  mandatoryFailure: boolean;
  dimensions: ProductDimensionResult[];
  trace?: EvalTrace;
}

export interface ProductEvalReport {
  generatedAt: string;
  caseCount: number;
  /** Dimensions left ungraded across all cases (see byDimension for the split). */
  notApplicable: number;
  aggregate: number;
  passed: number;
  failed: number;
  byFamily: Partial<Record<PromptFamily, ProductEvalSummaryBucket>>;
  byDimension: Record<string, ProductEvalDimensionBucket>;
  results: ProductEvalCaseResult[];
}

export interface ProductEvalSummaryBucket {
  caseCount: number;
  aggregate: number;
  passed: number;
  failed: number;
}

export interface ProductEvalDimensionBucket {
  passed: number;
  failed: number;
  notApplicable: number;
}
