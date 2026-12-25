import { describe, expect, it } from "vitest";
import { initDatabase } from "../../../src/memory/sqlite.js";
import { buildRouterPrompt } from "../../../src/routing/router-prompt.js";
import { SessionCoordinator } from "../../../src/runtime/session-coordinator.js";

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

  it("lists the latest workflow runs oldest first, as the section label says", () => {
    const db = initDatabase(":memory:");
    const coord = new SessionCoordinator({ stateDatabaseFactory: () => db });
    coord.initSession("run-order");
    for (const type of ["watchlist", "portfolio_builder", "options_screener", "compare_assets"]) {
      coord.recordWorkflowRun(type, {}, {}, []);
    }

    const prompt = buildRouterPrompt({
      text: "what about a longer horizon?",
      ...coord.buildRouterContextBase({ getBranch: () => [] } as never),
    });

    const section = prompt.split("Recent workflow runs (most recent last):")[1].split("\n\n")[0];
    expect([...section.matchAll(/workflow\/(\w+)/g)].map((match) => match[1])).toEqual([
      "portfolio_builder",
      "options_screener",
      "compare_assets",
    ]);
  });
});
