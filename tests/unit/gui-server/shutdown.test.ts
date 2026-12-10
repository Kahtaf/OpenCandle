import { createServer, type IncomingMessage, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGracefulShutdown } from "../../../gui/server/shutdown.js";

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{
  server: Server;
  port: number;
}> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

function get(port: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/", agent: false }, resolve);
    req.on("error", reject);
    req.end();
  });
}

function waitForExit(): { exit: (code: number) => void; exited: Promise<number> } {
  let exit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => {
    exit = vi.fn(resolve);
  });
  return { exit, exited };
}

describe("createGracefulShutdown", () => {
  it("runs cleanup once, stops accepting connections, and exits 0 for repeated signals", async () => {
    const { server, port } = await listen((_req, res) => res.end("ok"));
    const response = await get(port);
    response.resume();
    expect(response.statusCode).toBe(200);

    const order: string[] = [];
    const cleanup = vi.fn(() => {
      order.push(server.listening ? "cleanup-while-listening" : "cleanup-after-close");
    });
    const { exit, exited } = waitForExit();
    const shutdown = createGracefulShutdown({ server, cleanup, exit, timeoutMs: 5_000 });

    shutdown();
    shutdown();

    await expect(exited).resolves.toBe(0);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["cleanup-while-listening"]);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(server.listening).toBe(false);
    await expect(get(port)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("still closes the server and exits when cleanup throws", async () => {
    const { server, port } = await listen((_req, res) => res.end("ok"));
    const { exit, exited } = waitForExit();
    const shutdown = createGracefulShutdown({
      server,
      cleanup: () => {
        throw new Error("cleanup failed");
      },
      exit,
      timeoutMs: 5_000,
    });

    shutdown();

    await expect(exited).resolves.toBe(0);
    expect(server.listening).toBe(false);
    await expect(get(port)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("drops a held open connection and exits once the timeout passes", async () => {
    let requestArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });
    // The handler never responds, so `server.close` waits on this socket.
    const { server, port } = await listen(() => requestArrived());
    const pending = get(port);
    const outcome = pending.then(
      () => "responded",
      (error: NodeJS.ErrnoException) => error.code ?? error.message,
    );
    await arrived;

    const { exit, exited } = waitForExit();
    const startedAt = Date.now();
    const shutdown = createGracefulShutdown({ server, cleanup: vi.fn(), exit, timeoutMs: 100 });

    shutdown();

    await expect(exited).resolves.toBe(0);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(90);
    expect(exit).toHaveBeenCalledTimes(1);
    // The held request is cut off rather than answered.
    await expect(outcome).resolves.toBe("ECONNRESET");
    await expect(get(port)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });
});
