import type { Page, Route } from "playwright-core";
import { describe, expect, it } from "vitest";
import { createExternalTrafficGuard } from "../support/gui/browser-helpers.js";

// User contract: the gui-integration lane fails the one case that leaked an
// external request, and names it. The guard is created once per file and
// checked after every case, so a guard that kept old leaks would fail every
// later case with a URL it never requested (#224).

type RouteHandler = (route: Route) => unknown;

function fakePage() {
  let handler: RouteHandler | undefined;
  const page = {
    async route(_pattern: string, next: RouteHandler) {
      handler = next;
    },
  } as unknown as Page;
  async function request(url: string) {
    if (!handler) throw new Error("guard did not install a route handler");
    const outcome: { action?: string } = {};
    const route = {
      request: () => ({ url: () => url }),
      continue: async () => {
        outcome.action = "continue";
      },
      fulfill: async () => {
        outcome.action = "fulfill";
      },
      abort: async () => {
        outcome.action = "abort";
      },
    } as unknown as Route;
    await handler(route);
    return outcome.action;
  }
  return { page, request };
}

describe("external traffic guard", () => {
  it("fails only the case that leaked, naming the case and the URL", async () => {
    const guard = createExternalTrafficGuard("http://127.0.0.1:4000");
    const first = fakePage();
    await guard.guard(first.page);
    expect(await first.request("https://leak.example.com/track")).toBe("abort");

    expect(() => guard.assertClean("case one")).toThrow(
      /case one.*https:\/\/leak\.example\.com\/track/,
    );

    const second = fakePage();
    await guard.guard(second.page);
    expect(await second.request("http://127.0.0.1:4000/api/state")).toBe("continue");
    expect(() => guard.assertClean("case two")).not.toThrow();
  });

  it("still fails a later case that leaks on its own", async () => {
    const guard = createExternalTrafficGuard("http://127.0.0.1:4000");
    const page = fakePage();
    await guard.guard(page.page);
    await page.request("https://first.example.com/a");
    expect(() => guard.assertClean("case one")).toThrow(/first\.example\.com/);

    await page.request("https://second.example.com/b");
    let message = "";
    try {
      guard.assertClean("case two");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("case two");
    expect(message).toContain("https://second.example.com/b");
    expect(message).not.toContain("first.example.com");
  });
});
