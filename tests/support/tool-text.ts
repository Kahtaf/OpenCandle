/** The text of a tool result's first content item. Fails the test when that item is not text. */
export function firstText(result: { content: { type: string; text?: string }[] }): string {
  const first = result.content[0];
  if (first?.type !== "text" || first.text === undefined) throw new Error("expected text content");
  return first.text;
}
