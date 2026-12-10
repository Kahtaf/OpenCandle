/** Custom message type of the evidence-gap notice (also its visible label). */
export const EVIDENCE_GAP_NOTICE_TYPE = "Evidence gap notice";

/**
 * Custom message type of the notice for a user request the answer does not
 * meet, such as a requested stock/bond split (also its visible label).
 */
export const UNMET_REQUEST_NOTICE_TYPE = "Unmet request notice";

/**
 * Prefix a later workflow step's prompt with the evidence gaps an earlier step
 * completed with, so the model discloses them instead of filling them in.
 * The disclosures come from captured tool outcomes, never the model's prose.
 */
export function withEvidenceGaps(prompt: string, disclosures: readonly string[]): string {
  if (disclosures.length === 0) return prompt;
  return [
    "Evidence gap from captured tool results:",
    ...disclosures.map((disclosure) => `- ${disclosure}`),
    "Disclose this gap prominently in your answer. Do not state, estimate, or imply any figure the missing evidence would have provided.",
    "",
    prompt,
  ].join("\n");
}
