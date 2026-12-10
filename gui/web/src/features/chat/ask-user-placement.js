// Places each ask_user question card after the tool run that asked it, so a
// card stays with its own turn: a question cancelled by Stop must not slide
// under a later turn's answer (#224). The server keeps answered and cancelled
// questions for the life of the process, so without an anchor every card
// rendered below the whole transcript.
//
// A question is paired with the `ask_user` step whose tool call asked it
// (`prompt.toolCallId`), never by its text: after a server restart the
// transcript still holds earlier calls with the same question, but no record
// of their cards. A card whose call is not in the transcript yet (still
// streaming in), or that no tool call asked, stays at the end, where the live
// turn is.
export function placeAskUserPrompts(rows, prompts) {
  const byCall = new Map();
  for (const prompt of prompts) {
    if (typeof prompt?.toolCallId !== "string" || !prompt.toolCallId) continue;
    byCall.set(prompt.toolCallId, [...(byCall.get(prompt.toolCallId) || []), prompt]);
  }
  const anchored = new Map();
  const claimed = new Set();
  for (const row of rows) {
    if (row?.type !== "tool_run") continue;
    for (const step of row.steps || []) {
      if (step?.name !== "ask_user" || typeof step.id !== "string") continue;
      const candidates = byCall.get(stepCallId(step.id)) || [];
      const prompt = candidates.find((candidate) => !claimed.has(candidate.id));
      if (!prompt) continue;
      claimed.add(prompt.id);
      const forRow = anchored.get(row.id) || [];
      forRow.push(prompt);
      anchored.set(row.id, forRow);
    }
  }
  return { anchored, trailing: prompts.filter((prompt) => !claimed.has(prompt.id)) };
}

// The chat reducer suffixes a repeated tool-call id with `#<seq>`.
function stepCallId(id) {
  return id.replace(/#\d+$/, "");
}
