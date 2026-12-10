// Places each ask_user question card after the tool run that asked it, so a
// card stays with its own turn: a question cancelled by Stop must not slide
// under a later turn's answer (#224). The server keeps answered and cancelled
// questions for the life of the process, so without an anchor every card
// rendered below the whole transcript.
//
// A question is paired with an `ask_user` step whose tool call asked it
// (`prompt.toolCallId`), never by its text. Prompts and steps are paired
// newest first: the server only holds this process's questions, while the
// transcript also keeps calls from before a restart, and some models reuse
// one tool-call id every turn (#405), so the latest call owns the latest
// prompt. An open question only takes a step that is still waiting; until its
// own call streams in, or when no tool call asked it, it stays at the end,
// where the live turn is.
export function placeAskUserPrompts(rows, prompts) {
  const stepsByCall = new Map();
  for (const row of rows) {
    if (row?.type !== "tool_run") continue;
    for (const step of row.steps || []) {
      if (step?.name !== "ask_user" || typeof step.id !== "string") continue;
      const callId = stepCallId(step.id);
      stepsByCall.set(callId, [...(stepsByCall.get(callId) || []), { row, step }]);
    }
  }

  const placed = new Map();
  const promptsByCall = new Map();
  for (const prompt of prompts) {
    if (typeof prompt?.toolCallId !== "string" || !prompt.toolCallId) continue;
    promptsByCall.set(prompt.toolCallId, [...(promptsByCall.get(prompt.toolCallId) || []), prompt]);
  }
  for (const [callId, callPrompts] of promptsByCall) {
    const steps = stepsByCall.get(callId) || [];
    let next = steps.length - 1;
    for (let index = callPrompts.length - 1; index >= 0 && next >= 0; index--) {
      const prompt = callPrompts[index];
      if (prompt.status === "pending" && steps[next].step.status !== "pending") continue;
      placed.set(steps[next].step, prompt);
      next--;
    }
  }

  const anchored = new Map();
  const claimed = new Set();
  for (const row of rows) {
    if (row?.type !== "tool_run") continue;
    for (const step of row.steps || []) {
      const prompt = placed.get(step);
      if (!prompt) continue;
      claimed.add(prompt.id);
      anchored.set(row.id, [...(anchored.get(row.id) || []), prompt]);
    }
  }
  return { anchored, trailing: prompts.filter((prompt) => !claimed.has(prompt.id)) };
}

// The chat reducer suffixes a tool-call id it has already seen with `#<seq>`.
function stepCallId(id) {
  return id.replace(/#\d+$/, "");
}
