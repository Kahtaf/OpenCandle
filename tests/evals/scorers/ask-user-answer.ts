import type { EvalTrace, LayerDetail } from "../types.js";

export interface AskUserAnswerAssertion {
  /** How many ask_user questions the run must ask. */
  questionCount: number;
  /**
   * Patterns the final text must match only because the scripted answer was
   * used. A pattern the prompt itself satisfies proves nothing and fails.
   */
  answerConsumed: RegExp[];
}

/** Check the ask_user answer path: the question was asked, answered, and the answer used. */
export function scoreAskUserAnswer(
  trace: EvalTrace,
  assertion: AskUserAnswerAssertion,
): LayerDetail {
  const issues: string[] = [];
  const transcript = trace.askUserTranscript;
  if (transcript.length !== assertion.questionCount) {
    issues.push(
      `expected ${assertion.questionCount} ask_user question${
        assertion.questionCount === 1 ? "" : "s"
      }, got ${transcript.length}`,
    );
  }
  for (const [index, entry] of transcript.entries()) {
    if (entry.answer === null) issues.push(`question ${index + 1} was cancelled with no answer`);
  }
  for (const pattern of assertion.answerConsumed) {
    if (pattern.test(trace.prompt)) {
      issues.push(`${pattern} also matches the prompt, so it cannot show the answer was used`);
    } else if (!pattern.test(trace.text)) {
      issues.push(`answer not reflected in the final text: ${pattern}`);
    }
  }
  return {
    passed: issues.length === 0,
    score: issues.length === 0 ? 1 : 0,
    message:
      issues.length === 0 ? "ask_user answer was asked, answered, and used" : issues.join("; "),
  };
}
