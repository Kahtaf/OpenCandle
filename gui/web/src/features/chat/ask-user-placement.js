// Places each ask_user question card after the tool run that asked it, so a
// card stays with its own turn: a question cancelled by Stop must not slide
// under a later turn's answer (#224). The server keeps answered and cancelled
// questions for the life of the process, so without an anchor every card
// rendered below the whole transcript.
//
// A question is paired with an `ask_user` step by its text, first come first
// served in transcript order, which keeps repeated questions on their own
// turns. A card with no step in the transcript yet (a question that is still
// streaming in) stays at the end, where the live turn is.
export function placeAskUserPrompts(rows, prompts) {
  const anchored = new Map();
  const claimed = new Set();
  for (const row of rows) {
    if (row?.type !== "tool_run") continue;
    for (const step of row.steps || []) {
      if (step?.name !== "ask_user") continue;
      const question = normalizeQuestion(step.args?.question);
      if (!question) continue;
      const prompt = prompts.find(
        (candidate) =>
          !claimed.has(candidate.id) && normalizeQuestion(candidate.question) === question,
      );
      if (!prompt) continue;
      claimed.add(prompt.id);
      const forRow = anchored.get(row.id) || [];
      forRow.push(prompt);
      anchored.set(row.id, forRow);
    }
  }
  return { anchored, trailing: prompts.filter((prompt) => !claimed.has(prompt.id)) };
}

function normalizeQuestion(value) {
  return typeof value === "string" ? value.trim() : "";
}
