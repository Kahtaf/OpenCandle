import type { EvalUsage, UsageSidecarEntry } from "../tests/evals/usage.js";

/** Bounded, known-field copies of untrusted usage records; null when malformed. */
export function cleanUsage(value: unknown): EvalUsage | null;
export function cleanEntries(value: unknown): UsageSidecarEntry[] | null;
export function cleanNotMeasured(value: unknown): Array<{ id: string; reason: string }> | null;
