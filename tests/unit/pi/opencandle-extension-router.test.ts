import { describe, expect, it } from "vitest";
import { buildRouterPrompt } from "../../../src/routing/router-prompt.js";

const context = { profileSnapshot: "", recentWorkflowRuns: [], text: "what about at $500?" };

describe("router prompt prior turns", () => {
  it("renders (none) for an empty history and puts earlier turns before the current one", () => {
    expect(buildRouterPrompt({ ...context, priorTurns: [] })).toContain(
      "(most recent last):\n(none)",
    );

    const prompt = buildRouterPrompt({
      ...context,
      priorTurns: [{ role: "user", text: "tell me about NVDA" }],
    });
    expect(prompt).toContain("tell me about NVDA");
    expect(prompt.indexOf("tell me about NVDA")).toBeLessThan(
      prompt.indexOf("what about at $500?"),
    );
  });
});
