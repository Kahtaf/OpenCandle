import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runHarnessCli } from "../../harness/cli-run.js";
import { IpcChannel } from "../../harness/ipc.js";
import type { ModelScriptedReply } from "../../helpers/deterministic-model-server.js";
import {
  callThenSay,
  lastUserText,
  PORTFOLIO_ROUTE,
  PORTFOLIO_ROUTES,
  SCRIPTED_MODEL,
  startScriptedModel,
  withRouter,
} from "../../helpers/scripted-session.js";
import { tempDir } from "../../support/temp-dir.js";

/**
 * `cli.ts run` must settle on workflow completion, not on a fixed grace after
 * the first `agent_end`. A scripted multi-step portfolio workflow whose final
 * synthesis step is slow to produce its first token is the exact shape that
 * made the CLI return after `risk_review` (issue #238).
 */

const SYNTHESIS_MARKER = "CLI_SETTLE_FINAL_SYNTHESIS";

const SYNTHESIS_TEXT = `Assumptions: $50,000 budget, defaults for scope and horizon.
${SYNTHESIS_MARKER}
| Symbol | Allocation % |
| VOO | 20% |
| VXUS | 15% |
| BND | 20% |
| SHY | 15% |
| TIP | 15% |
| BNDX | 15% |`;

/** A scripted portfolio run; `synthesis` answers its final step. */
async function setUpScriptedPortfolio(synthesis: () => Promise<ModelScriptedReply>) {
  const model = await startScriptedModel(
    withRouter(PORTFOLIO_ROUTE, (request) => {
      const userText = lastUserText(request);
      if (userText.includes("Present the final portfolio draft")) return synthesis();
      if (userText.includes("Now review the risk and diversification")) {
        return callThenSay(request, "analyze_risk", "Risk reviewed from the returned metrics.");
      }
      if (userText.includes("Identify candidate holdings")) {
        return callThenSay(
          request,
          "get_stock_quote",
          "AAPL is the candidate, quoted from the fixture.",
        );
      }
      return { kind: "text", text: "unexpected scripted request" };
    }),
    { routes: PORTFOLIO_ROUTES },
  );
  return { ...model, ipcDir: join(tempDir(), "ipc") };
}

function customTypes(ipcDir: string): Array<{ customType: string; data: unknown }> {
  return (IpcChannel.readTrace(ipcDir)?.customEntries ?? []).map(({ customType, data }) => ({
    customType,
    data,
  }));
}

