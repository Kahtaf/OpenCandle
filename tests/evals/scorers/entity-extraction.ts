import { isDeepStrictEqual } from "node:util";
import type { ExtractedEntities } from "../../../src/routing/types.js";
import type { EvalTrace, LayerDetail } from "../types.js";

/**
 * Compare the router's extracted entities with the expected values. The
 * entities are structured router output, so the check cannot pass on a word
 * the answer merely echoes from the prompt.
 */
export function scoreEntityExtraction(
  trace: EvalTrace,
  expected: Partial<ExtractedEntities>,
): LayerDetail {
  const entities = trace.classification.entities as unknown as Record<string, unknown>;
  const mismatches = Object.entries(expected)
    .filter(([key, value]) => !isDeepStrictEqual(entities[key], value))
    .map(([key, value]) => `${key}: expected ${format(value)}, got ${format(entities[key])}`);
  return {
    passed: mismatches.length === 0,
    score: mismatches.length === 0 ? 1 : 0,
    message:
      mismatches.length === 0
        ? "Extracted entities match"
        : `Entity mismatch: ${mismatches.join("; ")}`,
  };
}

function format(value: unknown): string {
  return value === undefined ? "undefined" : JSON.stringify(value);
}
