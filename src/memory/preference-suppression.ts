import type { SlotSource } from "../routing/types.js";

const SLOT_TO_PREF_KEYS: Readonly<Record<string, readonly string[]>> = {
  risk_profile: ["risk_profile"],
  asset_scope: ["asset_scope"],
  time_horizon: ["time_horizon"],
  dte_target: ["dte_target"],
  moneyness_preference: ["moneyness_preference"],
  liquidity_minimum: ["liquidity_minimum", "options_liquidity"],
};

/** Accepts the router's snake_case slot names and the workflows' camelCase ones. */
export function preferenceKeysForOverriddenSlots(overriddenSlots?: string[]): Set<string> {
  const suppressedKeys = new Set<string>();
  for (const slot of overriddenSlots ?? []) {
    const name = slot.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    for (const key of SLOT_TO_PREF_KEYS[name] ?? []) {
      suppressedKeys.add(key);
    }
  }
  return suppressedKeys;
}

/**
 * Slots whose value the user stated in this conversation. A slot filled from a
 * saved preference, memory or a default does not override what is saved.
 */
export function userOverriddenSlots(
  slots: Readonly<Record<string, { source: SlotSource }>> | undefined,
): string[] {
  return Object.entries(slots ?? {})
    .filter(([, slot]) => slot.source === "user" || slot.source === "prior_context")
    .map(([name]) => name);
}