describe("cli.ts run settles on workflow completion", () => {
  it("returns only after the final synthesis step of a multi-step workflow", {
    timeout: 90_000,
  }, async () => {
    // The synthesis step's first token arrives well after the prior step's
    // agent_end, several times the settle grace this run is given.
    const { ipcDir, server, guard, modelRuntime } = await setUpScriptedPortfolio(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return { kind: "text", text: SYNTHESIS_TEXT };
    });

    const result = await runHarnessCli({
      prompt: "Build me a portfolio with $50k",
      ipcDir,
      timeoutMs: 60_000,
      settleMs: 200,
      lingerMs: 0,
      modelRuntime,
      ...SCRIPTED_MODEL,
    });

    expect(result.exitCode).toBe(0);
    expect(IpcChannel.readStatus(ipcDir)).toBe("done");
    const trace = IpcChannel.readTrace(ipcDir);
    expect(trace?.toolSequence).toEqual(["get_stock_quote", "analyze_risk"]);
    expect(trace?.finalText).toContain(SYNTHESIS_MARKER);
    expect(customTypes(ipcDir)).toContainEqual({
      customType: "opencandle-workflow-complete",
      data: expect.objectContaining({ workflow: "portfolio_builder", status: "completed" }),
    });
    expect(existsSync(join(ipcDir, "incomplete.json"))).toBe(false);
    expect(
      server.requests.some((request) =>
        lastUserText(request).includes("Present the final portfolio draft"),
      ),
    ).toBe(true);
    expect(guard.unrecognizedUrls).toEqual([]);
  });

  it("reports a distinct incomplete status and non-zero exit when the timeout hits mid-workflow", {
    timeout: 90_000,
  }, async () => {
    const synthesis = Promise.withResolvers<void>();
    onTestFinished(() => synthesis.resolve());
    const { ipcDir, modelRuntime } = await setUpScriptedPortfolio(async () => {
      await synthesis.promise;
      return { kind: "text", text: SYNTHESIS_TEXT };
    });

    const result = await runHarnessCli({
      prompt: "Build me a portfolio with $50k",
      ipcDir,
      timeoutMs: 8_000,
      settleMs: 200,
      lingerMs: 0,
      modelRuntime,
      ...SCRIPTED_MODEL,
    });

    expect(result.exitCode).toBe(3);
    expect(IpcChannel.readStatus(ipcDir)).toBe("incomplete");
    const incomplete = JSON.parse(readFileSync(join(ipcDir, "incomplete.json"), "utf-8")) as {
      reason: string;
      workflow?: string;
      timeoutMs: number;
    };
    expect(incomplete).toEqual({
      reason: "workflow_running",
      workflow: "portfolio_builder",
      timeoutMs: 8_000,
    });
    // The partial trace is still written for diagnosis, and it never carries
    // the final synthesis or a completed workflow marker.
    const trace = IpcChannel.readTrace(ipcDir);
    expect(trace?.toolSequence).toEqual(["get_stock_quote", "analyze_risk"]);
    expect(trace?.finalText ?? "").not.toContain(SYNTHESIS_MARKER);
    expect(customTypes(ipcDir).map((entry) => entry.customType)).not.toContain(
      "opencandle-workflow-complete",
    );

    // `cli.ts wait` surfaces the same incomplete status with its own exit code,
    // distinct from done (0), error (1), and its own wait timeout (2).
    const waited = spawnSync(
      process.execPath,
      ["--import", "tsx", "tests/harness/cli.ts", "wait", "--ipc", ipcDir, "--timeout", "5000"],
      { cwd: process.cwd(), encoding: "utf-8" },
    );
    expect(waited.status).toBe(3);
    expect(JSON.parse(waited.stdout.trim())).toMatchObject({
      status: "incomplete",
      reason: "workflow_running",
      workflow: "portfolio_builder",
      timeoutMs: 8_000,
      toolSequence: ["get_stock_quote", "analyze_risk"],
    });
  });

  it("reports a run interrupted mid-workflow as incomplete, never as done", {
    timeout: 90_000,
  }, async () => {
    const synthesis = Promise.withResolvers<void>();
    const synthesisAsked = Promise.withResolvers<void>();
    const { ipcDir, modelRuntime } = await setUpScriptedPortfolio(async () => {
      synthesisAsked.resolve();
      await synthesis.promise;
      return { kind: "text", text: SYNTHESIS_TEXT };
    });
    const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
    const listeners = {
      SIGINT: process.listeners("SIGINT"),
      SIGTERM: process.listeners("SIGTERM"),
    };

    const run = runHarnessCli({
      prompt: "Build me a portfolio with $50k",
      ipcDir,
      timeoutMs: 8_000,
      settleMs: 200,
      lingerMs: 0,
      modelRuntime,
      ...SCRIPTED_MODEL,
      installSignalHandlers: true,
    });
    await synthesisAsked.promise;
    const added = (signal: "SIGINT" | "SIGTERM") =>
      process.listeners(signal).filter((listener) => !listeners[signal].includes(listener));
    for (const interrupt of added("SIGTERM")) interrupt("SIGTERM");

    expect(exit.mock.calls).toEqual([[3]]);
    expect(IpcChannel.readStatus(ipcDir)).toBe("incomplete");
    expect(IpcChannel.readIncomplete(ipcDir)).toEqual({ reason: "interrupted" });
    expect(IpcChannel.readTrace(ipcDir)?.toolSequence).toEqual(["get_stock_quote", "analyze_risk"]);

    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      for (const listener of added(signal)) process.off(signal, listener);
    }
    synthesis.resolve();
    await run;
    exit.mockRestore();
  });
});
