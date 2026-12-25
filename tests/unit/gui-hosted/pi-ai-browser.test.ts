import { describe, expect, it } from "vitest";
import { getCacheWarmingDelayMs } from "../../../gui/hosted/runtime/pi-ai-browser.js";
import * as compat from "../../../gui/hosted/runtime/pi-ai-compat-browser.js";

describe("hosted Pi cache-warming compatibility", () => {
  it("exposes Pi's refresh policy with a safety margin before cache expiry", () => {
    expect(getCacheWarmingDelayMs(300_000)).toBe(270_000);
    expect(getCacheWarmingDelayMs(10_000)).toBeUndefined();
  });
});

describe("hosted Pi compat surface", () => {
  it("answers Pi's image and decision API lookups with none, as hosted chat has only chat models", () => {
    expect(compat.getImagesApiProvider("openai-images")).toBeUndefined();
    expect(compat.getClassifierApiProvider("openai-decisions")).toBeUndefined();
    expect(compat.getApiProvider("anthropic-messages")).toBeDefined();
  });
});
