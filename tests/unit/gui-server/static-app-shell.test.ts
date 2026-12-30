import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRouteServer } from "../../support/gui-server.js";

const APP_SHELL = "<!doctype html><title>OpenCandle app shell</title>";

describe("static app shell fallback", () => {
  let endpoint: string;
  let closeServer: () => Promise<void>;
  let webDist: string;

  beforeAll(async () => {
    webDist = mkdtempSync(join(tmpdir(), "oc-web-dist-"));
    writeFileSync(join(webDist, "index.html"), APP_SHELL);
    mkdirSync(join(webDist, "assets"));
    writeFileSync(join(webDist, "assets", "app.js"), "export {};");
    ({ endpoint, close: closeServer } = await startRouteServer({ webDist, role: "follower" }));
  });

  afterAll(async () => {
    await closeServer();
    rmSync(webDist, { recursive: true, force: true });
  });

  async function get(path: string) {
    const response = await fetch(`${endpoint}${path}`);
    return { status: response.status, body: await response.text() };
  }

  it.each(["/symbol/AAPL", "/symbol/TEVA.TA", "/symbol/BRK.B", "/symbol/7203.T"])(
    "serves the app shell for the client route %s",
    async (path) => {
      await expect(get(path)).resolves.toEqual({ status: 200, body: APP_SHELL });
    },
  );

  it("still serves real static files", async () => {
    await expect(get("/assets/app.js")).resolves.toEqual({ status: 200, body: "export {};" });
  });

  it.each(["/assets/missing.js", "/favicon.ico", "/symbol.js"])(
    "still 404s the missing static file %s",
    async (path) => {
      expect((await get(path)).status).toBe(404);
    },
  );

  it.each(["/assets", "/assets/"])(
    "answers a request for the directory %s and keeps serving",
    async (path) => {
      await expect(get(path)).resolves.toEqual({ status: 200, body: APP_SHELL });
      await expect(get("/assets/app.js")).resolves.toEqual({ status: 200, body: "export {};" });
    },
  );
});
