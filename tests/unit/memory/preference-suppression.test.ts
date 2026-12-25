import { describe, expect, it } from "vitest";
import {
  preferenceKeysForOverriddenSlots,
  userOverriddenSlots,
} from "../../../src/memory/preference-suppression.js";

describe("preference suppression", () => {
  it("maps overridden workflow slots to all affected preference keys", () => {
    expect(
      preferenceKeysForOverriddenSlots(["riskProfile", "liquidityMinimum", "unknown"]),
    ).toEqual(new Set(["risk_profile", "liquidity_minimum", "options_liquidity"]));
    expect(preferenceKeysForOverriddenSlots()).toEqual(new Set());
  });

  it("maps the router's snake_case slot names", () => {
    expect(preferenceKeysForOverriddenSlots(["risk_profile", "liquidity_minimum"])).toEqual(
      new Set(["risk_profile", "liquidity_minimum", "options_liquidity"]),
    );
  });

  it("treats only values the user stated in the conversation as overrides", () => {
    expect(
      userOverriddenSlots({
        risk_profile: { source: "user" },
        time_horizon: { source: "prior_context" },
        asset_scope: { source: "preference" },
        dte_target: { source: "default" },
        liquidity_minimum: { source: "memory" },
      }),
    ).toEqual(["risk_profile", "time_horizon"]);
    expect(userOverriddenSlots(undefined)).toEqual([]);
  });
});
