import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Raw http.get: fetch() would normalize the malformed URLs before sending them.
function request(port: number, path: string): Promise<{ status?: number; body: string }> {
  return new Promise((done, fail) => {
    get({ host: "127.0.0.1", port, path, agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => done({ status: res.statusCode, body }));
      res.on("error", fail);
    }).on("error", fail);
  });
}

describe("docs site preview server", () => {
  let dir: string;
  let server: ChildProcess;
  let port: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "opencandle-site-serve-"));
    mkdirSync(join(dir, "dist/assets"), { recursive: true });
    writeFileSync(join(dir, "dist/index.html"), "home page");
    copyFileSync(resolve("website/serve.mjs"), join(dir, "serve.mjs"));
    server = spawn(process.execPath, [join(dir, "serve.mjs")], {
      env: { ...process.env, PORT: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    port = await new Promise<number>((done, fail) => {
      server.once("exit", (code) => fail(new Error(`server exited with ${code}`)));
      server.stdout?.once("data", (chunk) => done(Number(/:(\d+)\s*$/.exec(String(chunk))?.[1])));
    });
  });

  afterEach(() => {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["a directory without index.html", "/assets", 404],
    ["a missing file", "/nope.html", 404],
    ["a malformed escape", "/%", 400],
    ["an unparseable URL", "//", 400],
  ])("answers %s and keeps serving", async (_name, path, status) => {
    expect((await request(port, path)).status).toBe(status);
    expect(await request(port, "/")).toEqual({ status: 200, body: "home page" });
  });
});
