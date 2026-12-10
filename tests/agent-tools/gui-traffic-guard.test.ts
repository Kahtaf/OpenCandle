import type { Page, Route } from "playwright-core";
import { describe, expect, it } from "vitest";
import { createExternalTrafficGuard, finishBrowserCase } from "../support/gui/browser-helpers.js";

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

describe("finishing a browser case", () => {
  function casePage(name: string, closed: string[]) {
    let isClosed = false;
    return {
      name,
      isClosed: () => isClosed,
      close: async () => {
        isClosed = true;
        closed.push(name);
      },
    } as unknown as Page & { name: string };
  }

  it("names the leaking case even when stopping coverage throws, and closes every page", async () => {
    const guard = createExternalTrafficGuard("http://127.0.0.1:4000");
    const closed: string[] = [];
    const first = casePage("first", closed);
    const second = casePage("second", closed);
    const leaking = fakePage();
    await guard.guard(leaking.page);
    await leaking.request("https://leak.example.com/track");

    const stopCoverage = async (page: Page) => {
      if ((page as Page & { name: string }).name === "first")
        throw new Error("coverage write failed");
    };
    const pages = [first, second];
    const failure = await finishBrowserCase(pages, "leaking case", {
      stopCoverage,
      traffic: guard,
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );

    expect(failure).toContain("Unexpected external browser traffic in leaking case");
    expect(failure).toContain("https://leak.example.com/track");
    expect(failure).toContain("coverage write failed");
    expect(closed).toEqual(["first", "second"]);
    expect(pages).toEqual([]);
    // The leak was charged to this case, so the next case starts clean.
    expect(() => guard.assertClean("next case")).not.toThrow();
  });

  it("passes a clean case and skips pages that are already closed", async () => {
    const guard = createExternalTrafficGuard("http://127.0.0.1:4000");
    const closed: string[] = [];
    const open = casePage("open", closed);
    const done = casePage("done", closed);
    await done.close();
    const stopped: string[] = [];

    await expect(
      finishBrowserCase([open, done], "clean case", {
        stopCoverage: async (page, label) => {
          stopped.push(`${(page as Page & { name: string }).name}:${label}`);
        },
        traffic: guard,
      }),
    ).resolves.toBeUndefined();
    expect(stopped).toEqual(["open:clean case"]);
    expect(closed).toEqual(["done", "open"]);
  });
});
