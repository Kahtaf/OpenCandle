import type { EvidenceRecord } from "./evidence.js";

/** A stated number that contradicts the tool result it cites. */
export interface ValidationEntry {
  type: "failure";
  message: string;
  evidenceLabel?: string;
}

/** Evidence values that differ from the tool result of the same label. */
export function checkNumberMatch(
  evidence: EvidenceRecord[],
  toolResults: Map<string, number>,
): ValidationEntry[] {
  const results: ValidationEntry[] = [];
  for (const record of evidence) {
    if (typeof record.value !== "number") continue;
    const expected = toolResults.get(record.label);
    if (expected === undefined || record.value === expected) continue;
    results.push({
      type: "failure",
      message: `${record.label} mismatch: evidence says ${record.value}, tool returned ${expected}`,
      evidenceLabel: record.label,
    });
  }
  return results;
}
