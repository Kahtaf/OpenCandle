import { afterEach, describe, expect, it, vi } from "vitest";
import { RunThrottle } from "../../../src/infra/throttle.js";

describe("RunThrottle clock (#373)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("measures a cooldown on its injected clock", () => {
    let now = 1_000;
    const throttle = new RunThrottle(undefined, () => now);

    throttle.startCooldown("api.example.com", 10_000);
    now += 4_000;

    expect(throttle.cooldownRemainingMs("api.example.com")).toBe(6_000);
    now += 6_000;
    expect(throttle.cooldownRemainingMs("api.example.com")).toBe(0);
  });

  it("does not stretch a cooldown when the wall clock moves backwards", () => {
    vi.useFakeTimers({ now: new Date("2026-07-15T20:00:00Z") });
    const throttle = new RunThrottle();

    throttle.startCooldown("api.example.com", 10_000);
    vi.setSystemTime(new Date("2026-07-15T19:00:00Z"));

    expect(throttle.cooldownRemainingMs("api.example.com")).toBeLessThanOrEqual(10_000);
  });
});
