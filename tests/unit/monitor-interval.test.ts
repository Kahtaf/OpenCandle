import { describe, expect, it } from "vitest";
import { normalizeMonitorIntervalMs } from "../../src/monitor-interval.js";

describe("normalizeMonitorIntervalMs", () => {
  it("caps the interval at the longest delay a Node timer honours", () => {
    // Node runs a timer with a delay above 2^31 - 1 ms every 1 ms instead.
    expect(normalizeMonitorIntervalMs("2592000000")).toBe(2_147_483_647);
    expect(normalizeMonitorIntervalMs("2147483647")).toBe(2_147_483_647);
  });

  it("keeps a valid interval and falls back to one minute for an unusable one", () => {
    expect(normalizeMonitorIntervalMs("5000")).toBe(5_000);
    expect(normalizeMonitorIntervalMs("4999")).toBe(60_000);
    expect(normalizeMonitorIntervalMs("soon")).toBe(60_000);
    expect(normalizeMonitorIntervalMs(undefined)).toBe(60_000);
  });
});
