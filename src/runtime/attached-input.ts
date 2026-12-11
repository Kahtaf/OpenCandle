/**
 * The block a GUI saved-state attachment adds to a dispatched prompt, and the
 * inverse: the words the user typed. Both live here so the format has one
 * owner. Attachment text (portfolio lines, report summaries) is never the
 * user's own statement.
 */
const HEADER = "[Attached by user — ";

/** One attachment's block, as appended after the typed prompt. */
export function attachedBlock(kind: string, lines: readonly string[]): string {
  return `${HEADER}${kind}]\n${lines.join("\n")}`;
}

/** The words the user typed: the text before the first attachment block. */
export function typedInput(text: string): string {
  const at = text.indexOf(`\n\n${HEADER}`);
  return at === -1 ? text : text.slice(0, at);
}
