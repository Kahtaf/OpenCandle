/**
 * Verifies the opencandle-* custom-entry drain used by the harness before
 * writing trace.json.
 *
 * To keep this test focused and LLM-free, we pre-seed a real
 * SessionManager.inMemory() with representative custom entries — matching what
 * the opencandle extension writes at runtime — then assert the resulting array
 * shape and ordering.
 */

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { drainOpenCandleCustomEntries } from "../../harness/opencandle-runner.js";

describe("harness opencandle-* custom-entry drain", () => {
  it("captures opencandle-* entries with the documented shape", () => {
    const sm = SessionManager.inMemory();
    // Minimal user/assistant messages so the session isn't empty.
    sm.appendMessage({ role: "user", content: "hi" });
    sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "hello" }] });

    sm.appendCustomEntry("opencandle-router", { output: { intent: "general_qa" } });
    sm.appendCustomEntry("opencandle-disclaimer", { text: "Not financial advice." });

    const entries = drainOpenCandleCustomEntries(sm);

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      customType: "opencandle-router",
      data: { output: { intent: "general_qa" } },
    });
    expect(typeof entries[0].timestamp).toBe("string");
    expect(entries[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entries[1]).toMatchObject({
      customType: "opencandle-disclaimer",
      data: { text: "Not financial advice." },
    });
  });

  it("excludes non-opencandle custom entries (wildcard scoped to prefix)", () => {
    const sm = SessionManager.inMemory();
    sm.appendCustomEntry("opencandle-workflow", { workflow: "portfolio_builder" });
    sm.appendCustomEntry("some-other-extension", { payload: "should be dropped" });
    sm.appendCustomEntry("opencandle-turn-gap", { annotation: "cred-soft-fallback" });

    const entries = drainOpenCandleCustomEntries(sm);
    const customTypes = entries.map((e) => e.customType);

    expect(customTypes).toEqual(["opencandle-workflow", "opencandle-turn-gap"]);
    expect(customTypes).not.toContain("some-other-extension");
  });

  it("preserves append order", () => {
    const sm = SessionManager.inMemory();
    sm.appendCustomEntry("opencandle-workflow", { step: 1 });
    sm.appendCustomEntry("opencandle-disclaimer", { step: 2 });
    sm.appendCustomEntry("opencandle-workflow", { step: 3 });
    sm.appendCustomEntry("opencandle-disclaimer", { step: 4 });

    const entries = drainOpenCandleCustomEntries(sm);

    expect(entries.map((e) => (e.data as { step: number }).step)).toEqual([1, 2, 3, 4]);
  });

  it("returns an empty array when no opencandle-* entries are present", () => {
    const sm = SessionManager.inMemory();
    sm.appendMessage({ role: "user", content: "hi" });
    sm.appendCustomEntry("unrelated-ext", { foo: 1 });

    expect(drainOpenCandleCustomEntries(sm)).toEqual([]);
  });

  // Spec scenarios from
  // openspec/specs/test-harness-observability/spec.md
  describe("spec scenarios", () => {
    it("'Non-opencandle custom entries excluded' — third-party extensions are ignored", () => {
      const sm = SessionManager.inMemory();
      sm.appendCustomEntry("third-party-analytics", { event: "click" });
      sm.appendCustomEntry("foo-bar-baz", { foo: 1 });
      sm.appendCustomEntry("open-candle", { spaced: "wrong prefix" });
      sm.appendCustomEntry("opencandleX", { close: "but no hyphen" });

      expect(drainOpenCandleCustomEntries(sm)).toEqual([]);
    });
  });
});
