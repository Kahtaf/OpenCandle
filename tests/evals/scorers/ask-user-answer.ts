import type { EvalTrace, LayerDetail } from "../types.js";

export interface AskUserAnswerAssertion {
  /** Fewest ask_user questions the run must ask; the first must be answered. */
  minQuestions: number;
  /**
   * The tool call that proves the first answer was used: after the first
   * ask_user call, `tool` was called with `args[arg]` equal to the answer.
   */
  answerUsedBy: { tool: string; arg: string };
}

/** Check the ask_user answer path: the question was asked, answered, and the answer used. */
export function scoreAskUserAnswer(
  trace: EvalTrace,
  assertion: AskUserAnswerAssertion,
): LayerDetail {
  const issues: string[] = [];
  const transcript = trace.askUserTranscript;
  if (transcript.length < assertion.minQuestions) {
    issues.push(
      `expected at least ${assertion.minQuestions} ask_user question${
        assertion.minQuestions === 1 ? "" : "s"
      }, got ${transcript.length}`,
    );
  }
  const answer = transcript[0]?.answer?.trim();
  if (transcript.length > 0 && !answer) issues.push("question 1 was cancelled with no answer");
  if (answer) issues.push(...answerUseIssues(trace, answer, assertion.answerUsedBy));
  return {
    passed: issues.length === 0,
    score: issues.length === 0 ? 1 : 0,
    message:
      issues.length === 0 ? "ask_user answer was asked, answered, and used" : issues.join("; "),
  };
}

function answerUseIssues(
  trace: EvalTrace,
  answer: string,
  { tool, arg }: AskUserAnswerAssertion["answerUsedBy"],
): string[] {
  const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(trace.prompt)) {
    return [`answer "${answer}" also appears in the prompt, so a call with it proves nothing`];
  }
  const firstAsk = trace.toolCalls.findIndex((call) => call.name === "ask_user");
  const matches = (call: EvalTrace["toolCalls"][number]) =>
    call.name === tool &&
    typeof call.args[arg] === "string" &&
    (call.args[arg] as string).trim().toLowerCase() === answer.toLowerCase();
  if (trace.toolCalls.slice(firstAsk + 1).some(matches)) return [];
  if (trace.toolCalls.some(matches)) {
    return [`the ${tool} call with ${arg} "${answer}" must come after the first ask_user`];
  }
  return [`answer not used: no ${tool} call with ${arg} "${answer}"`];
}
